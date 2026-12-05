/**
 * Minimal Model Context Protocol server core (JSON-RPC 2.0).
 *
 * Implements the subset every MCP client needs to drive agent work:
 * `initialize`, `notifications/initialized`, `tools/list`, `tools/call`,
 * and `ping`. Transport framing lives in http.js and bin/stdio.js; keeping
 * the protocol here makes it testable without a socket.
 */

/** Protocol revisions this server understands, newest first. */
export const PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603

export class RpcError extends Error {
  constructor(code, message, data) {
    super(message)
    this.code = code
    this.data = data
  }
}

/**
 * @param {object} options
 * @param {{name: string, version: string}} options.serverInfo
 * @param {Array<{name: string, description: string, inputSchema: object, handler: Function}>} options.tools
 * @param {string} [options.instructions]
 */
export function createMcpCore({ serverInfo, tools, instructions }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]))

  function negotiate(version) {
    if (typeof version !== 'string') return PROTOCOL_VERSIONS[0]
    return PROTOCOL_VERSIONS.includes(version) ? version : PROTOCOL_VERSIONS[0]
  }

  async function dispatch(message) {
    const { id, method, params } = message
    const isNotification = id === undefined || id === null

    switch (method) {
      case 'initialize': {
        const result = {
          protocolVersion: negotiate(params?.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        }
        if (instructions) result.instructions = instructions
        return { id, result, sessionInit: true }
      }
      case 'notifications/initialized':
        return { id, accepted: true }
      case 'ping':
        return { id, result: {} }
      case 'tools/list':
        return {
          id,
          result: {
            tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
          },
        }
      case 'tools/call': {
        const name = params?.name
        const tool = byName.get(name)
        if (!tool) throw new RpcError(INVALID_PARAMS, `unknown tool: ${String(name)}`)
        const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}
        let output
        try {
          output = await tool.handler(args)
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          return { id, result: { content: [{ type: 'text', text }], isError: true } }
        }
        const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2)
        return { id, result: { content: [{ type: 'text', text }], isError: false } }
      }
      default:
        if (isNotification) return { id, accepted: false }
        throw new RpcError(METHOD_NOT_FOUND, `method not found: ${String(method)}`)
    }
  }

  /**
   * Handle one JSON-RPC message or a batch array.
   * @returns {Promise<object|object[]|null>} response payload, or null when
   *   every member was a notification.
   */
  async function handle(payload) {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'empty batch' } }
      }
      const responses = []
      for (const message of payload) {
        const out = await handleOne(message)
        if (out) responses.push(out)
      }
      return responses.length > 0 ? responses : null
    }
    return handleOne(payload)
  }

  async function handleOne(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return { jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'invalid request' } }
    }
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: INVALID_REQUEST, message: 'jsonrpc 2.0 method required' },
      }
    }
    try {
      const out = await dispatch(message)
      if (out.accepted) return null
      return { jsonrpc: '2.0', id: out.id ?? null, result: out.result }
    } catch (error) {
      const rpc = error instanceof RpcError ? error : new RpcError(INTERNAL_ERROR, error?.message ?? String(error))
      return {
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: rpc.code, message: rpc.message, ...(rpc.data === undefined ? {} : { data: rpc.data }) },
      }
    }
  }

  return { handle, tools: () => tools }
}