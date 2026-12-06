/**
 * dsh-ai-bridge — Host plugin.
 *
 * Starts a local Model Context Protocol endpoint that lets an external AI
 * client (TRAE, Qoder, ZCode, AutoClaw, MiniMax, WorkBuddy, Qwen, …) start
 * DeepSeek Harness tasks, follow them, and collect their results.
 *
 * Each task is an isolated `dsh --profile headless` child process; this
 * plugin only owns the control plane (HTTP endpoint, task registry, working
 * directory policy, token).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

import { createMcpCore } from './src/mcp.js'
import { createHttpMcpServer } from './src/http.js'
import { TaskManager } from './src/tasks.js'
import { createTools } from './src/tools.js'

export const name = 'dsh-ai-bridge'
export const version = '0.1.0'

const DEFAULTS = {
  bind: '127.0.0.1',
  port: 8790,
  token: '',
  dshCommand: 'dsh',
  stateDir: '',
  defaultCwd: '',
  workspaces: [],
  env: {},
  credentialEnv: {},
  provider: '',
  model: '',
  patchFile: '',
  maxConcurrent: 2,
  taskTimeoutMs: 30 * 60 * 1000,
  permissionMode: 'workspace-write',
  approvalPolicy: 'never',
}

const INSTRUCTIONS = [
  'This endpoint runs DeepSeek Harness (DSH) tasks on the user machine.',
  'Start work with dsh_task_start, poll with dsh_task_status, then read dsh_task_result.',
  'Long tasks should be handed off and checked periodically instead of blocking.',
  'Every task is billed to the user\'s configured model; ask before starting expensive or destructive work.',
].join(' ')

function dshHome() {
  return process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
}

function log(ctx, level, message) {
  // 强制打到 Console，桌面进程里 ctx.logger 不一定接得到，排障时靠它。
  const text = `[dsh-ai-bridge] ${message}`
  console[level === 'error' ? 'error' : 'log'](text)
  try {
    const fn = ctx?.logger?.[level]
    if (typeof fn === 'function') fn.call(ctx.logger, message)
  } catch {}
}

function realDirectory(value) {
  const resolved = path.resolve(value)
  const stat = fs.statSync(resolved, { throwIfNoEntry: false })
  if (!stat?.isDirectory()) throw new Error(`not a directory: ${resolved}`)
  return fs.realpathSync.native(resolved)
}

function isInside(root, target) {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
}

function createWorkspacePolicy(config, ctx) {
  const entries = Array.isArray(config.workspaces) ? config.workspaces : []
  const roots = entries
    .map((entry) => {
      const value = typeof entry === 'string' ? entry : entry?.path
      const label = typeof entry === 'string' ? path.basename(path.resolve(entry)) : entry?.name
      if (!value) return null
      try {
        return { real: realDirectory(value), path: path.resolve(value), name: label || path.basename(path.resolve(value)) }
      } catch (error) {
        log(ctx, 'warn', `ignoring workspace ${value}: ${error.message}`)
        return null
      }
    })
    .filter(Boolean)

  let fallback
  if (config.defaultCwd) {
    try {
      fallback = realDirectory(config.defaultCwd)
    } catch (error) {
      log(ctx, 'warn', `defaultCwd rejected: ${error.message}`)
    }
  }
  if (!fallback && roots.length > 0) fallback = roots[0].real
  if (!fallback) {
    fallback = realDirectory(process.cwd())
    log(ctx, 'warn', 'no workspaces configured; falling back to the Harness process cwd')
  }

  let allowed = roots.some((root) => root.real === fallback)
    ? roots
    : [...roots, { real: fallback, path: fallback, name: path.basename(fallback) }]

  return {
    add(value) {
      try {
        const real = realDirectory(value)
        if (!allowed.some((root) => root.real === real)) {
          allowed = [...allowed, { real, path: path.resolve(value), name: path.basename(path.resolve(value)) }]
        }
        return { ok: true, workspaces: this.list() }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
    remove(value) {
      try {
        const real = realDirectory(value)
        allowed = allowed.filter((root) => root.real !== real)
        return { ok: true, workspaces: this.list() }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
    list() {
      return allowed.map(({ path: p, name }) => ({ path: p, name }))
    },
    resolve(requested) {
      const target = requested ? realDirectory(requested) : fallback
      if (!allowed.some((root) => isInside(root.real, target))) {
        throw new Error(
          `cwd not allowed: ${target}. Configure it under workspaces in the plugin's cordis.patch.yml row.`,
        )
      }
      return target
    },
    default: fallback,
  }
}

function ensureToken(config) {
  if (typeof config.token === 'string' && config.token.trim() !== '') return config.token.trim()
  const file = path.join(config.stateDir, 'token')
  try {
    const saved = fs.readFileSync(file, 'utf8').trim()
    if (saved) return saved
  } catch {
    /* first run */
  }
  const token = randomBytes(24).toString('base64url')
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 })
  return token
}

async function resolveEnv(ctx, config) {
  const env = { ...(config.env ?? {}) }
  const mapping = config.credentialEnv ?? {}
  const credentials = ctx?.get?.('credentials')
  for (const [variable, key] of Object.entries(mapping)) {
    if (!variable || !key) continue
    try {
      const hit = await credentials?.resolve?.(key)
      if (hit?.value) env[variable] = hit.value
      else log(ctx, 'warn', `credential ${key} not set; ${variable} not injected`)
    } catch {
      log(ctx, 'warn', `credential ${key} unavailable; ${variable} not injected`)
    }
  }
  return env
}

function writeModelPatch(config, stateDir, model) {
  const provider = model?.provider || config.provider
  const modelId = model?.model || config.model
  if (!provider || !modelId) return null
  const file = path.join(stateDir, 'model.patch.yml')
  const yaml = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(modelId)}`,
    '',
  ].join('\n')
  fs.writeFileSync(file, yaml)
  return file
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config]
 */
export async function apply(ctx, config = {}) {
  const c = { ...DEFAULTS, ...config }
  c.stateDir = c.stateDir ? path.resolve(c.stateDir) : path.join(dshHome(), 'ai-bridge')
  fs.mkdirSync(c.stateDir, { recursive: true })

  const token = ensureToken(c)
  const workspaces = createWorkspacePolicy(c, ctx)
  const env = await resolveEnv(ctx, c)
  // Follow the model selection saved on the DSH settings page; fall back to the
  // explicit plugin config only when the default-model service is unavailable.
  let modelSelection = {}
  try {
    modelSelection = ctx.get('agentDefaultModel')?.currentSelection?.() ?? {}
  } catch {
    /* the host may not expose the default-model service to this plugin */
  }
  const patch = writeModelPatch(c, c.stateDir, modelSelection)
  const patches = []
  if (c.patchFile) {
    const file = path.resolve(c.patchFile)
    if (fs.existsSync(file)) patches.push(file)
    else log(ctx, 'warn', `patchFile not found: ${file}`)
  }
  if (patch) patches.push(patch)
  const extraArgs = patches.flatMap((file) => ['--patch', file])

  const tasks = new TaskManager({
    dshCommand: c.dshCommand,
    stateDir: path.join(c.stateDir, 'tasks'),
    maxConcurrent: Number(c.maxConcurrent) || 2,
    taskTimeoutMs: Number(c.taskTimeoutMs) || DEFAULTS.taskTimeoutMs,
    permissionMode: c.permissionMode,
    approvalPolicy: c.approvalPolicy === 'ask' ? 'ask' : 'never',
    env,
    extraArgs,
    log: (message) => log(ctx, 'info', message),
  })

  const core = createMcpCore({
    serverInfo: { name: 'dsh-ai-bridge', version },
    tools: createTools({ tasks, workspaces, health: () => ({ uptime: process.uptime(), tasks: tasks.list().length }) }),
    instructions: INSTRUCTIONS,
  })

  const requestedPort = Number(c.port)
  const port = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535 ? requestedPort : DEFAULTS.port

  const http = createHttpMcpServer({
    core,
    token,
    bind: c.bind,
    port,
    log: (message) => log(ctx, 'info', message),
  })

  const address = await http.listen()
  log(ctx, 'info', `MCP endpoint listening at http://${address.host}:${address.port}/mcp`)
  log(ctx, 'info', `bearer token file: ${path.join(c.stateDir, 'token')}`)
  log(ctx, 'info', `default workspace: ${workspaces.default}`)

  ctx.effect(
    () => () => {
      tasks.shutdown()
      return http.close()
    },
    'dsh-ai-bridge.lifecycle',
  )

  // Web profile only: mount the settings-page bridge so the browser half can
  // read/write the model choice. Headless/ACP have no webServer and skip it.
  // Always import the settings host; its own ctx.effect defers to the time
  // ctx.webServer is ready (same pattern qqbot uses). Do NOT gate on
  // ctx.get('webServer') here: that value is still undefined during apply.
  try {
    const settings = await import('./settings-host.js')
    await settings.apply(ctx)
    log(ctx, 'info', 'settings bridge mounted: /api/dsh-ai-bridge/settings')
  } catch (e) {
    log(ctx, 'warn', 'settings bridge unavailable: ' + String(e?.message ?? e))
    try {
      const dir = path.join(os.homedir(), '.dsh', 'ai-bridge')
      fs.mkdirSync(dir, { recursive: true })
      fs.appendFileSync(path.join(dir, 'debug.log'), `${new Date().toISOString()} index: ${String(e?.stack ?? e)}\n`)
    } catch {}
  }
}