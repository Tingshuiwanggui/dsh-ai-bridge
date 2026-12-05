import test from 'node:test'
import assert from 'node:assert/strict'
import { createMcpCore, PROTOCOL_VERSIONS } from '../src/mcp.js'

function build() {
  const calls = []
  const tasks = {
    start: (args) => {
      calls.push(['start', args])
      return { taskId: 'task-1', status: 'running', sessionId: null }
    },
    status: (args) => {
      calls.push(['status', args])
      return { taskId: args.taskId, status: 'running' }
    },
  }
  const workspaces = {
    list: () => [{ path: '/work', name: 'work' }],
    resolve: (value) => value ?? '/work',
  }
  const core = createMcpCore({
    serverInfo: { name: 'test', version: '1.0.0' },
    tools: [
      {
        name: 'dsh_task_start',
        description: 'start',
        inputSchema: { type: 'object' },
        handler: (args) => tasks.start({ prompt: args.prompt, cwd: workspaces.resolve(args.cwd) }),
      },
      {
        name: 'dsh_task_status',
        description: 'status',
        inputSchema: { type: 'object' },
        handler: (args) => tasks.status(args),
      },
    ],
    instructions: 'test instructions',
  })
  return { core, calls }
}

test('initialize negotiates a supported protocol version and advertises tools', async () => {
  const { core } = build()
  const response = await core.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSIONS.at(-1) },
  })
  assert.equal(response.id, 1)
  assert.equal(response.result.protocolVersion, PROTOCOL_VERSIONS.at(-1))
  assert.deepEqual(response.result.capabilities, { tools: { listChanged: false } })
  assert.equal(response.result.serverInfo.name, 'test')
  assert.equal(response.result.instructions, 'test instructions')
})

test('initialize falls back to the newest supported version', async () => {
  const { core } = build()
  const response = await core.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
  assert.equal(response.result.protocolVersion, PROTOCOL_VERSIONS[0])
})

test('notifications are acknowledged without a response body', async () => {
  const { core } = build()
  const response = await core.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(response, null)
})

test('tools/list exposes name, description and schema', async () => {
  const { core } = build()
  const response = await core.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  assert.equal(response.result.tools.length, 2)
  assert.equal(response.result.tools[0].name, 'dsh_task_start')
  assert.ok(response.result.tools[0].inputSchema)
})

test('tools/call passes arguments through and serialises the result', async () => {
  const { core, calls } = build()
  const response = await core.handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'dsh_task_start', arguments: { prompt: 'hello' } },
  })
  assert.equal(response.result.isError, false)
  assert.deepEqual(JSON.parse(response.result.content[0].text), { taskId: 'task-1', status: 'running', sessionId: null })
  assert.deepEqual(calls, [['start', { prompt: 'hello', cwd: '/work' }]])
})

test('unknown tool is a protocol-level invalid-params error', async () => {
  const { core } = build()
  const response = await core.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } })
  assert.equal(response.error.code, -32602)
  assert.match(response.error.message, /unknown tool/)
})

test('unknown method is a JSON-RPC method-not-found error', async () => {
  const { core } = build()
  const response = await core.handle({ jsonrpc: '2.0', id: 6, method: 'resources/list' })
  assert.equal(response.error.code, -32601)
})

test('invalid requests are rejected', async () => {
  const { core } = build()
  const response = await core.handle({ id: 7, method: 'ping' })
  assert.equal(response.error.code, -32600)
})

test('batches return one response per request and skip notifications', async () => {
  const { core } = build()
  const response = await core.handle([
    { jsonrpc: '2.0', id: 8, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 9, method: 'tools/list' },
  ])
  assert.equal(Array.isArray(response), true)
  assert.equal(response.length, 2)
  assert.deepEqual(
    response.map((item) => item.id),
    [8, 9],
  )
})