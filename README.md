# dsh-ai-bridge

[中文](README.zh.md) | English

**Let other AI clients run work on your machine through DeepSeek Harness.**

`dsh-ai-bridge` is a DeepSeek Harness (DSH) plugin that opens one local
[Model Context Protocol](https://modelcontextprotocol.io) endpoint. Any MCP
client — TRAE, Qoder, ZCode, AutoClaw, MiniMax Code, WorkBuddy, Qwen Code, or a
script — can then start a DSH task, follow it, and collect the result.

It does **not** share your desktop conversation. Each task is an isolated
`dsh --profile headless` process, so an external client gets a worker, not your
current session.

```
external AI client ──MCP──▶ dsh-ai-bridge ──spawn──▶ dsh --profile headless
        ▲                         │                          │
        └──── tools/call ─────────┘◀──── NDJSON events ───────┘
```

## Requirements

- DSH with the `headless` profile (desktop app or `dsh` CLI on `PATH`)
- Node.js 22 or newer
- A model route configured for the headless profile

## Install

### 1. Add the bundle

Clone this repository, then in DSH open **Plugins → Add plugin** and choose the
repository directory. With the plugin manager tool available, the equivalent is
`install_bundle` with the absolute package directory as `target`.

The shipped patch row starts the endpoint at `127.0.0.1:8790`.

### 2. Give the worker a model route

Tasks run in `dsh --profile headless`, which starts from that profile's own
configuration. Two options:

- **Desktop plugin (recommended):** keep the model route in the headless
  profile, then point the bridge at your provider overlay and let it inject the
  key from the DSH credential store:

  ```yaml
  - id: dsh-ai-bridge
    name: dsh-ai-bridge
    config:
      patchFile: '<your-plugin-dir>/examples/your-provider.patch.yml'
      provider: <your-provider>
      model: deepseek-v4.1-flash
      credentialEnv:
        YOUR_PROVIDER_API_KEY: YOUR_PROVIDER_API_KEY
  ```

  `examples/your-provider.patch.yml` is a working template: change `baseURL`, the
  model list and the `apiKeyEnv` name for your provider.

- **Headless CLI only:** the headless profile ignores GUI-saved keys, so export
  the key or write it to `$DSH_HOME/.env` (`YOUR_PROVIDER_API_KEY=…`).

### 3. Configure workspaces

The bridge only runs tasks inside configured directories. Add them to your
profile's `cordis.patch.yml`:

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    workspaces:
      - path: 'D:\work\project-a'
        name: project-a
      - path: 'D:\work\project-b'
```

### 4. Read the token

The first start writes a bearer token to `$DSH_HOME/ai-bridge/token`
(`~/.dsh/ai-bridge/token` by default). Clients must send it as
`Authorization: Bearer <token>`.

## Client setup

Endpoint: `http://127.0.0.1:8790/mcp`

**TRAE** — `mcp.json` (`~/.trae/mcp.json`, or `.trae/mcp.json` in a project):

```json
{
  "mcpServers": {
    "dsh": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8790/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Qoder** — `~/.qoder/settings.json`, `mcpServers` (CN build: `~/.qoder-cn`).
The same `url` + `headers` shape.

**ZCode** — `~/.zcode/cli/config.json`, key `mcp.servers`; trust the server when
prompted.

**MiniMax Code** — `~/.minimax/mcp.json`, same shape.

**AutoClaw / QwenWork** — open the connector ("MCP 服务") settings and add a
streamable-HTTP server with the URL and bearer header.

**WorkBuddy** — its MCP connectors must be packaged as a connector and pass
review; for local work use its OpenAPI instead. See the
[connector docs](https://open.workbuddy.cn/docs/connector).

## Tools

| Tool | Purpose |
|---|---|
| `dsh_workspaces` | List directories a task may run in |
| `dsh_task_start` | Start a task, return `taskId` immediately |
| `dsh_task_status` | Status, recent events, stderr tail, log path |
| `dsh_task_result` | Final answer, terminal reason, session id, log path |
| `dsh_task_send` | Follow-up instruction on a finished task |
| `dsh_task_cancel` | Kill a running task tree |
| `dsh_tasks_list` | Tasks started since the Harness launched |

Typical call sequence:

```
dsh_workspaces  →  dsh_task_start {prompt, cwd}  →  dsh_task_status {taskId}
                →  dsh_task_result {taskId}     →  dsh_task_send  {taskId, prompt}
```

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `bind` | `127.0.0.1` | Listen address; do not expose publicly |
| `port` | `8790` | HTTP port |
| `token` | file | Override the generated bearer token |
| `dshCommand` | `dsh` | Launcher executable |
| `workspaces` | `[]` | Allowed directories (`{path, name}` or string) |
| `defaultCwd` | first workspace | Workspace used when a call omits `cwd` |
| `provider` / `model` | headless defaults | Written to a generated `--patch` overlay |
| `patchFile` | — | Provider overlay passed as `--patch` before the app flags (see `examples/`) |
| `env` | `{}` | Extra environment for the child process |
| `credentialEnv` | `{}` | Map `ENV_VAR: CREDENTIAL_KEY`, resolved from the DSH credential store |
| `maxConcurrent` | `2` | Running task limit |
| `taskTimeoutMs` | `1800000` | Per-task timeout |
| `permissionMode` | `workspace-write` | Sandbox mode for tasks |
| `approvalPolicy` | `never` | `ask` requires a human, which headless cannot answer |

For credentials, prefer `credentialEnv` over plain `env`:

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    credentialEnv:
      YOUR_PROVIDER_API_KEY: YOUR_PROVIDER_API_KEY
```

## Security

- Binds to loopback only; keep it that way.
- Every request needs the bearer token; the token file is written with mode `0600`.
- Tasks run in `workspace-write` and only inside configured workspaces.
- The bridge never reads your desktop session; a task gets a fresh worker.
- Task input and output can contain sensitive project content — the raw NDJSON
  log lives under `$DSH_HOME/ai-bridge/tasks/`.

## Troubleshooting

- **401** — token mismatch; re-read `~/.dsh/ai-bridge/token`.
- **404 unknown session** — the client cached a dead session id; reconnect.
- **Task fails immediately** — check `stderrTail` in `dsh_task_status`; usually a
  missing model key for the headless profile.
- **`cwd not allowed`** — add the directory to `workspaces`.
- **`spawn dsh ENOENT`** — put the `dsh` launcher on `PATH` or set `dshCommand`.

## Development

```sh
npm test          # protocol + HTTP tests, no DSH required
npm run check     # syntax check
```

The stdio entry (`bin/stdio.js`) runs outside DSH for clients that cannot use
HTTP:

```sh
DSH_AI_BRIDGE_CWD=/path/to/work node bin/stdio.js
```

## Roadmap

- P1: platform adapters — call TRAE (`traecli exec --json`), Qoder
  (`qodercn -p`), Qwen Code (`qwen -p`), MiniMax (`mcode exec`) as workers.
- P2: ACP bridge, settings page, per-workspace permission profiles.

## License

MIT — see [LICENSE](LICENSE).