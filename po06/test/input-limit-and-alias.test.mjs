// 输入侧上限与中文别名（2026-12-14 真机回归）
//
// ① 原话太长时，优化层必须**明确降级**（跳过 + 可归因理由），而不是把一句
//    笼统的报错甩给用户、或干脆静默丢掉输出层。
// ② 中文提示词下模型把 `intent` 写成 `意图`（对象或字符串）时，这份产出**不该**
//    被判不合格——其余键（add/scaffold/ask）完全正确，丢掉它等于白白浪费一次调用。
import test from 'node:test'
import assert from 'node:assert/strict'
import { inputTooLarge, OPTIMIZER_MAX_INPUT_CHARS, parseOptimizerValue, normalizeOptimizerValue } from '../lib/optimizer-protocol.js'

test('原话超过输入侧上限时如实判定，且边界值本身不算超限', () => {
  assert.equal(inputTooLarge(''), false)
  assert.equal(inputTooLarge('x'.repeat(OPTIMIZER_MAX_INPUT_CHARS)), false, '正好等于上限不算超限')
  assert.equal(inputTooLarge('x'.repeat(OPTIMIZER_MAX_INPUT_CHARS + 1)), true, '超一个字符就算超限')
  assert.equal(inputTooLarge(null), false)
  assert.equal(inputTooLarge(undefined), false)
})

test('中文别名 意图（对象）被归一化，其余内容原样保留', () => {
  const value = {
    意图: { text: '读取 PR 的修改', relation: 'continue' },
    add: ['按主张—改动—依据组织。'],
    scaffold: [],
    ask: ['只复述还是也评判？'],
  }
  const parsed = parseOptimizerValue(value)
  assert.equal(parsed.ok, true, '中文别名不该让整份产出报废：' + parsed.reason)
  assert.equal(parsed.optimizer.intent.text, '读取 PR 的修改')
  assert.equal(parsed.optimizer.intent.relation, 'continue')
  assert.deepEqual(parsed.optimizer.add, ['按主张—改动—依据组织。'])
  assert.deepEqual(parsed.optimizer.ask, ['只复述还是也评判？'])
  assert.ok(parsed.warnings.some((w) => /意图/.test(w)), '归一化必须被记进 warnings（不许静默）')
})

test('中文别名 意图（字符串）被归一化，关系按 uncertain 处理', () => {
  const parsed = parseOptimizerValue({ 意图: '先读文件再给建议', add: ['保留证据链。'], scaffold: [], ask: [] })
  assert.equal(parsed.ok, true, '字符串意图不该判不合格：' + parsed.reason)
  assert.equal(parsed.optimizer.intent.text, '先读文件再给建议')
  assert.equal(parsed.optimizer.intent.relation, 'uncertain', '没说清关系时如实记 uncertain')
})

test('中文别名 意图 也能拿到顶层 relation（review 实测的纯 bug）', () => {
  const parsed = parseOptimizerValue({ 意图: '继续', relation: 'continue', add: ['x'], scaffold: [], ask: [] })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.optimizer.intent.text, '继续')
  assert.equal(parsed.optimizer.intent.relation, 'continue', '顶层 relation 必须被认，不能退成 uncertain')
})

test('英文 intent 键仍然优先，不受中文别名影响', () => {
  const parsed = parseOptimizerValue({ intent: { text: 'English', relation: 'new' }, 意图: { text: '中文', relation: 'continue' }, add: [], scaffold: [], ask: [] })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.optimizer.intent.text, 'English', '两个键都在时以 intent 为准')
})

test('归一化器不会凭空造出模型没说过的意图', () => {
  const n = normalizeOptimizerValue({ add: ['x'] })
  assert.equal(n.value.intent, undefined, '没有意图键就不能凭空补一个')
})
