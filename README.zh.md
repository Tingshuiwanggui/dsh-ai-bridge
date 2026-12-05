# dsh-ai-bridge

**让其他 AI 客户端通过 DeepSeek Harness 在你机器上跑任务。**

`dsh-ai-bridge` 是 DeepSeek Harness（DSH）插件，开一个本地
[Model Context Protocol](https://modelcontextprotocol.io) 端点。任何 MCP
客户端——TRAE、Qoder、ZCode、AutoClaw、MiniMax Code、WorkBuddy、Qwen Code 或脚本——
都能启动一个 DSH 任务、跟踪它、取结果。

它**不共享**你的桌面会话。每个任务是独立的 `dsh --profile headless` 进程，
外部客户端拿到的是 worker，不是你的当前会话。

```
外部 AI 客户端 ──MCP──▶ dsh-ai-bridge ──spawn──▶ dsh --profile headless
        ▲                         │                          │
        └──── tools/call ─────────┘◀──── NDJSON events ──────┘
```

## 需求

- DSH（桌面应用或 `PATH` 上的 `dsh` CLI），带 `headless` profile
- Node.js 22 或更新
- headless profile 配好模型路由

## 安装

### 1. 加 bundle

克隆本仓库，然后在 DSH 打开 **插件 → 添加插件**，选择仓库目录。
有插件管理器时等价于 `install_bundle`，target 为绝对包目录。

随附 patch 行把端点起在 `127.0.0.1:8790`。

### 2. 给 worker 模型路由

任务跑在 `dsh --profile headless`，从该 profile 自己的配置启动。两种方式：

- **桌面插件（推荐）**：模型路由留在 headless profile，指向 provider overlay，
  让它从 DSH 凭据库注入 key：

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

  `examples/your-provider.patch.yml` 是可工作模板：改 `baseURL`、模型列表和
  你的 provider 的 `apiKeyEnv` 名。

- **仅 headless CLI**：headless profile 忽略 GUI 保存的 key，需 export key
  或写到 `$DSH_HOME/.env`（`YOUR_PROVIDER_API_KEY=…`）。

### 3. 配工作区

桥只在配置目录内跑任务。加到 profile 的 `cordis.patch.yml`：

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    workspaces:
      - path: 'D:\\work\\project-a'
        name: project-a
      - path: 'D:\\work\\project-b'
```

### 4. 读 token

首次启动写 bearer token 到 `$DSH_HOME/ai-bridge/token`
（默认 `~/.dsh/ai-bridge/token`）。客户端发 `Authorization: Bearer <token>`。

## 客户端配置

端点：`http://127.0.0.1:8790/mcp`

**TRAE** — `mcp.json`（`~/.trae/mcp.json` 或项目内 `.trae/mcp.json`）：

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

**Qoder** — `~/.qoder/settings.json`，`mcpServers`（CN build：`~/.qoder-cn`）。
同样的 `url` + `headers` 形状。

**ZCode** — `~/.zcode/cli/config.json`，键 `mcp.servers`；信任该 server。

**MiniMax Code** — `~/.minimax/mcp.json`，同样形状。

**AutoClaw / QwenWork** — 打开连接器（「MCP 服务」）设置，加一个
streamable-HTTP server，填 URL 与 bearer header。

**WorkBuddy** — 其 MCP 连接器须打包成 connector 并通过审核；
本地工作用其 OpenAPI。见 [connector 文档](https://open.workbuddy.cn/docs/connector)。

## 工具

| 工具 | 用途 |
|---|---|
| `dsh_workspaces` | 任务可运行目录 |
| `dsh_task_start` | 启动任务，立即返回 `taskId` |
| `dsh_task_status` | 状态、最近事件、stderr 尾部、日志路径 |
| `dsh_task_result` | 最终答案、终止原因、会话 id、日志路径 |
| `dsh_task_send` | 对已完成任务继续下发指令 |
| `dsh_task_cancel` | 杀掉运行中的任务树 |
| `dsh_tasks_list` | Harness 启动以来开始的任务 |

典型调用序列：

```
dsh_workspaces  →  dsh_task_start {prompt, cwd}  →  dsh_task_status {taskId}
                →  dsh_task_result {taskId}     →  dsh_task_send  {taskId, prompt}
```

## 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `bind` | `127.0.0.1` | 监听地址；不要公开暴露 |
| `port` | `8790` | HTTP 端口 |
| `token` | 文件 | 覆盖生成的 bearer token |
| `dshCommand` | `dsh` | 启动器可执行文件 |
| `workspaces` | `[]` | 允许目录（`{path, name}` 或字符串） |
| `defaultCwd` | 首个工作区 | 调用省略 `cwd` 时使用的工作区 |
| `provider` / `model` | headless 默认 | 写入生成的 `--patch` overlay |
| `patchFile` | — | Provider overlay，作为 `--patch` 在 app 参数前传入（见 `examples/`） |
| `env` | `{}` | 子进程额外环境变量 |
| `credentialEnv` | `{}` | 映射 `ENV_VAR: CREDENTIAL_KEY`，从 DSH 凭据库解析 |
| `maxConcurrent` | `2` | 运行任务上限 |
| `taskTimeoutMs` | `1800000` | 每任务超时 |
| `permissionMode` | `workspace-write` | 任务的 Sandbox 模式 |
| `approvalPolicy` | `never` | `ask` 需人工，headless 无法回答 |

凭据优先用 `credentialEnv` 而非 `env`：

```yaml
- id: dsh-ai-bridge
  name: dsh-ai-bridge
  config:
    credentialEnv:
      YOUR_PROVIDER_API_KEY: YOUR_PROVIDER_API_KEY
```

## 安全

- 只绑 loopback；保持如此。
- 每个请求需要 bearer token；token 文件以 `0600` 写入。
- 任务跑在 `workspace-write`，只在配置的工作区内。
- 桥从不读你的桌面会话；任务拿到全新 worker。
- 任务输入/输出可含敏感项目内容——原始 NDJSON 日志在
  `$DSH_HOME/ai-bridge/tasks/`。

## 排障

- **401** — token 不匹配；重读 `~/.dsh/ai-bridge/token`。
- **404 unknown session** — 客户端缓存了死 session id；重连。
- **任务立刻失败** — 查 `dsh_task_status` 的 `stderrTail`；
  通常是 headless profile 缺模型 key。
- **`cwd not allowed`** — 把目录加到 `workspaces`。
- **`spawn dsh ENOENT`** — `dsh` 启动器上 `PATH` 或设 `dshCommand`。

## 开发

```sh
npm test          # 协议 + HTTP 测试，不需要 DSH
npm run check     # 语法检查
```

stdio 入口（`bin/stdio.js`）在 DSH 外跑，供不能用 HTTP 的客户端：

```sh
DSH_AI_BRIDGE_CWD=/path/to/work node bin/stdio.js
```

## Roadmap

- P1：平台适配——TRAE（`traecli exec --json`）、Qoder（`qodercn -p`）、
  Qwen Code（`qwen -p`）、MiniMax（`mcode exec`）作为 worker。
- P2：ACP 桥、设置页、按工作区权限 profile。

## 许可

MIT — 见 [LICENSE](LICENSE)。