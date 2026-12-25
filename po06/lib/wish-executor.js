// Wish 工具执行器：PTC 负责 run_code，ask_user_question 顶层直调。
//
// DSH 自带的 PTC executor 只允许 run_code 顶层直调，所以这里包一层混合执行器：
//   - 普通工具与 run_code 保持原来的 PTC 行为（含 120 秒执行预算）；
//   - ask_user_question 交给原生执行管线，在顶层阻塞等待用户，不进 run_code 预算；
//   - run_code 里再调 ask_user_question 会被 scope guard 拦下。
// 组合逻辑在 ./wish-executor-core.js，便于不依赖宿主包做单元测试。
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { PtcExecutor } from '@deepseek-ai/dsh-tool-executor-ptc'
import { mountWishHybridExecutor } from './wish-executor-core.js'

export const name = 'wish-tool-executor'
export const inject = ['tools', 'systemPrompt', 'ptcRuntime']

export function apply(ctx, config = {}) {
  mountWishHybridExecutor(ctx, { PtcExecutor, NativeToolExecutor }, config)
}
