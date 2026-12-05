#!/usr/bin/env node
/**
 * stdio entry point for clients that cannot use Streamable HTTP.
 *
 * It runs outside the Harness process and drives `dsh --profile headless`
 * directly, so the same dsh_* tools work over a pipe. Configure with
 * environment variables:
 *
 *   DSH_AI_BRIDGE_CWD        workspace for tasks (default: process cwd)
 *   DSH_AI_BRIDGE_DSH        dsh launcher (default: dsh)
 *   DSH_AI_BRIDGE_PATCH      optional model patch yml passed as --patch
 *   DSH_AI_BRIDGE_MAX        concurrent tasks (default: 2)
 *   DSH_AI_BRIDGE_TIMEOUT_MS per-task timeout (default: 1800000)
 */

import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { createMcpCore } from '../src/mcp.js'
import { TaskManager } from '../src/tasks.js'
import { createTools } from '../src/tools.js'

const root = path.resolve(process.env.DSH_AI_BRIDGE_CWD ?? process.cwd())
const stateDir = path.join(process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'), 'ai-bridge', 'stdio-tasks')

const tasks = new TaskManager({
  dshCommand: process.env.DSH_AI_BRIDGE_DSH ?? 'dsh',
  stateDir,
  maxConcurrent: Number(process.env.DSH_AI_BRIDGE_MAX) || 2,
  taskTimeoutMs: Number(process.env.DSH_AI_BRIDGE_TIMEOUT_MS) || 30 * 60 * 1000,
  extraArgs: process.env.DSH_AI_BRIDGE_PATCH ? ['--patch', process.env.DSH_AI_BRIDGE_PATCH] : [],
  log: (message) => process.stderr.write(`[dsh-ai-bridge] ${message}\n`),
})

const workspaces = {
  list: () => [{ path: root, name: path.basename(root) }],
  resolve(requested) {
    const target = path.resolve(requested ?? root)
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`cwd not allowed: ${target} (allowed root: ${root})`)
    }
    return target
  },
}

const core = createMcpCore({
  serverInfo: { name: 'dsh-ai-bridge', version: '0.1.0' },
  tools: createTools({ tasks, workspaces }),
  instructions: 'Runs DeepSeek Harness tasks for another AI client. Start with dsh_task_start and read dsh_task_result.',
})

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

input.on('line', async (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`)
    return
  }
  const response = await core.handle(message)
  if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`)
})

function shutdown() {
  tasks.shutdown()
}
process.on('SIGINT', () => {
  shutdown()
  process.exit(0)
})
process.on('SIGTERM', () => {
  shutdown()
  process.exit(0)
})
input.on('close', () => {
  shutdown()
  process.exit(0)
})