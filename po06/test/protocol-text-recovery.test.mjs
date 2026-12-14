// 协议文本回收（2026-12-14 真机回归）：模型把工具调用**写成正文**而不是发成结构化调用时，
// 旧实现把它当成「模型的最终产出」交出去 ⇒ 上层找不到 JSON ⇒ 这一轮的建议包整个消失。
// 这组用例把真机失败原文（DSML 调用块）钉住：它必须被还原成结构化调用并跑完。
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runReadOnlyToolLoop } from '../lib/read-tools.js'
import { interpretViaLlm } from '../lib/index.js'
import { handleUserInput } from '../lib/pipeline.js'
import { looksLikeToolProtocol, parseToolProtocol } from '../lib/read-tools.js'

// ⚠ 工具结果的**消息形状**由宿主 llm 模块决定；测试环境里解析不到真实安装树，
// 必须指到夹具，否则循环会因为「形状不明」不造结果消息、悄悄收敛。
const FIXTURE_LLM = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'llm-lib-017.mjs')
process.env.DSH_PO06_LLM_LIB = FIXTURE_LLM

let pass = 0
const failures = []
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy') }
function eq(a, b, what) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what || 'value'}: expected ${y}, got ${x}`) }
const pending = []
function t(name, fn) { pending.push(Promise.resolve().then(fn).then(() => { pass += 1 }, (e) => { failures.push({ name, error: String((e && e.message) || e) }) })) }

const DIRS = []
process.on('exit', () => { for (const d of DIRS) { try { rmSync(d, { recursive: true, force: true }) } catch { /* best effort */ } } })
function tmpRoot() {
  const d = mkdtempSync(join(tmpdir(), 'po06-proto-'))
  DIRS.push(d)
  writeFileSync(join(d, 'note.txt'), 'hello from the tool root\n', 'utf8')
  return d
}

const streamOf = (chunks) => (async function* gen() { for (const c of chunks) yield c })()
const textDelta = (s) => ({ type: 'text-delta', text: s })
const usageChunk = (n) => ({ type: 'usage', usage: { totalTokens: n } })
const finish = (reason = 'stop') => ({ type: 'finish', reason: { kind: reason } })
function stubLlm(sequences) {
  const calls = []
  return { calls, stream(opts) { calls.push(opts); const seq = sequences[Math.min(calls.length - 1, sequences.length - 1)]; return streamOf(seq) } }
}

// 真机原文（2026-12-12 12:01，workbuddy/deepseek-v4.1-flash）：
// 模型把两个调用写成了正文，上层拿它去找 JSON ⇒ `no JSON object found` ⇒ 建议包消失。
const PROTOCOL_TEXT = [
  '',
  '<｜｜DSML｜｜ calls>',
  '<｜｜DSML｜｜ invoke name="run">',
  '<｜｜DSML｜｜ parameter name="command" string="true">ls -la</｜｜DSML｜｜ parameter>',
  '</｜｜DSML｜｜ invoke>',
  '<｜｜DSML｜｜ invoke name="read">',
  '<｜｜DSML｜｜ parameter name="path" string="true">note.txt</｜｜DSML｜｜ parameter>',
  '</｜｜DSML｜｜ invoke>',
  '</｜｜DSML｜｜ calls>',
].join('\n')

const ANSWER = JSON.stringify({ intent: { text: 'Read the note and keep it coherent.', relation: 'new' },
  add: ['Use the hello content from note.txt.'], scaffold: [], ask: [] })

t('协议文本被识别为工具调用而不是答案', () => {
  ok(looksLikeToolProtocol(PROTOCOL_TEXT), 'DSML 调用块必须被认出来')
  eq(looksLikeToolProtocol('这是一段普通回答。'), false, '普通回答不能被误判')
  eq(looksLikeToolProtocol(''), false, '空文本不能被误判')
  eq(looksLikeToolProtocol('{"intent":{"text":"x"}}'), false, '合法 JSON 不能被误判')
})

t('协议文本被还原成结构化调用（参数原样保留）', () => {
  const calls = parseToolProtocol(PROTOCOL_TEXT)
  eq(calls.length, 2, '两个调用都要还原出来')
  eq(calls[0].name, 'run')
  eq(JSON.parse(calls[0].arguments).command, 'ls -la', '命令原样保留')
  eq(calls[1].name, 'read')
  eq(JSON.parse(calls[1].arguments).path, 'note.txt', '路径原样保留')
})

t('协议文本那一轮会真的执行工具并拿到证据，而不是把请求当回答交出去', async () => {
  const root = tmpRoot()
  const llm = stubLlm([
    [textDelta(PROTOCOL_TEXT), usageChunk(7), finish()],
    [textDelta(ANSWER), usageChunk(13), finish()],
  ])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 3 })
  eq(r.ok, true, '不应失败：' + JSON.stringify({ error: r.error }))
  ok(r.toolCalls >= 2, '两个协议调用都要真的执行：' + r.toolCalls)
  ok(r.protocolRecovered === true, '台账必须标出发生过协议文本回收')
  ok(r.trace.some((x) => x.tool === 'read' && x.ok), 'read 必须真的执行过并成功')
  eq(r.text, ANSWER, '最终产出必须是 JSON 答案，不是协议文本')
})

// ⚠ 这一条是「工具结果真的回灌给模型」的守卫（review 发现的 blocker）：
// 只断言「最终产出是 JSON」不够——桩可以无视 messages 直接给答案，
// 于是「结果没回灌」这种缺陷照样全绿。必须直接查**下一轮收到的 messages**。
t('工具结果真的回灌给模型（下一轮能读到刚查到的文件内容）', async () => {
  const root = tmpRoot()
  const llm = stubLlm([
    [textDelta(PROTOCOL_TEXT), usageChunk(7), finish()],
    [textDelta(ANSWER), usageChunk(13), finish()],
  ])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 3 })
  eq(r.ok, true, '不应失败')
  ok(llm.calls.length >= 2, '至少跑了两轮')
  const second = (llm.calls[1].messages || [])
  const toolMsgs = second.filter((m) => m.role === 'tool')
  ok(toolMsgs.length > 0, '下一轮必须收到 role:tool 的结果消息（否则模型拿不到证据）')
  const body = toolMsgs.map((m) => JSON.stringify(m.content)).join(' ')
  ok(body.includes('hello from the tool root'), '回灌的内容里必须有刚读到的文件正文')
})

t('协议文本经过生产解析器后能成包（旧行为是 no JSON object found ⇒ 空包）', async () => {
  const root = tmpRoot()
  const llm = stubLlm([
    [textDelta(PROTOCOL_TEXT), usageChunk(7), finish()],
    [textDelta(ANSWER), usageChunk(13), finish()],
  ])
  const r = await interpretViaLlm({
    llm, cfg: { provider: 'p', model: 'm' }, userPrompt: 'x', system: 'S+TOOLS',
    tools: { enabled: true, root, count: 3, reason: 'enabled' },
  })
  eq(r.via, 'tools')
  eq(r.error, null, '不该有 error')
  eq(r.context.toolProtocolRecovered, true, '上下文里要能看见回收发生过')
  const parsed = await handleUserInput({}, { id: 'protocol-text' }, {
    messageId: 'protocol-run', text: 'x', interpret: async () => { if (r.error) throw new Error(r.error); return r.text },
  })
  eq(parsed.ok, true, '这一轮必须能成包（旧行为在这里失败）')
  eq(parsed.status, 'ready')
  ok(parsed.packet.text.includes('hello content'), '包里有真正的建议')
})

t('模型只写协议文本不放宽时，报一个可归因的错而不是静默丢输出', async () => {
  const root = tmpRoot()
  const llm = stubLlm([[textDelta(PROTOCOL_TEXT), usageChunk(7), finish()]])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 1 })
  eq(r.ok, false, '不放宽时必须失败（而不是假装成功）')
  eq(r.error, 'optimizer-protocol-text-after-finalization', '错误码必须可归因')
})

// 伪 DSML：像协议文本但解析不出调用 ⇒ 必须**如实报错**，不能把这段文本当答案交出去
// （否则又退回 `no JSON object found`，等于没修）。
t('伪 DSML 文本报可归因的错，不被当成模型的答案交出去', async () => {
  const root = tmpRoot()
  const fake = '<｜DSML｜ note>这段不是调用，只是提到了标记</｜DSML｜ note>'
  eq(looksLikeToolProtocol(fake), true, '应当被判为协议文本')
  eq(parseToolProtocol(fake).length, 0, '但解析不出任何调用')
  const llm = stubLlm([[textDelta(fake), usageChunk(7), finish()]])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 2 })
  eq(r.ok, false, '必须失败')
  eq(r.error, 'optimizer-tool-protocol-unparsable', '错误码必须可归因')
  ok(!String(r.text || '').includes('DSML'), '这段文本不能被当成模型的最终产出交出去')
})

// `posix` 是**宿主工具表**里的名字（本循环叫 `run`）：恢复出来的调用必须真的执行，
// 而不是被当成「不存在的工具」拒掉。
t('协议文本里的 posix 调用被等价映射到 run 并真的执行', async () => {
  const root = tmpRoot()
  const proto = '<｜｜DSML｜｜ invoke name="posix"><｜｜DSML｜｜ parameter name="command" string="true">ls</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>'
  const llm = stubLlm([[textDelta(proto), usageChunk(7), finish()],[textDelta(ANSWER), usageChunk(13), finish()]])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 2 })
  ok(r.trace.some((x) => x.tool === 'posix' && x.ok === true), 'posix 调用必须真的执行成功（不能被拒）')
})

// ⚠ 反向守卫（review 发现的 blocker）：**合法答案里引用了 DSML 标记**时，
// 绝不能把它误判成「不可解析协议文本」——本插件讲的就是工具协议，模型解释协议时
// 几乎必然引用这类标记。误判 = 修掉一种吞输出、引入另一种更容易命中的吞输出。
t('合法答案里引用 DSML 标记时按答案处理，不被误判成协议文本', async () => {
  const root = tmpRoot()
  const legit = JSON.stringify({
    intent: { text: 'Explain the tool protocol', relation: 'new' },
    add: ['Wrap comments with a <DSML note> marker.'],
    scaffold: [], ask: [],
  })
  const llm = stubLlm([[textDelta(legit), usageChunk(7), finish()]])
  const r = await runReadOnlyToolLoop({ llm, cfg: { provider: 'p', model: 'm' }, system: 'S', messages: [], root, count: 2 })
  eq(r.ok, true, '合法答案必须被接受：' + JSON.stringify({ error: r.error }))
  eq(r.error, null, '不该有 error')
  eq(r.text, legit, '答案必须原样返回')
})

await Promise.all(pending)
console.log(JSON.stringify({
  suite: 'po06-protocol-text-recovery', phase: 'P10',
  total: pass + failures.length, pass, fail: failures.length, failures,
}, null, 2))
if (failures.length > 0) process.exit(1)
