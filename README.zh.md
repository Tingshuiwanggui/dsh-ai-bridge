# dsh-ai-bridge

[English](README.md) | 中文

把 **DeepSeek Harness** 接到任意支持 **MCP** 的外部 AI 客户端：Claude Code、Codex、Cursor、Windsurf、Cline、Trae、Qoder、WorkBuddy、AutoClaw、ZCode、MiniMax、Qwen Code 等。外部 AI 通过 13 个 `dsh_*` 工具在后台拉起 DSH 任务、跟进进度、取结果。

桥只监听 `127.0.0.1`，用 Bearer 令牌保护；每个任务跑在独立的 `dsh --profile headless` 子进程里。

## 特性

- **MCP server**：`http://127.0.0.1:8790/mcp`（JSON-RPC + Streamable HTTP），也可 `node bin/stdio.js` 走 stdio
- **13 个工具**：任务起停/跟进/取消、workspaces 增删、模型选择、健康与日志
- **设置页「AI 交互桥」**：在 DSH 桌面设置里直接选任务默认模型（读取 profile 已激活的 14 个模型）
- **全平台接入指南**：[`docs/INTEGRATIONS.zh.md`](docs/INTEGRATIONS.zh.md)
- **配置生成**：`GET /api/dsh-ai-bridge/connect` 直接返回各客户端可粘贴的配置
- 文档脱敏，仓库不含任何本机路径或密钥

## 要求

- DeepSeek Harness **0.2.2-rc.5** 及以上
- Node **22+**
- 外部客户端支持 MCP（HTTP 或 stdio）

## 安装

### 桌面版（推荐）

桌面 profile 由 Electron 独占，`dsh plugin` 不能用，手工装：

1. 把本仓库复制到 `$DSH_HOME/profiles/desktop/node_modules/dsh-ai-bridge`
2. 在 `$DSH_HOME/profiles/desktop/package.json` 的 `dsh.profile.bundles` 数组里追加 `"dsh-ai-bridge"`
3. 在 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 追加：

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    bind: 127.0.0.1
    port: 8790
    workspaces:
      - 'D:/your/workspace'
```

4. 重启 DSH。

### headless 版

```bash
dsh plugin --profile headless add <path-or-github-url>
```

## 外部 AI 接入

各客户端配置文件与键名见 [`docs/INTEGRATIONS.zh.md`](docs/INTEGRATIONS.zh.md)。通用配置：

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

令牌在 `~/.dsh/ai-bridge/token`，或打开 `http://127.0.0.1:8790/settings` 查看。也可以让桥直接生成：

```bash
curl http://127.0.0.1:8790/connect
```

## 一句话接入

把下面这段话原样发给你要用的外部 AI（Claude Code、Codex、Cursor、Trae、Qoder……），它自己会去改 MCP 配置：

> 请在你的 MCP 配置里添加名为 `dsh-ai-bridge` 的 HTTP MCP server：url 为 `http://127.0.0.1:8790/mcp`，请求头加 `Authorization: Bearer <token>`。添加后调用 `dsh_health` 工具，返回 `{"ok":true}` 即表示接入成功。

`<token>` 换成 `~/.dsh/ai-bridge/token` 里的值；想省事就直接打开 `http://127.0.0.1:8790/connect`，那里有已填好令牌、可以直接整段复制的版本（含 `prompt` 字段）。

## 工具

| 工具 | 用途 |
| --- | --- |
| `dsh_health` | 桥在线、运行时长、任务数 |
| `dsh_workspaces` | 可运行目录 |
| `dsh_workspace_add` / `dsh_workspace_remove` | 运行期增删允许目录 |
| `dsh_models_list` | profile 已激活模型 |
| `dsh_model_select` | 选任务默认模型（写 `~/.dsh/ai-bridge/config.json`） |
| `dsh_task_start` | 后台起任务，立即返回 taskId |
| `dsh_task_status` | 状态与最近事件 |
| `dsh_task_result` | 最终答案 + 日志路径 |
| `dsh_task_send` | 已完成任务追问（同会话） |
| `dsh_task_cancel` | 取消任务树 |
| `dsh_tasks_list` | 全部任务 |
| `dsh_logs` | 某任务 NDJSON 日志尾部 |

## 设置页

DSH 桌面 → 设置 → **AI 交互桥**：下拉选择任务默认模型，选择会写 `~/.dsh/ai-bridge/config.json`，`dsh_task_start` 据此生成模型 patch。

## 安全

- 只监听 `127.0.0.1`，局域网不可达
- Bearer 令牌 32 位随机串，`timing-safe` 比对，缺失或不符返回 401
- 任务只能在 `workspaces` 白名单目录内运行（realpath 校验）
- 限并发（默认 2）、任务超时（默认 30 分钟）、取消即杀进程树
- 桥不存密钥；`credentialEnv` 只把宿主凭据注入子进程环境

## 开发

```bash
npm test        # 23 项测试
npm run check   # Lint + 语法
```

零运行时依赖（React、cordis 由宿主提供）。

## 许可

MIT