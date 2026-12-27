// P7 · 会话日志读取器的测试（守的是"**多帧 zstd 只解第一帧**"这个静默陷阱）
//
// 运行：node po06/test/read-session.test.mjs
//
// 为什么必须有：第一次读这份日志时，`zstdDecompressSync(整份文件)` **成功返回了 179 字符**
// ——不报错、不抛异常，但 234KB 的日志里 99.9% 的内容被静默丢掉了。
// 如果我没发现，"这一轮花了多少"就会用一个残缺的数字回答。仪器不能这样。
import zlib from 'node:zlib'
import { readFileSync } from 'node:fs'
import { decodeAllFrames, parseEvents, collectUsage, zstdAvailable, zstdCompressForTest, ZSTD_REQUIREMENT } from '../scripts/read-session.mjs'

let pass = 0
const failures = []
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy') }
function eq(a, b, what) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what || 'value'}: expected ${y}, got ${x}`) }
function t(name, fn) { try { fn(); pass += 1 } catch (e) { failures.push({ name, error: String(e.message || e) }) } }

// ── 静态守卫（**在跳过之前**跑）：不得退回**具名导入** ─────────────────
// 具名导入 `import { zstdDecompressSync } from 'node:zlib'` 在旧 Node 上会让**整个模块链接失败**
// （CI Node 20 实测：`SyntaxError: does not provide an export named …`），
// 连"探测后优雅跳过"的机会都没有。这条守的就是那个形态本身。
{
  const src = readFileSync(new URL('../scripts/read-session.mjs', import.meta.url), 'utf8')
  const named = /import\s*\{[^}]*\bzstd(?:De|Com)pressSync\b[^}]*\}\s*from\s*['"]node:zlib['"]/
  // ⚠ 通过时**保持安静**：变异检验把本文件的 stdout 当作"一份 JSON 汇总"来解析，
  //   多一行成功日志就会让它报 baseline parseError（本轮实测）。只有失败才出声。
  if (named.test(src)) {
    console.log('  FAIL 不得具名导入 zstd（旧 Node 上整个模块会链接失败）：node:zlib')
    process.exit(1)
  }
}

// ⚠ 旧 Node 没有 zstd：显式跳过并写明原因，而不是让套件以导入错误变红（CI Node 20 实测）。
//   这是"这一版 Node 不适用"，不是"行为坏了"；两者必须能被区分。
if (!zstdAvailable()) {
  console.log('  SKIP ' + ZSTD_REQUIREMENT + '；当前 ' + process.version)
  console.log(JSON.stringify({ suite: 'po06-read-session', phase: 'P7', total: 0, pass: 0, fail: 0, skipped: 6,
    note: ZSTD_REQUIREMENT + '；本套件在该 Node 上显式跳过。' }, null, 2))
  process.exit(0)
}

const frame = (s) => zstdCompressForTest(Buffer.from(s, 'utf8'))

t('**多帧拼接**必须全部解出来（只解第一帧是静默残缺）', () => {
  const one = frame('{"type":"a"}\n')
  const two = Buffer.concat([one, frame('{"type":"b"}\n'), frame('{"type":"c"}\n')])
  const r = decodeAllFrames(two)
  eq(r.frames, 3, '三个帧都要解出来')
  eq(r.bad, 0, '无坏帧')
  const evs = parseEvents(r.text)
  eq(evs.map((e) => e.type), ['a', 'b', 'c'], '三行事件都在')
  // 对照：旧版 Node 22 的 zstdDecompressSync 只解第一帧（1 行），DSH 0.4 要求的 Node 24.22+ 已支持多帧（3 行）；
  // 无论宿主 Node 版本如何，decodeAllFrames 都必须稳定解出全部 3 帧。
  const partial = parseEvents(zlib.zstdDecompressSync(two).toString('utf8'))
  ok(partial.length === 1 || partial.length === 3, '对照：zstdDecompressSync 应返回 1 行（旧 Node）或 3 行（Node 24.22+），实得 ' + partial.length)
})

t('单帧也要正常工作', () => {
  const r = decodeAllFrames(frame('{"type":"only"}\n'))
  eq(r.frames, 1, '一个帧')
  eq(parseEvents(r.text).length, 1, '一行')
})

t('坏帧被计数而不是让整次读取失败', () => {
  const good = frame('{"type":"ok"}\n')
  const junk = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from('not-a-frame')])
  const r = decodeAllFrames(Buffer.concat([good, junk]))
  ok(r.bad >= 1, '坏帧要计数：' + r.bad)
  ok(r.text.includes('ok'), '好帧的内容仍要保留')
})

t('parseEvents 跳过坏行而不是整体失败', () => {
  eq(parseEvents('{"type":"a"}\nnot json\n{"type":"b"}\n').map((e) => e.type), ['a', 'b'], '坏行被跳过')
  eq(parseEvents('').length, 0, '空文本')
})

t('collectUsage 能挖出**嵌套**的用量字段（不同层结构不一样）', () => {
  const evs = [
    { type: 'x', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
    { type: 'y', data: { message: { usage: { inputTokens: 1, cacheReadTokens: 99, totalTokens: 100 } } } },
    { type: 'z', note: 'no usage here' },
  ]
  const found = collectUsage(evs)
  const byKey = {}
  for (const f of found) byKey[f.key] = (byKey[f.key] || 0) + f.value
  eq(byKey.inputTokens, 11, '两层的 inputTokens 都要算上')
  eq(byKey.outputTokens, 5, 'outputTokens')
  eq(byKey.cacheReadTokens, 99, '嵌套的 cacheReadTokens 也要算上')
  eq(byKey.totalTokens, 115, 'totalTokens')
  // 关键：不能只认顶层 —— 真实日志里用量就藏在 assistant/message.data.message 里
  ok(found.some((f) => f.path.includes('data.message')), '必须能进到嵌套路径：' + JSON.stringify(found.map((f) => f.path)))
})

t('collectUsage 遇到非数字/同名字段不误计', () => {
  const evs = [{ a: { tokens: 'many' }, b: { tokens: 7 } }]
  const byKey = {}
  for (const f of collectUsage(evs)) byKey[f.key] = (byKey[f.key] || 0) + f.value
  eq(byKey.tokens, 7, '只认 number')
})

const total = pass + failures.length
console.log(JSON.stringify({ suite: 'po06-read-session', phase: 'P7', total, pass, fail: failures.length, failures }, null, 2))
process.exit(failures.length === 0 ? 0 : 1)
