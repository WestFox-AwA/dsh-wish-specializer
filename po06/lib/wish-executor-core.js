// Wish 模式的混合工具面（纯组合逻辑，不依赖宿主包，便于单测）。
//
// 为什么存在：DSH 的 PTC executor 写死「顶层只能直接调 run_code」。如果提问也走
// run_code 内层工具，等人回答就会被算进 PTC 的执行预算：默认 120 秒一到，整个程序
// 被超时终止，提问结果被吞掉。Wish 预设把 ask_user_question 交回原生执行管线顶层
// 直调，其余工具仍走 PTC；run_code 的 120 秒保护原样保留。

export const TOP_LEVEL_ASK = 'ask_user_question'
export const PTC_ONLY_SECTION = 'tools:ptc-only'
export const PTC_SDK_SECTION = 'tools:sdk'
export const TOP_LEVEL_ONLY_CODE = 'WISH_TOP_LEVEL_ONLY'
const RUN_CODE = 'run_code'

/**
 * Select the executor API generation at runtime:
 *  - 0.2.2 and earlier expose ToolsService.setExecutor();
 *  - 0.3/0.4 (since 0.2.3-alpha.2) expose the root-registry ToolsService.setRoot().
 * Returning `unsupported` makes the plugin fail loudly instead of loading silently without a root.
 * @param {object|undefined} tools
 * @returns {'registry'|'executor'|'unsupported'}
 */
export function chooseWishExecutorApi(tools) {
  if (tools && typeof tools.setRoot === 'function') return 'registry'
  if (tools && typeof tools.setExecutor === 'function') return 'executor'
  return 'unsupported'
}

function codeList(names) {
  if (names.length === 1) return '`' + names[0] + '`'
  return names.slice(0, -1).map(name => '`' + name + '`').join(', ') + ' and `' + names[names.length - 1] + '`'
}

/**
 * PTC-only 提示的 Wish 版本：声明有哪些顶层直调工具，并说明其余工具仍从 SDK 里走。
 * @param {readonly string[]} directTools - 除 run_code 外的顶层直调工具名（仅含本步可见的）。
 * @returns {string}
 */
export function hybridPtcInstruction(directTools = []) {
  const direct = [RUN_CODE, ...directTools]
  let text = 'Only ' + codeList(direct) + ' can be called directly — a tool call naming any other tool fails.'
  if (directTools.length === 0) {
    return text + ' Reach every tool the SDK declares below from inside the program.'
  }
  text += ' Reach every tool the SDK declares below from inside a `run_code` program.'
  if (directTools.includes(TOP_LEVEL_ASK)) {
    text += ' `ask_user_question` is not in that SDK: call it directly when you need the user. It waits for the user, and that wait is outside a program\'s execution budget.'
  }
  return text
}

function withInstruction(section, directTools) {
  const original = section.text
  return {
    ...section,
    text: (tools) => {
      const present = directTools.filter(name => tools.some(tool => tool.name === name))
      if (present.length === 0) return typeof original === 'function' ? original(tools) : original
      return hybridPtcInstruction(present)
    },
  }
}

function withoutDirectTools(section, direct) {
  const original = section.text
  return {
    ...section,
    text: (tools) => {
      const remaining = tools.filter(tool => !direct.has(tool.name))
      return typeof original === 'function' ? original(remaining) : original
    },
  }
}

/**
 * 组合 PtcExecutor 与 NativeToolExecutor：
 *   - describe 额外暴露顶层直调工具 schema；
 *   - execute 按调用名把顶层直调工具交给原生管线，把 run_code 交给 PTC；
 *   - SDK 与顶层指令里排除直调工具，避免模型从 run_code 里再调一次。
 * @param {{ ptc: object, native: object, directTools?: readonly string[] }} options
 */
export function createWishHybridExecutor({ ptc, native, directTools = [TOP_LEVEL_ASK] } = {}) {
  if (ptc === undefined || !Array.isArray(ptc.sections) || typeof ptc.describe !== 'function' || typeof ptc.execute !== 'function') {
    throw new TypeError('createWishHybridExecutor: ptc must provide sections, describe(), and execute()')
  }
  if (native === undefined || typeof native.describe !== 'function' || typeof native.execute !== 'function') {
    throw new TypeError('createWishHybridExecutor: native must provide describe() and execute()')
  }
  if (!ptc.sections.some(section => section.name === PTC_ONLY_SECTION)) {
    throw new Error('createWishHybridExecutor: PTC executor has no ' + PTC_ONLY_SECTION + ' section; its interface changed')
  }
  if (!ptc.sections.some(section => section.name === PTC_SDK_SECTION)) {
    throw new Error('createWishHybridExecutor: PTC executor has no ' + PTC_SDK_SECTION + ' section; its interface changed')
  }

  const direct = [...new Set(directTools)].filter(name => name !== RUN_CODE)
  const directSet = new Set(direct)
  const sections = ptc.sections.map(section => {
    if (section.name === PTC_ONLY_SECTION) return withInstruction(section, direct)
    if (section.name === PTC_SDK_SECTION) return withoutDirectTools(section, directSet)
    return section
  })

  return {
    sections,
    describe(tools) {
      const base = ptc.describe(tools)
      const byName = new Map(tools.map(tool => [tool.name, tool]))
      const directDefinitions = direct.map(name => byName.get(name)).filter(Boolean)
      const visibleDirect = directDefinitions.map(tool => tool.name)
      const extra = directDefinitions.length === 0 ? { schemas: [] } : native.describe(directDefinitions)
      return {
        ...base,
        schemas: [...(base.schemas ?? []), ...(extra.schemas ?? [])],
        ...base.knownNames === undefined ? {} : {
          knownNames: [...new Set([...base.knownNames, ...visibleDirect])],
        },
      }
    },
    async execute(input) {
      const results = []
      const additionalContexts = []
      let concluded = false
      for (const call of input.calls) {
        const executor = directSet.has(call.name) ? native : ptc
        const batch = await executor.execute({ ...input, calls: [call] })
        results.push(...(batch.results ?? []))
        additionalContexts.push(...(batch.additionalContexts ?? []))
        if (batch.concluded === true) concluded = true
      }
      return { results, additionalContexts, concluded }
    },
  }
}

/**
 * 顶层直调工具在 PTC 内层出现时必须拦下：内层会重新落回 run_code 的超时预算，
 * 而且这里的目标就是让用户的回答等待不占程序预算。
 * @param {readonly string[]} directTools
 */
export function createTopLevelOnlyGuard(directTools = [TOP_LEVEL_ASK]) {
  const names = new Set(directTools)
  return (execution) => {
    if (execution.parent === undefined || !names.has(execution.name)) return undefined
    return {
      reason: 'Call `' + execution.name + '` directly at the top level instead of inside a `run_code` program: it waits for the user and is not a program tool in Wish mode.',
      info: { name: 'WishTopLevelOnlyError', code: TOP_LEVEL_ONLY_CODE },
    }
  }
}

/**
 * 把混合执行器装进当前 Cordis 作用域（Wish 预设）。两个注册都由效果作用域自动回收。
 * @param {object} ctx - 提供 tools 服务的 Cordis 上下文
 * @param {{ PtcExecutor: Function, NativeToolExecutor: Function }} constructors
 * @param {object} config - 透传给 PtcExecutor 的配置
 */
export function mountWishHybridExecutor(ctx, constructors, config = {}) {
  const PtcExecutor = constructors?.PtcExecutor
  const NativeToolExecutor = constructors?.NativeToolExecutor
  if (typeof PtcExecutor !== 'function' || typeof NativeToolExecutor !== 'function') {
    throw new TypeError('mountWishHybridExecutor: PtcExecutor and NativeToolExecutor constructors are required')
  }
  const ptc = new PtcExecutor(ctx, config)
  const native = new NativeToolExecutor(ctx)
  const executor = createWishHybridExecutor({ ptc, native })
  ctx.tools.setExecutor(executor)
  ctx.tools.guard(createTopLevelOnlyGuard())
  return executor
}
