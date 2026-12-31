import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TOP_LEVEL_ASK,
  PTC_ONLY_SECTION,
  PTC_SDK_SECTION,
  TOP_LEVEL_ONLY_CODE,
} from '../lib/wish-executor-core.js'
import { createWishHybridToolRegistry, mountWishRegistryRoot } from '../lib/wish-registry-core.js'

const RUN_CODE = 'run_code'
const def = (name) => ({ name, description: name + ' tool' })

function makeRegistry(label = 'registry') {
  const own = new Map()
  const sources = new Set()
  return {
    label,
    own,
    sources,
    register(tool) {
      if (own.has(tool.name)) throw new Error('duplicate ' + tool.name)
      own.set(tool.name, tool)
      return () => { own.delete(tool.name) }
    },
    include(source) {
      sources.add(source)
      return () => { sources.delete(source) }
    },
    get(name, scope) {
      if (own.has(name)) return own.get(name)
      for (const source of [...sources].reverse()) {
        const found = source.get(name, scope)
        if (found !== undefined) return found
      }
      return undefined
    },
    getAll(scope) {
      const out = [...own.values()]
      const seen = new Set(out.map(tool => tool.name))
      for (const source of [...sources].reverse()) {
        for (const tool of source.getAll(scope)) {
          if (seen.has(tool.name)) continue
          seen.add(tool.name)
          out.push(tool)
        }
      }
      return out
    },
  }
}

function makePtc() {
  const registry = makeRegistry('ptc')
  registry.register(def(RUN_CODE))
  return {
    ...registry,
    declaredBy(toolStep) {
      return toolStep?.declarations?.some(tool => tool.name === RUN_CODE) === true
    },
    renderSdk(toolStep) {
      return 'SDK(' + registry.getAll(toolStep?.agent).map(tool => tool.name).join(',') + ')'
    },
  }
}

function makeSource() {
  const registry = makeRegistry('scope-registrations')
  for (const name of ['bash', 'posix', TOP_LEVEL_ASK]) registry.register(def(name))
  return registry
}

test('hybrid root exposes run_code + ask_user_question and hides ask from PTC bindings', () => {
  const ptc = makePtc()
  const native = makeRegistry('native')
  const source = makeSource()
  const root = createWishHybridToolRegistry({ ptc, native })
  const off = root.include(source)

  assert.equal(root.get(RUN_CODE).name, RUN_CODE)
  assert.equal(root.get(TOP_LEVEL_ASK).name, TOP_LEVEL_ASK)
  assert.equal(root.get('bash'), undefined, '其他工具只能作为 PTC 程序绑定，不能顶层直调')
  assert.deepEqual(root.getAll().map(tool => tool.name), [RUN_CODE, TOP_LEVEL_ASK])

  assert.equal(ptc.sources.size, 1)
  const bindings = [...ptc.sources][0]
  assert.equal(bindings.get(TOP_LEVEL_ASK), undefined, 'ask 不能进 PTC 绑定源')
  assert.deepEqual(bindings.getAll().map(tool => tool.name), ['bash', 'posix'])
  assert.equal(native.sources.size, 1)
  assert.equal([...native.sources][0], source, '原生半边拿到完整注册源')

  off()
  assert.equal(ptc.sources.size, 0)
  assert.equal(native.sources.size, 0)
  assert.equal(root.get(TOP_LEVEL_ASK), undefined)
  assert.deepEqual(root.getAll().map(tool => tool.name), [RUN_CODE])
})

test('register() routes ask directly to native and other tools into PTC bindings', () => {
  const ptc = makePtc()
  const native = makeRegistry('native')
  const root = createWishHybridToolRegistry({ ptc, native })
  root.register(def(TOP_LEVEL_ASK))
  root.register(def('helper'))
  assert.equal(root.get(TOP_LEVEL_ASK).name, TOP_LEVEL_ASK)
  assert.equal(root.get('helper'), undefined)
  assert.equal(ptc.get('helper').name, 'helper')
  assert.ok(native.get('helper') === undefined, 'native 只直调 ask')
})

test('include cleans up the native inclusion when the PTC binding source rejects it', () => {
  const native = makeRegistry('native')
  const ptc = { ...makePtc(), include() { throw new Error('broken binding') } }
  const root = createWishHybridToolRegistry({ ptc, native })
  assert.throws(() => root.include(makeSource()), /broken binding/)
  assert.equal(native.sources.size, 0)
})

test('mountWishRegistryRoot registers the root, prompt sections, and guard', () => {
  const calls = { roots: [], sections: [], guards: [], ptcOptions: [], nativeLabels: [] }
  const source = makeSource()
  const ptcInstanceRef = {}
  const nativeInstanceRef = {}
  class FakePtc {
    constructor(ctx, options) {
      calls.ptcOptions.push(options)
      Object.assign(this, makePtc())
      ptcInstanceRef.instance = this
    }
  }
  class FakeNative {
    constructor(label) {
      calls.nativeLabels.push(label)
      Object.assign(this, makeRegistry('native'))
      nativeInstanceRef.instance = this
    }
  }
  const ctx = {
    tools: {
      setRoot(root) {
        calls.roots.push(root)
        root.include(source)
        return () => {}
      },
      guard(fn) { calls.guards.push(fn); return () => {} },
    },
    systemPrompt: {
      getSectionOrder(name) { return name === 'PTC_ONLY' ? 100 : 200 },
      section(section) { calls.sections.push(section); return () => {} },
    },
  }
  const root = mountWishRegistryRoot(ctx, { PtcToolRegistry: FakePtc, NativeToolRegistry: FakeNative }, { maxParallelSubCalls: 3 })
  assert.equal(calls.roots.length, 1)
  assert.equal(calls.roots[0], root)
  assert.equal(calls.guards.length, 1)
  assert.deepEqual(calls.ptcOptions, [{ name: RUN_CODE, host: 'bound', config: { maxParallelSubCalls: 3 } }])
  assert.deepEqual(calls.nativeLabels, ['wish direct tool registry'])
  assert.deepEqual(calls.sections.map(section => [section.name, section.order, section.interpolate]), [
    [PTC_ONLY_SECTION, 100, false],
    [PTC_SDK_SECTION, 200, false],
  ])
  assert.deepEqual(root.getAll().map(tool => tool.name), [RUN_CODE, TOP_LEVEL_ASK])
  assert.deepEqual(ptcInstanceRef.instance.sources.size, 1)
  assert.deepEqual([...ptcInstanceRef.instance.sources][0].getAll().map(tool => tool.name), ['bash', 'posix'])
  assert.deepEqual(nativeInstanceRef.instance.getAll().map(tool => tool.name), ['bash', 'posix', TOP_LEVEL_ASK])

  const instruction = calls.sections[0].text
  const sdk = calls.sections[1].text
  const withAsk = { agent: {}, declarations: [{ name: RUN_CODE }, { name: TOP_LEVEL_ASK }] }
  const withoutAsk = { agent: {}, declarations: [{ name: RUN_CODE }] }
  assert.match(instruction({ toolStep: withAsk }), /ask_user_question/)
  assert.match(instruction({ toolStep: withAsk }), /can be called directly/)
  assert.doesNotMatch(instruction({ toolStep: withoutAsk }), /ask_user_question/)
  assert.equal(instruction({ toolStep: { declarations: [] } }), '')
  assert.equal(sdk({ toolStep: withAsk }), 'SDK(' + [RUN_CODE, 'bash', 'posix'].join(',') + ')')
  assert.equal(sdk({ toolStep: { declarations: [] } }), '')
  assert.equal(calls.guards[0]({ name: TOP_LEVEL_ASK }), undefined)
  assert.equal(calls.guards[0]({ name: TOP_LEVEL_ASK, parent: {} }).info.code, TOP_LEVEL_ONLY_CODE)
})
