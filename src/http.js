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