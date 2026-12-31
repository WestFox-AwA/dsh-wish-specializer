// Wish 工具执行器：PTC 负责 run_code，ask_user_question 顶层直调。
//
// DSH 自带的 PTC 执行面只允许 run_code 顶层直调，所以这里包一层混合执行器：
//   - 普通工具与 run_code 保持原来的 PTC 行为（含 120 秒执行预算）；
//   - ask_user_question 交给原生执行面，在顶层阻塞等待用户，不进 run_code 预算；
//   - run_code 里再调 ask_user_question 会被 scope guard 拦下。
//
// 两代宿主 API 由 setRoot()/setExecutor() 自动选择：
//   - 0.2.2: ToolExecutor + ctx.tools.setExecutor()（executor 文件）
//   - 0.3/0.4: ToolRegistry 根 + ctx.tools.setRoot()（registry 文件）
// 组合逻辑在各自 *-core.js 里，便于不依赖宿主包做单元测试。
import { chooseWishExecutorApi, mountWishHybridExecutor } from './wish-executor-core.js'
import { mountWishRegistryRoot } from './wish-registry-core.js'

export const name = 'wish-tool-executor'
export const inject = ['tools', 'systemPrompt', 'ptcRuntime']

export async function apply(ctx, config = {}) {
  const api = chooseWishExecutorApi(ctx.tools)
  if (api === 'registry') {
    const [{ PtcToolRegistry }, { NativeToolRegistry }] = await Promise.all([
      import('@deepseek-ai/dsh-tool-registry-ptc'),
      import('@deepseek-ai/dsh-tool-registry-native'),
    ])
    mountWishRegistryRoot(ctx, { PtcToolRegistry, NativeToolRegistry }, config)
    return
  }
  if (api === 'executor') {
    const [{ PtcExecutor }, { NativeToolExecutor }] = await Promise.all([
      import('@deepseek-ai/dsh-tool-executor-ptc'),
      import('@deepseek-ai/dsh-tool-executor-native'),
    ])
    mountWishHybridExecutor(ctx, { PtcExecutor, NativeToolExecutor }, config)
    return
  }
  throw new Error('wish-tool-executor: unsupported DSH tools API (neither setRoot nor setExecutor is available)')
}
