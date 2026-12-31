# DSH 版本兼容（0.2.2–0.4.x）

当前 `engines.dsh` 声明为 **`>=0.2.2-rc.1 <0.5.0`**。DSH 0.3 起（从 0.2.3-alpha.2 开始）工具执行面从 `setExecutor()/ToolExecutor` 换成了根注册表 `setRoot()/ToolRegistry`；0.4 又移除了若干旧插件与 `settings.plugins.tab` slot。0.5 尚未验证：超出范围的版本由 DSH 的 `engines` 兼容检查拒绝，而不是先加载再静默变行为。

## 已实测版本

在隔离的 `DSH_HOME`、Node 24.22.3 下从本仓库打 tgz 安装：

| DSH | wish 预设 | 创建 wish 会话 | 顶层工具（/po06/api/tools） | 客户端入口（__DSH_BOOT__） |
|---|---|---|---|---|
| 0.2.2-rc.5 | 存在 | 成功 | 旧版 `schemas()` 路径，照旧 | 未单测本版；slot 可用 |
| 0.3.0-rc.5 | 存在且无 `broken` | 成功 | `run_code`、`ask_user_question` | 存在 |
| 0.4.0-rc.1 | 存在且无 `broken` | 成功 | `run_code`、`ask_user_question` | 存在 |

补充核对：

- 0.3/0.4 上 `registerPosixTool` 的读回：0.4 通过 `getRegistration()` 读到 `objectRooted:true`；0.3 没有 `schemas()`/`getRegistration()`，注册仍成功，读回标记为 `no-readback-api`（不再误报“未注册”）。
- 0.4 上 `tool-subagent` 等行能加载；被 0.4 删除的 `workflow-ptc`、`tool-workflow`、`tool-ralph` 行与 `workflowEngine` 隔离已从 Wish 预设移除。
- 0.3/0.4 的客户端设置页改用 `settings.section`（0.2.2 也有），不再注册已删除的 `settings.plugins.tab`。
- 客户端 `dsh.client.inject` 移除了在 0.2.2–0.4 都不存在的 `@deepseek-ai/dsh-client-runtime`。
- 客户端只用到 React 19 仍保留的 API（`createElement`、hooks、`React.Component`、`react-dom` 的 `createPortal`）；主题属性 `data-ds-dark-theme`、宽度把手 `data-width-handle`、`conversation.input.left` / `shell.overlay` / `input.send` 等 slot 在 0.4 仍在。
- 未做自动化真实浏览器 UI 验收：本环境没有浏览器；客户端核对到 slot/服务声明与 `__DSH_BOOT__` 入口装配这一层。

## API 面与处理

| 扩展点 | 0.2.2 | 0.3/0.4 | 本插件的处理 |
|---|---|---|---|
| 工具执行面 | `ctx.tools.setExecutor()`；`PtcExecutor` / `NativeToolExecutor` | `ctx.tools.setRoot()`；`PtcToolRegistry` / `NativeToolRegistry` | `wish-executor.js` 按服务形状选路；组合逻辑分别在 `wish-executor-core.js` / `wish-registry-core.js`，旧路径不依赖新包 |
| PTC 程序绑定 | 执行器自己收`include` | 根注册表 `include()`，`ctx.tools` 只列直接入口 | 新路径以原始 `PtcToolRegistry` 为 run_code（120 秒预算不变）；过滤掉 `ask_user_question` 的绑定源，原生半边只直调 ask |
| `ask_user_question` | 执行器包装器提供顶层直调；guard 拦内层 | 根注册表直接暴露；同样只在顶层 | 0.3/0.4 的 PTC SDK 不再出现 ask；内层调用不会落回 120 秒预算 |
| 工具表读取 | `schemas()` | `getAll(scope)` / `getRegistration()` | `readToolTable` / `probeToolRegistration` 按 API 自动回退；读不到就标记未知，不误报 |
| 预设插件 | 含 workflow/ralph（已禁用） | 0.4 已无这些包及 `workflowEngine` | 从两份预设中移除相应禁用行与隔离键 |
| 客户端设置页 | `settings.plugins.tab` | 0.3 起该 slot 已删除 | 统一迁到 0.2.2–0.4 都有的 `settings.section`，带导航标签 |
| 客户端包注入 | 挂过不存在的 `dsh-client-runtime` | 同样不存在 | 移除该 inject；只保留真实存在的 `dsh-client-ui-slots` |

## 用户行为不变量

- `ask_user_question` 仍是**阻塞式等待**（`mode: legacy`），并且只从顶层调用；等待用户回答不进入 `run_code` 的执行预算。
- `run_code` 仍是 PTC 程序入口，默认 120 秒执行预算不变；其他工具仍作为程序绑定，不变成顶层工具。
- Wish 预设的裁剪面不变：技能目录、skill 工具、codex/claude-code 子代理、插件管理仍禁用；工具输出裁剪配置不变。
- 超出 `engines.dsh` 的未来版本会被 DSH 拒绝加载；扩展支持时先在此矩阵补实测记录再放宽范围。

## 已知边界

- **0.3/0.4 不公开枚举 PTC 程序绑定的 API**：`/po06/api/tools` 与插件的“能力清单”只能列出所选根注册表的直接入口（`run_code`、`ask_user_question`），模型实际拿到的 SDK 仍含全部程序绑定。0.2.2 的旧表读取方式不受影响。
- 客户端 UI 已完成 slot/入口装配核对，但未在无浏览器环境中做像素级/点击级回归。
