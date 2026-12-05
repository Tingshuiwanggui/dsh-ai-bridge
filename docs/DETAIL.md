# AI bridge

![AI bridge](preview.svg)

One local MCP endpoint that lets an external AI client — TRAE, Qoder, ZCode, AutoClaw, MiniMax, WorkBuddy, Qwen Code — run work on this machine through DeepSeek Harness.

## What it does

- **Start**: `dsh_task_start` launches an isolated `dsh --profile headless` process and returns a `taskId` immediately.
- **Follow**: `dsh_task_status` reports status, the last events, a stderr tail and a log path.
- **Collect**: `dsh_task_result` returns the final answer, the terminal reason, the session id, and the raw event log path.
- **Continue**: `dsh_task_send` resumes the same session (`--session-id`) with a follow-up instruction.
- **Organise**: `dsh_workspaces` lists the directories tasks may run in; `dsh_tasks_list` lists tasks from this run.

Every task runs in its own process: it does not occupy the desktop session, cannot see this conversation, and dies with the plugin.

## Limitations

- Streamable HTTP only (`POST /mcp`); server-initiated streams are not supported.
- Tasks are one-shot runs plus explicit follow-ups; there is no live token stream, only commit-point events.
- The endpoint binds to `127.0.0.1` and requires a bearer token.
- Tasks consume the user's model quota. Cancel them from the client or wait for the configured timeout.

## Model selection

本插件自带模型选择页面（与 MCP 端点同源，插件运行后打开）：

`http://127.0.0.1:8790/settings`

下拉选择 provider + model，保存后写入 `~/.dsh/ai-bridge/config.json`，桥接任务使用该模型。插件详情页（本页）即可点开此链接。