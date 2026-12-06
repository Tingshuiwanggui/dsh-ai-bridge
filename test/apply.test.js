import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

function fakeContext() {
  const logs = []
  const disposers = []
  return {
    logs,
    disposers,
    get: () => undefined,
    logger: {
      info: (message) => logs.push(message),
      warn: (message) => logs.push(message),
      error: (message) => logs.push(message),
    },
    effect: (fn) => {
      disposers.push(fn())
    },
  }
}

function endpointOf(ctx) {
  const line = ctx.logs.find((entry) => entry.includes('MCP endpoint listening at '))
  assert.ok(line, `no endpoint logged: ${ctx.logs.join(' | ')}`)
  return new URL(line.split('listening at ')[1].trim()).origin
}

async function call(base, token, body) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  return { status: response.status, payload: await response.json() }
}

test('apply starts the endpoint, writes a token and exposes the default workspace', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-bridge-test-'))
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-bridge-work-'))
  const ctx = fakeContext()

  await apply(ctx, { port: 0, stateDir, workspaces: [{ path: workspace, name: 'work' }], maxConcurrent: 1 })

  const base = endpointOf(ctx)
  const token = fs.readFileSync(path.join(stateDir, 'token'), 'utf8').trim()
  try {
    assert.ok(new URL(base).port > 0)
    assert.ok(token.length >= 32)

    const init = await call(base, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    assert.equal(init.status, 200)
    assert.equal(init.payload.result.serverInfo.name, 'dsh-ai-bridge')

    const list = await call(base, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.deepEqual(
      list.payload.result.tools.map((tool) => tool.name),
      [
        'dsh_health',
        'dsh_logs',
        'dsh_workspace_add',
        'dsh_workspace_remove',
        'dsh_models_list',
        'dsh_model_select',
        'dsh_workspaces',
        'dsh_task_start',
        'dsh_task_send',
        'dsh_task_status',
        'dsh_task_result',
        'dsh_task_cancel',
        'dsh_tasks_list',
      ],
    )

    const spaces = await call(base, token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'dsh_workspaces', arguments: {} },
    })
    assert.equal(JSON.parse(spaces.payload.result.content[0].text).workspaces[0].path, workspace)
  } finally {
    await Promise.all(ctx.disposers.map((dispose) => dispose()))
    fs.rmSync(stateDir, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
  }
})

test('apply refuses to resolve a cwd outside the configured workspaces', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-bridge-test-'))
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-bridge-work-'))
  const outsider = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ai-bridge-out-'))
  const ctx = fakeContext()

  await apply(ctx, { port: 0, stateDir, workspaces: [workspace] })
  const base = endpointOf(ctx)
  const token = fs.readFileSync(path.join(stateDir, 'token'), 'utf8').trim()
  try {
    const result = await call(base, token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'dsh_task_start', arguments: { prompt: 'hi', cwd: outsider } },
    })
    assert.equal(result.payload.result.isError, true)
    assert.match(result.payload.result.content[0].text, /not allowed/)
  } finally {
    await Promise.all(ctx.disposers.map((dispose) => dispose()))
    fs.rmSync(stateDir, { recursive: true, force: true })
    fs.rmSync(workspace, { recursive: true, force: true })
    fs.rmSync(outsider, { recursive: true, force: true })
  }
})