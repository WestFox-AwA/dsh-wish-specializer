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
test('it stays a PTC preset',()=>{
 assert.match(text,/- id: tool-registry-ptc\r?\n\s+name: '@deepseek-ai\/dsh-tool-registry-ptc'/,'PTC 的注册器必须保留，否则测的就不是"工具面"')
 assert.doesNotMatch(text,/@deepseek-ai\/dsh-agent-tool-presentation/,'DSH 0.4 已移除 dsh-agent-tool-presentation')
})
test('the narrowed surface is exactly the declared set',()=>{
 const expected=['skill-filesystem','tool-skill','tool-plugin-manager']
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
test('subagent rows use DSH 0.4 config keys and drop removed workflow/ralph entries',()=>{
 assert.match(text,/modelSelection: true/)
 assert.match(text,/modelDiscovery: true/)
 assert.match(text,/interrupt: false/)
 assert.doesNotMatch(text,/workflowEngine|dsh-workflow-ptc|dsh-tool-workflow|dsh-tool-ralph|backgroundMode|modelSelectionSettings/)
})
test('core composition entries stay present',()=>{
 const ids=[...text.matchAll(/- id: (\S+)/g)].map(m=>m[1]).filter(id=>!id.startsWith('preset-'))
 for(const must of ['persona','tool-bash','tool-fs','tool-pwsh','tool-ask-user','tool-todo','present','tool-subagent-control','tool-subagent','tool-subagent-fork','tool-registry-ptc'])
  assert.ok(ids.includes(must),must+' 仍然在组合里')
})
