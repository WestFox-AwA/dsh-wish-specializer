import test from 'node:test'
import assert from 'node:assert/strict'
import { readToolTable, probeToolRegistration, registerPosixTool } from '../lib/index.js'

function oldHost() {
  const rows = [{ name: 'bash', description: 'host bash', parameters: { type: 'object' } }]
  return {
    rows,
    tools: {
      schemas() { return rows },
      register() { return () => {} },
    },
  }
}

function registryHost({ getRegistration = true, get = true } = {}) {
  const defs = new Map()
  const seen = []
  let lastScope
  const tools = {
    register(def) {
      seen.push(def)
      defs.set(def.name, def)
      return () => { defs.delete(def.name) }
    },
    getAll(scope) {
      lastScope = scope
      return [...defs.values()]
    },
  }
  if (get) tools.get = (name) => defs.get(name)
  if (getRegistration) tools.getRegistration = (name) => defs.get(name)
  return {
    seen,
    defs,
    tools,
    get lastScope() { return lastScope },
    ctx: { get: (service) => service === 'tools' ? tools : undefined },
  }
}

test('readToolTable supports the 0.2 schemas(), the 0.3/0.4 getAll(scope), and unknown hosts', () => {
  assert.deepEqual(readToolTable(oldHost().tools), oldHost().rows)
  const host = registryHost()
  const scope = { id: 'agent-1' }
  assert.deepEqual(readToolTable(host.tools, scope), [])
  host.tools.register({ name: 'posix' })
  assert.deepEqual(readToolTable(host.tools, scope).map(row => row.name), ['posix'])
  assert.equal(host.lastScope, scope, 'new API 必须把 agent/scope 传给 getAll')
  assert.equal(readToolTable({}), null)
  assert.equal(readToolTable(null), null)
})

test('probeToolRegistration distinguishes present, absent, and unknowable', () => {
  const old = oldHost()
  assert.equal(probeToolRegistration(old.tools, 'bash').known, true)
  assert.equal(probeToolRegistration(old.tools, 'bash').row.name, 'bash')
  assert.equal(probeToolRegistration(old.tools, 'missing').row, null)

  const modern = registryHost()
  modern.tools.register({ name: 'bash' })
  assert.equal(probeToolRegistration(modern.tools, 'bash').row.name, 'bash')
  assert.equal(probeToolRegistration(modern.tools, 'missing').row, null)

  const readonly031 = { register() { return () => {} }, getAll() { return [] } }
  assert.deepEqual(probeToolRegistration(readonly031, 'posix'), { known: false, row: null })
})

test('registerPosixTool reads back through getRegistration on the 0.4 registry API', () => {
  const host = registryHost()
  const step = registerPosixTool(host.ctx, { steps: {} })
  assert.equal(step.ok, true, step.reason || '')
  assert.equal(host.seen.length, 1)
  assert.equal(step.schemaReadBack.found, true, 'getRegistration 必须能读回刚注册的 posix')
  assert.equal(step.schemaReadBack.objectRooted, true)
  assert.equal(step.schemaReadBack.type, 'object')
})

test('registerPosixTool still registers when the host has no read-back API, and says so', () => {
  const host = registryHost({ getRegistration: false, get: false })
  const step = registerPosixTool(host.ctx, { steps: {} })
  assert.equal(step.ok, true, step.reason || '')
  assert.equal(Object.prototype.hasOwnProperty.call(host.tools, 'schemas'), false)
  assert.equal(step.schemaReadBack.found, false, '没有读回口时不能假装读到了')
  assert.equal(step.schemaReadBack.reason, 'no-readback-api')
  assert.equal(host.seen.length, 1, '注册本身必须仍然发生')
})
