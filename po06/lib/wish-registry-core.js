// Wish 模式在 DSH 0.3/0.4 的混合工具面（ToolRegistry 版本）。
//
// 0.3 把工具执行器 API 从 setExecutor()/ToolExecutor 改成了 setRoot()/ToolRegistry：
// 一个根注册表决定模型能直接调哪些工具，PTC 根注册表只直接暴露 run_code，其余工具只在
// 程序里作为绑定出现。这里用组合的方式同时暴露 run_code（PTC）与 ask_user_question（原生），
// 并把 ask_user_question 从 PTC 的绑定源里过滤掉——它不在 SDK 里，只能顶层直调，等用户回答
// 也就不占 run_code 的执行预算。run_code 及其 120 秒预算完全由原始 PtcToolRegistry 保留。
//
// 纯组合逻辑，不静态依赖宿主包，便于跨版本单测；宿主类由 wish-executor.js 动态 import 注入。

import { TOP_LEVEL_ASK, hybridPtcInstruction, createTopLevelOnlyGuard } from './wish-executor-core.js'

const RUN_CODE = 'run_code'

function withoutAsk(source, ask) {
  return {
    get(name, scope) {
      return name === ask ? undefined : source.get(name, scope)
    },
    getAll(scope) {
      return source.getAll(scope).filter(tool => tool.name !== ask)
    },
  }
}

/**
 * 组合 PTC 根与原生直调工具，形成模型看到的 Wish 工具面。
 * @param {{ ptc: object, native: object, ask?: string }} options
 */
export function createWishHybridToolRegistry({ ptc, native, ask = TOP_LEVEL_ASK } = {}) {
  if (!ptc || typeof ptc.register !== 'function' || typeof ptc.include !== 'function'
    || typeof ptc.get !== 'function' || typeof ptc.getAll !== 'function') {
    throw new TypeError('createWishHybridToolRegistry: ptc must be a ToolRegistry')
  }
  if (!native || typeof native.register !== 'function' || typeof native.include !== 'function'
    || typeof native.get !== 'function' || typeof native.getAll !== 'function') {
    throw new TypeError('createWishHybridToolRegistry: native must be a ToolRegistry')
  }
  return {
    register(tool) {
      // ask_user_question 必须只出现在顶层；其他注册照常成为 PTC 程序绑定。
      if (tool && tool.name === ask) return native.register(tool)
      return ptc.register(tool)
    },
    include(source) {
      const offDirect = native.include(source)
      let offBindings
      try {
        offBindings = ptc.include(withoutAsk(source, ask))
      } catch (error) {
        try { offDirect() } catch { /* best effort */ }
        throw error
      }
      return () => {
        offBindings()
        offDirect()
      }
    },
    get(name, scope) {
      if (name === RUN_CODE) return ptc.get(RUN_CODE, scope)
      if (name === ask) return native.get(ask, scope)
      return undefined
    },
    getAll(scope) {
      const direct = []
      const running = ptc.get(RUN_CODE, scope)
      if (running !== undefined) direct.push(running)
      const asking = native.get(ask, scope)
      if (asking !== undefined) direct.push(asking)
      return direct
    },
  }
}

/**
 * 把混合根注册表装进当前 Cordis 作用域（Wish 预设）。
 * @param {object} ctx - 提供 tools/systemPrompt 服务的 Cordis 上下文
 * @param {{ PtcToolRegistry: Function, NativeToolRegistry: Function }} constructors
 * @param {object} config - 透传给 PtcToolRegistry 的程序调用限额配置
 */
export function mountWishRegistryRoot(ctx, constructors, config = {}) {
  const PtcToolRegistry = constructors?.PtcToolRegistry
  const NativeToolRegistry = constructors?.NativeToolRegistry
  if (typeof PtcToolRegistry !== 'function' || typeof NativeToolRegistry !== 'function') {
    throw new TypeError('mountWishRegistryRoot: PtcToolRegistry and NativeToolRegistry constructors are required')
  }
  if (!ctx || !ctx.tools || typeof ctx.tools.setRoot !== 'function') {
    throw new Error('mountWishRegistryRoot: DSH tool root registry API is unavailable')
  }
  const ptc = new PtcToolRegistry(ctx, { name: RUN_CODE, host: 'bound', config: config ?? {} })
  const native = new NativeToolRegistry('wish direct tool registry')
  const registry = createWishHybridToolRegistry({ ptc, native })
  ctx.tools.setRoot(registry)

  const order = (name) => ctx.systemPrompt.getSectionOrder(name)
  const askDeclared = (toolStep) => toolStep?.declarations?.some(tool => tool && tool.name === TOP_LEVEL_ASK) === true
  ctx.systemPrompt.section({
    name: 'tools:ptc-only',
    order: order('PTC_ONLY'),
    interpolate: false,
    text: ({ toolStep }) => {
      if (!ptc.declaredBy(toolStep)) return ''
      return hybridPtcInstruction(askDeclared(toolStep) ? [TOP_LEVEL_ASK] : [])
    },
  })
  ctx.systemPrompt.section({
    name: 'tools:sdk',
    order: order('TOOLS_SDK'),
    interpolate: false,
    text: ({ toolStep }) => toolStep !== undefined && ptc.declaredBy(toolStep) ? ptc.renderSdk(toolStep) : '',
  })
  ctx.tools.guard(createTopLevelOnlyGuard())
  return registry
}
