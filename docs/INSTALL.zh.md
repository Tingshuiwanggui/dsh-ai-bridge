# 安装与使用（中文）

`dsh-ai-bridge` 是 DeepSeek Harness（DSH）的插件：在本机开一个本地 MCP 端点，让 TRAE、Qoder、ZCode、AutoClaw、MiniMax、WorkBuddy、Qwen Code 等外部 AI 客户端启动 DSH 任务、跟踪进度、取回结果。

## 一、安装到 DSH

### 方式 A：插件面板（推荐）

1. 解压 `dsh-ai-bridge-0.2.0.zip` 到任意目录，例如 `D:\AI\dsh\plugins\dsh-ai-bridge`。
2. 打开 DSH → **Plugins（插件）→ Add plugin（添加插件）** → 选择解压后的目录。
3. 安装成功后会在插件列表看到 **AI bridge / AI 互联桥**。

### 方式 B：已在 profile 中登记

若安装包被直接放进 desktop profile 的 `node_modules` 并写进 `package.json` 的 `dsh.profile.bundles`，重启 DSH 后插件即加载，无需再点一次。

## 二、配置

在 `$DSH_HOME/profiles/desktop/cordis.patch.yml`（或用插件面板的设置）里配置：

```yaml
- id: dsh-ai-bridge
  config:
    bind: 127.0.0.1
    port: 8790
    workspaces:
      - path: 'D:\work\project-a'
        name: project-a
    provider: <your-provider>
    model: deepseek-v4.1-flash
    credentialEnv:
      YOUR_PROVIDER_API_KEY: YOUR_PROVIDER_API_KEY
```

- `workspaces`：任务只能在这些目录里运行，**必须配置**。
- `credentialEnv`：从 DSH 凭据库取 key 注入子进程（headless 不读 GUI 保存的 key）。
- `provider` / `model`：写到 headless 的模型覆盖补丁里。
- 如果 headless profile 没有该 provider 定义，加 `patchFile` 指向 provider 覆盖文件（模板见 `examples/your-provider.patch.yml`）。

改完重启 DSH 生效。

## 三、外部客户端配置

端点：`http://127.0.0.1:8790/mcp`
令牌：`$DSH_HOME/ai-bridge/token` 文件内容，请求头 `Authorization: Bearer <token>`。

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

- TRAE：`~/.trae/mcp.json`（或项目内 `.trae/mcp.json`）
- Qoder：`~/.qoder/settings.json` 的 `mcpServers`（CN 版 `~/.qoder-cn`）
- ZCode：`~/.zcode/cli/config.json` 的 `mcp.servers`，需信任该服务器
- MiniMax Code：`~/.minimax/mcp.json`
- AutoClaw / QwenWork：在“设置 → MCP 服务/连接器”里添加 streamable HTTP 服务器，填 URL 与 Bearer 头
- WorkBuddy：MCP 连接器需打包审核，本地使用建议走其 OpenAPI

## 四、验证

```sh
curl http://127.0.0.1:8790/health
# {"ok":true,...}
```

在客户端里依次调用：`dsh_workspaces` → `dsh_task_start` → `dsh_task_status` → `dsh_task_result`。

## 五、常见问题

| 现象 | 处理 |
|---|---|
| 401 | 令牌不对，重读 token 文件 |
| 404 unknown session | 客户端缓存了失效会话，重连 |
| 任务秒失败、`MISSING_CREDENTIAL` | headless 没有 key：配 `credentialEnv` 或写 `$DSH_HOME/.env` |
| `NO_ADAPTER: no adapter registered for provider` | headless 没这个 provider，加 `patchFile` |
| `cwd not allowed` | 把目录加进 `workspaces` |
| 端口占用 | 改 `port` |

## 六、卸载

在插件面板禁用/移除；或从 profile 的 `dsh.profile.bundles` 删掉 `dsh-ai-bridge` 并重启。