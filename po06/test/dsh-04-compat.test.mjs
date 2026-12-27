// DSH 0.4.0-rc.1 宿主运行时契约回归测试：
// 覆盖 0.4 移除/变更的 6 条关键路径，确保在无旧版 API（schemas/inspect/settings.plugins.tab/checkpoint）下
// 所有功能正常，且不触发废弃 API 告警。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TEMP_HOME = mkdtempSync(join(tmpdir(), 'po06-dsh04-'))
process.env.DSH_HOME = TEMP_HOME
process.on('exit', () => { try { rmSync(TEMP_HOME, { recursive: true, force: true }) } catch { /* noop */ } })

const [{ apply, adapter, registerPosixTool }, { registerAdvisorTool }, { registerAdvisorStageTool }, { createControlHandler }] = await Promise.all([
  import('../lib/index.js'),
  import('../lib/advisor.js'),
  import('../lib/advisor-stage-tool.js'),
  import('../lib/control-api.js'),
])

function fakeRes() {
  const rec = { status: 0, headers: {}, body: '' }
  return {
    rec,
    res: {
      writeHead(s, h) { rec.status = s; rec.headers = h || {} },
      end(b) { rec.body = b || '' },
    },
  }
}

test('DSH 0.4: consult_task 与 advisor_stage 显式声明 host: independent', () => {
  const registered = []
  const scope = { tools: { register: (def) => { registered.push(def); return () => {} } } }
  registerAdvisorTool(scope, async () => ({ ok: true }))
  registerAdvisorStageTool(scope, {})
  const consult = registered.find((d) => d.name === 'consult_task')
  const stage = registered.find((d) => d.name === 'advisor_stage')
  assert.equal(consult?.host, 'independent')
  assert.equal(stage?.host, 'independent')
})

test('DSH 0.4: registerPosixTool 在无 tools.schemas() 时通过 getRegistration 回读 schema', () => {
  const table = new Map()
  const tools = {
    register(def) { table.set(def.name, def); return () => table.delete(def.name) },
    getRegistration(name) { return table.get(name) },
    getAll() { return [{ name: 'run_code', description: 'PTC entry' }] },
  }
  const ctx = { get: (k) => (k === 'tools' ? tools : null), inject: () => {} }
  const report = { steps: {} }
  const step = registerPosixTool(ctx, report)
  assert.equal(step.ok, true)
  assert.equal(step.schemaReadBack?.found, true)
  assert.equal(step.schemaReadBack?.objectRooted, true)
  assert.equal(step.schemaReadBack?.type, 'object')
})

test('DSH 0.4: advisor_stage 优先使用 workingDirectory.get(session) 而非陈旧 session.header.cwd', async () => {
  let registered = null
  const seenRoots = []
  const scope = { tools: { register: (def) => { registered = def; return () => {} } } }
  const stages = { status: (args) => { seenRoots.push(args.root); return { ok: true } } }
  registerAdvisorStageTool(scope, stages, { resolveAccess: async () => ({ ok: true, readTools: true }) })
  const session = { id: 's-wd', header: { cwd: '/old/cwd' } }
  const exec = {
    agent: {
      session,
      ctx: { get: (k) => (k === 'workingDirectory' ? { get: () => '/new/cwd' } : null) },
    },
  }
  const res = await registered.execute({ action: 'status' }, exec)
  assert.equal(res.ok, true)
  assert.deepEqual(seenRoots, ['/new/cwd'])
})

test('DSH 0.4: control-api /preset 动态取 defaultId=standard 而非硬编码 ptc', async () => {
  const handler = createControlHandler({
    home: TEMP_HOME,
    version: '0.9.4',
    getPresets: async () => ({
      ok: true,
      defaultId: 'standard',
      presets: [
        { id: 'standard', name: 'Standard', isDefault: true },
        { id: 'wish', name: 'Wish', isDefault: false },
      ],
    }),
    inspectPreset: async () => ({ preset: 'standard', debug: { inspect: 'ok', eventCount: 0 } }),
    getPresetPending: () => ({ preset: 'wish', at: Date.now() - 1000, sid: '' }),
    sessionFirstSeen: () => Date.now(),
  })
  const { rec, res } = fakeRes()
  await handler({ method: 'GET', url: '/po06/api/preset?session=s-new', headers: { host: '127.0.0.1:18440' } }, res)
  assert.equal(rec.status, 200)
  const payload = JSON.parse(rec.body)
  assert.equal(payload.preset, 'wish', '当默认预设为 standard 且会话头等于默认预设时，应采纳刚选择的 pending 预设 wish')
  assert.equal(payload.notice, null)
})

test('DSH 0.4: apply 在 PTC + 无 inspect/schemas 下完成工具列表、模型查询、预设读取与异步 ProjectionHandle 卸载', async () => {
  let stateOfCalled = false
  let projectionDisposed = false
  let registeredRoute = null
  const mcpTool = { name: 'mcp__demo__ping', description: 'Ping demo server.' }
  const bashTool = { name: 'bash', description: 'Run bash command.' }
  const regMap = new Map([['bash', bashTool], ['mcp__demo__ping', mcpTool]])
  const toolsSvc = {
    register(def) { regMap.set(def.name, def); return () => regMap.delete(def.name) },
    getRegistration(name) { return regMap.get(name) },
    getAll() { return [{ name: 'run_code', description: 'PTC root' }] },
    registrations: { getAll: () => Array.from(regMap.values()) },
  }
  const session = { id: 's-040', seq: 3, header: { cwd: TEMP_HOME, agentPreset: 'standard' }, snapshotEvents: () => [] }
  const agent = {
    session,
    model: { current: async () => ({ provider: 'deepseek', model: 'deepseek-reasoner' }) },
    ctx: {
      tools: toolsSvc,
      get: (k) => (k === 'tools' ? toolsSvc : k === 'agentPresets' ? agentPresetsSvc : null),
    },
  }
  const agentPresetsSvc = {
    defaultId: 'standard',
    list: async () => [
      { id: 'standard', name: 'Standard', isDefault: true },
      { id: 'wish', name: 'Wish', isDefault: false },
    ],
    presetForSession: (s) => (s === session ? 'wish' : null),
    composedPreset: () => 'wish',
  }
  const agentsSvc = { get: (id) => (id === 's-040' ? agent : null), list: () => [agent] }
  const sessionProjectionsSvc = {
    register: async () => ({
      stateOf: () => ({ revision: 0, items: [] }),
      readerFor: () => () => ({ revision: 0, items: [] }),
      dispose: async () => { projectionDisposed = true },
    }),
    stateOf: () => { stateOfCalled = true; return null },
  }
  const services = {
    tools: toolsSvc,
    agents: agentsSvc,
    agentPresets: agentPresetsSvc,
    sessionController: {},
    sessionProjections: sessionProjectionsSvc,
    workingDirectory: { get: () => TEMP_HOME },
    webServer: { register: (r) => { registeredRoute = r; return () => {} } },
  }
  const disposers = []
  const makeScope = () => ({
    ...services,
    get: (k) => services[k] || null,
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
    on: () => () => {},
  })
  const ctx = {
    ...makeScope(),
    inject: (_keys, cb) => { cb(makeScope()) },
  }

  apply(ctx, {})
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(registeredRoute && typeof registeredRoute.handler === 'function', '应注册控制 API 路由')

  const callGet = async (path) => {
    const { rec, res } = fakeRes()
    await registeredRoute.handler({ method: 'GET', url: path, headers: { host: '127.0.0.1:18440' } }, res)
    return { status: rec.status, data: JSON.parse(rec.body) }
  }

  const toolsRes = await callGet('/po06/api/tools')
  assert.equal(toolsRes.status, 200)
  assert.ok(toolsRes.data.tools.includes('bash'), 'PTC 下 /tools 应包含 bash')
  assert.ok(toolsRes.data.tools.includes('mcp__demo__ping'), 'PTC 下 /tools 应包含 MCP 工具')

  const modelRes = await callGet('/po06/api/session-model?session=s-040')
  assert.equal(modelRes.status, 200)
  assert.equal(modelRes.data.provider, 'deepseek')
  assert.equal(modelRes.data.model, 'deepseek-reasoner')
  assert.equal(stateOfCalled, false, '应优先走 agent.model.current()，不得触发废弃的 sessionProjections.stateOf')

  const presetRes = await callGet('/po06/api/preset?session=s-040&debug=1')
  assert.equal(presetRes.status, 200)
  assert.equal(presetRes.data.preset, 'wish')
  assert.equal(presetRes.data.debug?.inspect?.from, 'agentPresets.presetForSession')

  adapter.dispose()
  for (const d of disposers) { try { d() } catch { /* noop */ } }
  assert.equal(projectionDisposed, true, '卸载时应释放异步 ProjectionHandle')
})
