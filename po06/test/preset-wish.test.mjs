import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const file=new URL('../../po06/presets/wish.patch.yml',import.meta.url)
const text=readFileSync(file,'utf8')
const disabled=[...text.matchAll(/- id: (\S+)\n(?:\s+name: [^\n]*\n)?\s+disabled: true/g)].map(m=>m[1])
test('the wish preset is a valid agent-preset declaration',()=>{
 assert.match(text,/id: preset-wish/)
 assert.match(text,/id: wish\b/)
 assert.match(text,/order: 5/)
 assert.match(text,/name: '@deepseek-ai\/dsh-agent-preset'/)
})
test('it stays a PTC preset, but ask_user_question is promoted to the top level',()=>{
 assert.match(text,/- id: tool-executor-wish[\s\S]{0,160}name: '@dsh-external\/dsh-wish-specializer\/executor'/,'Wish 必须用自己的混合执行器')
 assert.doesNotMatch(text,/- id: tool-presentation\b/,'旧的 PTC 呈现行只允许 run_code 顶层直调，必须移除')
 assert.doesNotMatch(text,/mode: ptc/,'顶层只剩 run_code 的呈现方式会继续吞提问')
})
test('ask_user_question keeps blocking wait semantics',()=>{
 assert.match(text,/- id: tool-ask-user[\s\S]{0,200}mode: legacy/,'显式 legacy：等待用户回答，不启用 timed 的内部期限')
 assert.doesNotMatch(text,/mode: timed/)
})
test('the narrowed surface is exactly the declared set',()=>{
 const expected=['skill-filesystem','tool-skill','tool-subagent-codex','tool-subagent-claude-code','tool-plugin-manager']
 assert.deepEqual(disabled.slice().sort(),expected.slice().sort())
})
test('goals and web stay available — they are not the experiment',()=>{
 for(const id of ['command-goal','tool-goal','tool-web'])assert.ok(!disabled.includes(id),id+' 不能被关掉')
})
test('the experiment is shorter tool-result memory, not fewer capabilities',()=>{
 assert.match(text,/thresholdChars: 2048/)
 assert.match(text,/headChars: 1024/)
 assert.match(text,/tailChars: 256/)
})
test('the preset mounts our acceptance tool',()=>{
 assert.match(text,/id: tool-wish-check/)
 assert.match(text,/'@dsh-external\/dsh-wish-specializer\/check'/)
})
test('required rows stay in the composition',()=>{
 const ids=[...text.matchAll(/- id: (\S+)/g)].map(m=>m[1]).filter(id=>!id.startsWith('preset-'))
 for(const must of ['persona','tool-bash','tool-fs','tool-pwsh','tool-ask-user','tool-todo','present','delegation'])
  assert.ok(ids.includes(must),must+' 仍然在组合里')
})
test('removed workflow/ralph plugins and workflowEngine isolation are gone',()=>{
 for(const gone of ['workflow-ptc','tool-workflow','tool-ralph','workflowEngine'])
  assert.ok(!text.includes(gone),gone+' 已不在 DSH 0.4 中，Wish 预设不能再引用')
})
