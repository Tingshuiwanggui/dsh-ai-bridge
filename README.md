# dsh-ai-bridge

[中文](README.zh.md) | English

Connect **DeepSeek Harness** to any MCP-capable external AI client — Claude Code, Codex, Cursor, Windsurf, Cline, Trae, Qoder, WorkBuddy, AutoClaw, ZCode, MiniMax, Qwen Code and more. The external AI starts DSH tasks in the background through 13 `dsh_*` tools, follows progress, and collects results.

The bridge binds `127.0.0.1` only, protects every endpoint with a bearer token, and runs each task in an isolated `dsh --profile headless` child process.

## Features

- **MCP server**: `http://127.0.0.1:8790/mcp` (JSON-RPC + Streamable HTTP), or `node bin/stdio.js` for stdio
- **13 tools**: task lifecycle, workspace add/remove, model selection, health, logs
- **Settings UI "AI Bridge"**: pick the task default model from the profile's 14 active models inside the DSH desktop settings
- **All-platform setup guide**: [`docs/INTEGRATIONS.zh.md`](docs/INTEGRATIONS.zh.md)
- **Config generator**: `GET /api/dsh-ai-bridge/connect` returns paste-ready snippets per client
- Docs are sanitized; the repo contains no local paths or secrets

## Requirements

- DeepSeek Harness **0.2.2-rc.5+**
- Node **22+**
- An MCP-capable client (HTTP or stdio)

## Install

### Desktop (recommended)

The desktop profile is owned by the Electron app, so `dsh plugin` cannot manage it. Install manually:

1. Copy this repo to `$DSH_HOME/profiles/desktop/node_modules/dsh-ai-bridge`
2. Append `"dsh-ai-bridge"` to `dsh.profile.bundles` in `$DSH_HOME/profiles/desktop/package.json`
3. Append to `$DSH_HOME/profiles/desktop/cordis.patch.yml`:

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    bind: 127.0.0.1
    port: 8790
    workspaces:
      - 'D:/your/workspace'
```

4. Restart DSH.

### Headless

```bash
dsh plugin --profile headless add <path-or-github-url>
```

## Client setup

See [`docs/INTEGRATIONS.zh.md`](docs/INTEGRATIONS.zh.md) for every client's config file and key. Generic config:

```json
{
  "mcpServers": {
    "dsh-ai-bridge": {
      "type": "http",
      "url": "http://127.0.0.1:8790/mcp",
      "headers": { "Authorization": "Bearer <your-token>" }
    }
  }
}
```

The token lives in `~/.dsh/ai-bridge/token`, or open `http://127.0.0.1:8790/settings`. Let the bridge generate snippets:

```bash
curl http://127.0.0.1:8790/connect
```

## One-sentence setup

Paste this into any MCP-capable client (Claude Code, Codex, Cursor, Trae, Qoder, ...) and it will update its own MCP config:

> Add an HTTP MCP server named `dsh-ai-bridge` to your MCP config: url `http://127.0.0.1:8790/mcp`, header `Authorization: Bearer <token>`. Then call the `dsh_health` tool; `{"ok":true}` means it is connected.

Replace `<token>` with the value in `~/.dsh/ai-bridge/token`, or open `http://127.0.0.1:8790/connect` for a ready-to-paste version with the token already filled in (it also returns a `prompt` field).

## Tools

| Tool | Purpose |
| --- | --- |
| `dsh_health` | Bridge liveness, uptime, task count |
| `dsh_workspaces` | Allowed working directories |
| `dsh_workspace_add` / `dsh_workspace_remove` | Add/remove allowed dirs at runtime |
| `dsh_models_list` | Active models in the profile |
| `dsh_model_select` | Pick the task default model (writes `~/.dsh/ai-bridge/config.json`) |
| `dsh_task_start` | Start a background task, return taskId immediately |
| `dsh_task_status` | Status and recent events |
| `dsh_task_result` | Final answer + log path |
| `dsh_task_send` | Follow up on a finished task (same session) |
| `dsh_task_cancel` | Cancel the task tree |
| `dsh_tasks_list` | Every task |
| `dsh_logs` | Tail a task's NDJSON log |

## Settings

DSH desktop → Settings → **AI Bridge**: choose the task default model. The choice is stored in `~/.dsh/ai-bridge/config.json`; `dsh_task_start` turns it into a model patch.

## Security

- Binds `127.0.0.1` only; unreachable from the LAN
- 32-char random bearer token, `timing-safe` compare, 401 on missing/mismatch
- Tasks run only inside allow-listed `workspaces` (realpath checked)
- Concurrency cap (default 2), per-task timeout (default 30 min), cancel kills the process tree
- No keys stored on disk; `credentialEnv` injects host credentials into the child env

## Development

```bash
npm test        # 23 tests
npm run check   # lint + syntax
```

Zero runtime dependencies (React and cordis come from the host).

## License

MIT