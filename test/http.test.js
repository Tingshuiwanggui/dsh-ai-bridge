import test from 'node:test'
import assert from 'node:assert/strict'
import { createMcpCore } from '../src/mcp.js'
import { createHttpMcpServer } from '../src/http.js'

const TOKEN = 'test-token'

function buildCore() {
  return createMcpCore({
    serverInfo: { name: 'test', version: '1.0.0' },
    tools: [
      {
        name: 'dsh_workspaces',
        description: 'list',
        inputSchema: { type: 'object' },
        handler: () => ({ workspaces: [{ path: '/work', name: 'work' }] }),
      },
    ],
  })
}

async function startServer() {
  const http = createHttpMcpServer({ core: buildCore(), token: TOKEN, bind: '127.0.0.1', port: 0 })
  const address = await http.listen()
  const base = `http://127.0.0.1:${address.port}`
  return { http, base }
}

const rpc = (body, headers = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('health is public', async () => {
  const { http, base } = await startServer()
  try {
    const response = await fetch(`${base}/health`)
    assert.equal(response.status, 200)
    assert.equal((await response.json()).ok, true)
  } finally {
    await http.close()
  }
})

test('mcp rejects requests without the bearer token', async () => {
  const { http, base } = await startServer()
  try {
    const response = await fetch(`${base}/mcp`, rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }))
    assert.equal(response.status, 401)
  } finally {
    await http.close()
  }
})

test('initialize returns a session header and tools/list works within it', async () => {
  const { http, base } = await startServer()
  try {
    const init = await fetch(
      `${base}/mcp`,
      rpc(
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { authorization: `Bearer ${TOKEN}` },
      ),
    )
    assert.equal(init.status, 200)
    const sessionId = init.headers.get('mcp-session-id')
    assert.ok(sessionId)

    const list = await fetch(
      `${base}/mcp`,
      rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': sessionId }),
    )
    const payload = await list.json()
    assert.equal(payload.result.tools[0].name, 'dsh_workspaces')
  } finally {
    await http.close()
  }
})

test('unknown session ids are rejected', async () => {
  const { http, base } = await startServer()
  try {
    const response = await fetch(
      `${base}/mcp`,
      rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': 'missing' }),
    )
    assert.equal(response.status, 404)
  } finally {
    await http.close()
  }
})

test('GET /mcp is not a streaming endpoint', async () => {
  const { http, base } = await startServer()
  try {
    const response = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(response.status, 405)
  } finally {
    await http.close()
  }
})

test('parse errors come back as JSON-RPC errors', async () => {
  const { http, base } = await startServer()
  try {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: '{oops',
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).error.code, -32700)
  } finally {
    await http.close()
  }
})

test('notifications are accepted with 202', async () => {
  const { http, base } = await startServer()
  try {
    const init = await fetch(
      `${base}/mcp`,
      rpc(
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        { authorization: `Bearer ${TOKEN}` },
      ),
    )
    const sessionId = init.headers.get('mcp-session-id')
    const response = await fetch(
      `${base}/mcp`,
      rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': sessionId }),
    )
    assert.equal(response.status, 202)
  } finally {
    await http.close()
  }
})