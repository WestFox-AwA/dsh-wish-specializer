import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TOP_LEVEL_ASK,
  PTC_ONLY_SECTION,
  PTC_SDK_SECTION,
  TOP_LEVEL_ONLY_CODE,
  chooseWishExecutorApi,
  hybridPtcInstruction,
  createWishHybridExecutor,
  createTopLevelOnlyGuard,
  mountWishHybridExecutor,
} from '../lib/wish-executor-core.js'

const TOOL_DEFS = [
  { name: 'ask_user_question' },
  { name: 'bash' },
  { name: 'wish_check' },
]

function fakePtc() {
  const batches = []
  const ptc = {
    batches,
    sections: [
      { name: PTC_ONLY_SECTION, order: 100, interpolate: false, text: 'original PTC-only instruction' },
      { name: PTC_SDK_SECTION, order: 110, interpolate: false, text: tools => 'SDK:' + tools.map(tool => tool.name).join(',') },
    ],
    describe() {
      return { schemas: [{ name: 'run_code' }], knownNames: ['run_code'] }
    },
    async execute(input) {
      batches.push(input)
      return {
        results: input.calls.map(call => ({ callId: call.id, result: { source: 'ptc' } })),
        additionalContexts: [{ from: 'ptc' }],
        concluded: false,
      }
    },
  }
  return ptc
}

function fakeNative() {
  const batches = []
  const native = {
    batches,
    describe(tools) {
      return { schemas: tools.map(tool => ({ name: tool.name })) }
    },
    async execute(input) {
      batches.push(input)
      return {
        results: input.calls.map(call => ({ callId: call.id, result: { source: 'native' } })),
        additionalContexts: [{ from: 'native' }],
        concluded: true,
      }
    },
  }
  return native
}

test('hybrid instruction names both direct tools and keeps other tools in the SDK', () => {
  const text = hybridPtcInstruction([TOP_LEVEL_ASK])
  assert.match(text, /Only `run_code` and `ask_user_question` can be called directly/)
  assert.match(text, /call it directly when you need the user/)
  assert.match(text, /outside a program's execution budget/)
  const minimal = hybridPtcInstruction([])
  assert.match(minimal, /Only `run_code` can be called directly/)
  assert.ok(!minimal.includes(TOP_LEVEL_ASK))
})

test('describe() exposes ask_user_question at the top level and keeps run_code', () => {
  const executor = createWishHybridExecutor({ ptc: fakePtc(), native: fakeNative() })
  const described = executor.describe(TOOL_DEFS)
  assert.deepEqual(described.schemas.map(schema => schema.name), ['run_code', 'ask_user_question'])
  assert.deepEqual(described.knownNames, ['run_code', 'ask_user_question'])
})

test('describe() does not advertise the direct tool when the step hides it', () => {
  const native = fakeNative()
  const executor = createWishHybridExecutor({ ptc: fakePtc(), native })
  const described = executor.describe([{ name: 'bash' }])
  assert.deepEqual(described.schemas.map(schema => schema.name), ['run_code'])
  assert.deepEqual(described.knownNames, ['run_code'])
  assert.equal(native.batches.length, 0)
})

test('the SDK section drops ask_user_question and the instruction follows visible tools', () => {
  const executor = createWishHybridExecutor({ ptc: fakePtc(), native: fakeNative() })
  const sections = new Map(executor.sections.map(section => [section.name, section]))
  const instruction = sections.get(PTC_ONLY_SECTION)
  assert.equal(instruction.order, 100)
  assert.match(instruction.text(TOOL_DEFS), /ask_user_question/)
  assert.match(sections.get(PTC_SDK_SECTION).text(TOOL_DEFS), /^SDK:bash,wish_check$/)
  // 看不到提问工具的步骤退回 PTC 原文，SDK 也自然不含它。
  const hidden = [{ name: 'bash' }]
  assert.equal(instruction.text(hidden), 'original PTC-only instruction')
  assert.equal(sections.get(PTC_SDK_SECTION).text(hidden), 'SDK:bash')
})

test('execute() routes ask_user_question to native and run_code to PTC in model order', async () => {
  const ptc = fakePtc()
  const native = fakeNative()
  const executor = createWishHybridExecutor({ ptc, native })
  const signal = new AbortController().signal
  const agent = { id: 'agent-1' }
  const log = { turn: 1, step: 2 }
  const input = {
    calls: [
      { id: 'ask-1', name: TOP_LEVEL_ASK },
      { id: 'run-1', name: 'run_code' },
      { id: 'ask-2', name: TOP_LEVEL_ASK },
    ],
    signal,
    agent,
    log,
    maxParallelToolCalls: 4,
  }
  const outcome = await executor.execute(input)
  assert.deepEqual(outcome.results.map(result => result.callId), ['ask-1', 'run-1', 'ask-2'])
  assert.equal(native.batches.length, 2)
  assert.equal(ptc.batches.length, 1)
  assert.deepEqual(native.batches.map(batch => batch.calls.map(call => call.name)), [[TOP_LEVEL_ASK], [TOP_LEVEL_ASK]])
  assert.deepEqual(ptc.batches[0].calls.map(call => call.name), ['run_code'])
  for (const batch of [...native.batches, ...ptc.batches]) {
    assert.equal(batch.signal, signal)
    assert.equal(batch.agent, agent)
    assert.equal(batch.log, log)
    assert.equal(batch.maxParallelToolCalls, 4)
    assert.equal(batch.calls.length, 1)
  }
  assert.deepEqual(outcome.additionalContexts, [{ from: 'native' }, { from: 'ptc' }, { from: 'native' }])
  assert.equal(outcome.concluded, true)
  assert.equal(input.calls.length, 3, 'the caller batch stays intact')
})

test('nested ask_user_question is denied; direct ask and other nested tools pass the guard', () => {
  const guard = createTopLevelOnlyGuard()
  assert.equal(guard({ name: TOP_LEVEL_ASK }), undefined)
  assert.equal(guard({ name: 'bash', parent: Symbol('run_code') }), undefined)
  const denial = guard({ name: TOP_LEVEL_ASK, parent: Symbol('run_code') })
  assert.match(denial.reason, /directly at the top level/)
  assert.equal(denial.info.code, TOP_LEVEL_ONLY_CODE)
})

test('a changed PTC section contract fails loudly instead of silently regressing', () => {
  const native = fakeNative()
  const noSections = { sections: [], describe: () => ({ schemas: [] }), execute: async () => ({ results: [] }) }
  assert.throws(() => createWishHybridExecutor({ ptc: noSections, native }), /tools:ptc-only/)
  assert.throws(
    () => createWishHybridExecutor({ ptc: { ...noSections, sections: [{ name: PTC_ONLY_SECTION, text: '' }] }, native }),
    /tools:sdk/,
  )
})

test('chooses the DSH tool API generation from the service shape', () => {
  assert.equal(chooseWishExecutorApi({ setRoot() {}, setExecutor() {} }), 'registry', '0.3/0.4 的 setRoot 优先')
  assert.equal(chooseWishExecutorApi({ setRoot() {} }), 'registry')
  assert.equal(chooseWishExecutorApi({ setExecutor() {} }), 'executor', '0.2.2 走 setExecutor')
  assert.equal(chooseWishExecutorApi({}), 'unsupported')
  assert.equal(chooseWishExecutorApi(null), 'unsupported')
})

test('mountWishHybridExecutor wires the PTC config, the executor, and the nested-ask guard', () => {
  const made = { ptc: [], native: [] }
  class FakePtc {
    constructor(ctx, config) {
      made.ptc.push({ ctx, config, instance: this })
      Object.assign(this, fakePtc())
    }
  }
  class FakeNative {
    constructor(ctx) {
      made.native.push({ ctx, instance: this })
      Object.assign(this, fakeNative())
    }
  }
  const setExecutor = []
  const guards = []
  const ctx = {
    tools: {
      setExecutor(executor) { setExecutor.push(executor); return () => {} },
      guard(guard) { guards.push(guard); return () => {} },
    },
  }
  const executor = mountWishHybridExecutor(ctx, { PtcExecutor: FakePtc, NativeToolExecutor: FakeNative }, { maxParallelSubCalls: 4 })
  assert.equal(setExecutor.length, 1)
  assert.equal(setExecutor[0], executor)
  assert.equal(guards.length, 1)
  assert.equal(made.ptc.length, 1)
  assert.equal(made.ptc[0].ctx, ctx)
  assert.deepEqual(made.ptc[0].config, { maxParallelSubCalls: 4 })
  assert.equal(made.native.length, 1)
  assert.equal(made.native[0].ctx, ctx)
  assert.equal(guards[0]({ name: TOP_LEVEL_ASK }), undefined)
  assert.equal(guards[0]({ name: TOP_LEVEL_ASK, parent: Symbol('run_code') }).info.code, TOP_LEVEL_ONLY_CODE)
  assert.throws(() => mountWishHybridExecutor(ctx, {}), /PtcExecutor and NativeToolExecutor/)
})
