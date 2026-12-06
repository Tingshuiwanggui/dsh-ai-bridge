/**
 * Streamable-HTTP transport for the MCP core.
 *
 * One endpoint (`/mcp`) carries JSON-RPC over POST. Responses are plain
 * JSON, which the Streamable HTTP specification permits; the server answers
 * `GET /mcp` with 405 because it never initiates server-to-client streams.
 * Sessions are tracked by the `Mcp-Session-Id` header the initialize response
 * returns, but absent headers are tolerated for older clients.
 */

import http from 'node:http'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { PARSE_ERROR } from './mcp.js'

const MAX_BODY_BYTES = 4 * 1024 * 1024
const SESSION_TTL_MS = 60 * 60 * 1000

function send(res, status, payload, headers = {}) {
  const body = payload === undefined ? '' : JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': payload === undefined ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function tokenMatches(expected, provided) {
  if (typeof provided !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(provided)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * @param {object} options
 * @param {{handle: Function}} options.core
 * @param {string} options.token bearer token required on /mcp
 * @param {string} options.bind
 * @param {number} options.port
 * @param {(message: string) => void} [options.log]
 */
export function createHttpMcpServer({ core, token, bind, port, log = () => {} }) {
  const sessions = new Map()

  function prune() {
    const cutoff = Date.now() - SESSION_TTL_MS
    for (const [id, session] of sessions) if (session.lastSeen < cutoff) sessions.delete(id)
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

    if (url.pathname === '/health') {
      return send(res, 200, { ok: true, sessions: sessions.size, uptime: process.uptime() })
    }
    // Plugin settings page: a self-contained model picker served from the same
    // loopback endpoint as the MCP bridge, so the user can open it from the
    // plugin detail page even when DSH client injection is unavailable.
    if (url.pathname === '/settings') {
      return sendHtml(res, renderSettingsPage())
    }
    if (url.pathname === '/settings/save' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      try {
        const body = JSON.parse(raw || '{}')
        const provider = String(body.provider || '')
        const model = String(body.model || '')
        writePluginConfig({ provider, model })
        return send(res, 200, { ok: true, provider, model })
      } catch (e) {
        return send(res, 400, { ok: false, error: String(e?.message ?? e) })
      }
    }
    if (url.pathname !== '/mcp') {
      return send(res, 404, { error: 'not found' })
    }
    if (req.method === 'OPTIONS') {
      return send(res, 204, undefined, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, GET, DELETE, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, mcp-session-id, accept, mcp-protocol-version',
      })
    }
    if (req.method === 'GET') {
      return send(res, 405, { error: 'server-initiated streams are not supported; use POST' }, { allow: 'POST, DELETE' })
    }

    const authorization = req.headers.authorization ?? ''
    const queryToken = url.searchParams.get('token')
    const provided = authorization.startsWith('Bearer ') ? authorization.slice(7) : queryToken
    if (!tokenMatches(token, provided)) {
      return send(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id']
      if (typeof sid === 'string') sessions.delete(sid)
      res.writeHead(204, { 'cache-control': 'no-store' })
      return res.end()
    }
    if (req.method !== 'POST') {
      return send(res, 405, { error: 'method not allowed' }, { allow: 'POST, DELETE' })
    }

    prune()
    let payload
    try {
      const raw = await readBody(req)
      payload = JSON.parse(raw)
    } catch (error) {
      if (error?.status === 413) return send(res, 413, { error: error.message })
      return send(res, 200, { jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'parse error' } })
    }

    const sessionHeader = req.headers['mcp-session-id']
    const incoming = Array.isArray(payload) ? payload[0] : payload
    const isInitialize = incoming?.method === 'initialize'
    let sessionId = typeof sessionHeader === 'string' ? sessionHeader : ''

    if (isInitialize) {
      sessionId = randomUUID()
      sessions.set(sessionId, { createdAt: Date.now(), lastSeen: Date.now() })
      const negotiated = incoming?.params?.protocolVersion
      log(`initialize from ${req.socket.remoteAddress ?? '?'} protocol=${String(negotiated)} session=${sessionId}`)
    } else if (sessionId) {
      const known = sessions.get(sessionId)
      if (!known) return send(res, 404, { error: 'unknown session; re-initialize' })
      known.lastSeen = Date.now()
    } else {
      // Some clients omit the header for every request; keep them working.
      sessionId = ''
    }

    const headers = sessionId ? { 'mcp-session-id': sessionId, 'access-control-allow-origin': '*' } : { 'access-control-allow-origin': '*' }

    let result
    try {
      result = await core.handle(payload)
    } catch (error) {
      log(`dispatch error: ${error?.message ?? error}`)
      return send(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'internal error' } }, headers)
    }
    if (result === null) {
      res.writeHead(202, { 'cache-control': 'no-store', ...headers })
      return res.end()
    }
    return send(res, 200, result, headers)
  })

  let listening = false
  async function listen() {
    if (listening) return { host: bind, port }
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, bind)
    })
    listening = true
    const address = server.address()
    return { host: address.address, port: address.port }
  }

  async function close() {
    if (!listening) return
    listening = false
    sessions.clear()
    await new Promise((resolve) => {
      server.close(() => resolve())
      // Drop keep-alive sockets so a client pool never reuses a connection to
      // an endpoint that just went away (relevant for rapid restarts/tests).
      server.closeIdleConnections?.()
      server.closeAllConnections?.()
    })
  }

  return { listen, close, sessions, server }
}

// ── Plugin settings page ────────────────────────────────────────────────────

function pluginStateDir() {
  return join(homedir(), '.dsh', 'ai-bridge')
}

function readPluginConfig() {
  try {
    return JSON.parse(readFileSync(join(pluginStateDir(), 'config.json'), 'utf8'))
  } catch {
    return {}
  }
}

function writePluginConfig(patch) {
  mkdirSync(pluginStateDir(), { recursive: true })
  const next = { ...readPluginConfig(), ...patch }
  writeFileSync(join(pluginStateDir(), 'config.json'), JSON.stringify(next, null, 2))
  return next
}

function activeModels() {
  const out = []
  const seen = new Set()
  const candidates = [
    join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop', 'cordis.patch.yml'),
    join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
  ]
  let text = ''
  for (const file of candidates) {
    try {
      text = readFileSync(file, 'utf8')
      break
    } catch {
      /* try next */
    }
  }
  if (!text) return out
  const lines = text.split(/\r?\n/)
  // DSH stores providers as `providers:` → `  <name>:` → `    models:` → `      - id: <model>`.
  const providerRe = /^\s{6}([A-Za-z0-9_.-]+):\s*$/
  const modelRe = /^\s{10}- id:\s*([A-Za-z0-9_.-]+)\s*$/
  let provider = ''
  for (const line of lines) {
    const pm = providerRe.exec(line)
    if (pm) {
      provider = pm[1] === 'config' ? '' : pm[1]
      continue
    }
    const mm = modelRe.exec(line)
    if (!mm || !provider) continue
    const key = provider + '/' + mm[1]
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ provider, model: mm[1], label: provider + ' · ' + mm[1] })
  }
  return out
}

function sendHtml(res, html) {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(html)
}

function renderSettingsPage() {
  const cfg = readPluginConfig()
  const models = activeModels()
  const options = models
    .map((m) => {
      const selected = cfg.provider === m.provider && cfg.model === m.model ? ' selected' : ''
      return `<option value="${m.provider}|${m.model}"${selected}>${m.label}</option>`
    })
    .join('')
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>AI 交互桥 · 模型选择</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem;background:#1e1e1e;color:#ddd}
h2{font-size:1rem;font-weight:600;margin-bottom:1rem}
select{padding:.5rem;min-width:20rem;background:#2d2d2d;color:#ddd;border:1px solid #555;border-radius:4px}
button{margin-left:.5rem;padding:.5rem 1rem;background:#3b82f6;color:#fff;border:0;border-radius:4px;cursor:pointer}
pre{margin-top:1rem;padding:1rem;background:#111;border-radius:4px;font-size:.8rem}
</style>
</head>
<body>
<h2>AI 交互桥 · 默认模型</h2>
<select id="model">${options}</select>
<button onclick="save()">保存</button>
<pre id="out">选择后保存；桥接任务将使用该模型。</pre>
<script>
function save(){
  const v=document.getElementById('model').value.split('|');
  fetch('/settings/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:v[0],model:v[1]})})
    .then(r=>r.json()).then(d=>{document.getElementById('out').textContent=d.ok?'已保存：'+d.provider+' / '+d.model:'保存失败：'+JSON.stringify(d)})
    .catch(e=>{document.getElementById('out').textContent='保存失败：'+e})
}
</script>
</body>
</html>`
}