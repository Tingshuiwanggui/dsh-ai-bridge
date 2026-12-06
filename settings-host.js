/**
 * dsh-ai-bridge settings host half.
 *
 * Exposes the plugin's own model choice to the DSH Web settings page. The
 * client half (./client.js) renders an "AI 交互桥" section with a dropdown of
 * the models already activated in the running profile, plus the bridge's
 * current selection; choosing one writes ~/.dsh/ai-bridge/config.json.
 *
 * Only the web profile has `ctx.webServer`; when absent this module is a no-op.
 */
import { readFileSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'dsh-ai-bridge-settings'

const STATE = join(homedir(), '.dsh', 'ai-bridge')
const CONFIG = join(STATE, 'config.json')

const DEBUG = join(STATE, 'debug.log')
function debug(msg) {
  try {
    mkdirSync(STATE, { recursive: true })
    appendFileSync(DEBUG, `${new Date().toISOString()} ${msg}\n`)
  } catch {}
}
const routeByPath = new Map()

function route(ctx, method, path, handler) {
  const methods = (Array.isArray(method) ? method : [method]).map((m) => String(m).toUpperCase())
  let reg = routeByPath.get(path)
  if (!reg) {
    reg = { handlers: new Map() }
    routeByPath.set(path, reg)
    ctx.effect(
      () => {
        debug('register attempt ' + path + ' webServer=' + typeof ctx.webServer)
        try {
          return ctx.webServer.register({
            kind: 'exact',
            path,
            handler: async (req, res) => {
              const h = reg.handlers.get(String(req.method || '').toUpperCase())
              if (!h) return json(res, 405, { error: 'method not allowed' })
              try {
                await h(req, res)
              } catch (e) {
                json(res, 500, { error: String(e?.message ?? e) })
              }
            },
          })
        } catch (e) {
          debug('register failed ' + path + ': ' + (e?.message ?? e))
          throw e
        }
      },
      `dsh-ai-bridge-settings: ${path}`,
    )
  }
  for (const m of methods) reg.handlers.set(m, handler)
}

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function readToken() {
  try {
    return readFileSync(join(STATE, 'token'), 'utf8').trim()
  } catch {
    return ''
  }
}

function readConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG, 'utf8'))
  } catch {
    return {}
  }
}

function writeConfig(patch) {
  mkdirSync(STATE, { recursive: true })
  const next = { ...readConfig(), ...patch }
  writeFileSync(CONFIG, JSON.stringify(next, null, 2))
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

export function apply(ctx) {
  ctx.inject(['webServer'], (ctx) => {
  route(ctx, 'GET', '/api/dsh-ai-bridge/settings', async (req, res) => {
    const cfg = readConfig()
    json(res, 200, {
      ok: true,
      data: { provider: cfg.provider || '', model: cfg.model || '', models: activeModels(), uptime: Math.round(process.uptime()) },
    })
  })
  route(ctx, 'GET', '/api/dsh-ai-bridge/connect', async (req, res) => {
    const token = readToken()
    const endpoint = `http://127.0.0.1:8790/mcp`
    const httpCfg = {
      mcpServers: {
        'dsh-ai-bridge': {
          type: 'http',
          url: endpoint,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    }
    const stdioCfg = {
      mcpServers: {
        'dsh-ai-bridge': {
          command: 'node',
          args: ['<your-plugin-dir>/bin/stdio.js'],
          env: { DSH_AI_BRIDGE_TOKEN: token },
        },
      },
    }
    json(res, 200, {
      ok: true,
      endpoint,
      token,
      prompt: `请在你的 MCP 配置里添加名为 dsh-ai-bridge 的 HTTP server：url 为 ${endpoint}，请求头加 Authorization: Bearer ${token}。添加后调用 dsh_health 工具，返回 {"ok":true} 即表示接入成功。`,
      clients: {
        'claude-code': httpCfg,
        codex: { mcp_servers: { 'dsh-ai-bridge': { url: endpoint, bearer_token_env_var: 'DSH_AI_BRIDGE_TOKEN' } } },
        cursor: httpCfg,
        windsurf: httpCfg,
        cline: httpCfg,
        'roo-code': httpCfg,
        trae: httpCfg,
        qoder: httpCfg,
        workbuddy: httpCfg,
        autocl: httpCfg,
        zcode: httpCfg,
        minimax: httpCfg,
        'qwen-code': httpCfg,
        'claude-desktop': stdioCfg,
      },
    })
  })
  route(ctx, 'POST', '/api/dsh-ai-bridge/settings', async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    let parsed
    try {
      parsed = JSON.parse(body || '{}')
    } catch {
      return json(res, 400, { error: 'invalid json' })
    }
    const provider = String(parsed.provider || '')
    const model = String(parsed.model || '')
    writeConfig({ provider, model })
    json(res, 200, { ok: true, data: { provider, model } })
  })
    })
}
