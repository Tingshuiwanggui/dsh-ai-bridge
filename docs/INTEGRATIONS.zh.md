# 外部 AI 接入 DSH（dsh-ai-bridge）

桥在 `http://127.0.0.1:8790/mcp` 暴露 MCP（JSON-RPC + Streamable HTTP），任何支持 MCP 的客户端都能连。
唯一需要替换的是令牌：从 `~/.dsh/ai-bridge/token` 读取，或运行 `/settings` 页面查看。

## 通用配置（HTTP）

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

## 各客户端落点

| 客户端 | 配置文件 | 键名 |
| --- | --- | --- |
| Claude Code | `~/.claude.json` | `mcpServers` |
| Claude Desktop | `claude_desktop_config.json`（应用支持目录） | `mcpServers` |
| Codex | `~/.codex/config.toml` | `[mcp_servers.dsh-ai-bridge]` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers` |
| VS Code Copilot | 工作区 `.vscode/mcp.json` | `servers` |
| Cline | VS Code 扩展 `cline_mcp_settings.json` | `mcpServers` |
| Roo Code | 扩展目录 `mcp.json` | `mcpServers` |
| Zed | `settings.json` | `context_servers` |
| Trae | 设置 → MCP → 添加（或 `~/.trae/mcp.json`） | `mcpServers` |
| Qoder | 设置 → MCP → 添加 | `mcpServers` |
| WorkBuddy | 设置 → 连接器 → 自定义 MCP | `mcpServers` |
| AutoClaw | 设置 → 扩展工具（MCP） | 在线服务 → 自定义 |
| ZCode | 设置 → MCP 服务 | `mcpServers` |
| MiniMax（mcode） | `~/.minimax/mcp.json` | `mcpServers` |
| Qwen Code | `qwen` 的 MCP 配置 | `mcpServers` |
| 豆包 App | 不支持 MCP | 只能走方舟 Ark API |

## Codex（TOML）

```toml
[mcp_servers.dsh-ai-bridge]
url = "http://127.0.0.1:8790/mcp"
bearer_token_env_var = "DSH_AI_BRIDGE_TOKEN"
```

## 本地 stdio 兜底

客户端只支持 stdio（如部分 Claude Desktop 版本）时，用 `bin/stdio.js`：

```json
{
  "mcpServers": {
    "dsh-ai-bridge": {
      "command": "node",
      "args": ["<your-plugin-dir>/bin/stdio.js"],
      "env": {
        "DSH_AI_BRIDGE_CWD": "D:/your/workspace",
        "DSH_AI_BRIDGE_TOKEN": "<token>"
      }
    }
  }
}
```

## 令牌与安全

- 桥只监听 `127.0.0.1`，局域网不可达。
- 令牌 32 位随机串，存 `/token`；不要提交到 git。
- 每个客户端都带 `Authorization: Bearer <token>`，缺失或不符返回 401。

## 能用的工具（连上后）

| 工具 | 用途 |
| --- | --- |
| `dsh_health` | 桥是否在线、运行时长、任务数 |
| `dsh_workspaces` | 可运行目录 |
| `dsh_workspace_add/remove` | 运行期增删允许目录 |
| `dsh_models_list` | 已激活模型列表 |
| `dsh_model_select` | 选任务默认模型 |
| `dsh_task_start` | 在后台起一个 DSH 任务，立即返回 taskId |
| `dsh_task_status` | 进度与最近事件 |
| `dsh_task_result` | 最终答案 + 日志路径 |
| `dsh_task_send` | 对已完成任务追问（同会话） |
| `dsh_task_cancel` | 取消任务树 |
| `dsh_tasks_list` | 全部任务 |
| `dsh_logs` | 某任务 NDJSON 日志尾部 |