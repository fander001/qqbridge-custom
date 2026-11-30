import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {test} from 'node:test';
import {createChatModelExtension} from '../custom/extensions/chat-model/index.js';
const success=value=>({result:{ok:true,value}});
const unwrap=(r,label)=>{if(r.result.ok)return r.result.value;throw new Error(label+': '+r.result.error.code+': '+r.result.error.message);};
const groups=[{id:'chatgpt-plan',name:'ChatGPT 套餐',models:[{id:'gpt-6-luna',name:'Luna',reasoning:{efforts:[{id:'none',name:'关闭'},{id:'medium',name:'中等'},{id:'high',name:'高'}]}},{id:'gpt-6.1-terra',name:'Terra',reasoning:{efforts:[{id:'low',name:'低'}]}}]},{id:'local',name:'Local',models:[{id:'plain',name:'Plain'}]}];
function fixture(t,state) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-chat-model-')),file=path.join(root,'state/extensions/chat-model.json');
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('qq-chat-model-'));fs.rmSync(root,{recursive:true,force:true});});
  if(state){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(state));}
  let epoch=0;const calls={select:[],list:0,catalog:0};
  const api={sessions:{list:async()=>{calls.list++;return success({items:[{sessionId:'qq-session'}]});},selectModel:async payload=>{calls.select.push(payload);return success({selected:{...payload}});}}};
  const context={root,cfg:{dsh:{provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'low'}},api,unwrap,fetchModelCatalog:async()=>{calls.catalog++;return success({groups,default:{provider:'chatgpt-plan',model:'gpt-6.1-terra'}});},withTimeout:p=>p,log(){},getEpoch:()=>epoch,invalidate:()=>{epoch++;}};
  return {root,file,calls,api,context,extension:createChatModelExtension(context)};
}
const fixed=(model='gpt-6-luna',effort='')=>({version:1,mode:'fixed',provider:'chatgpt-plan',model,reasoningEffort:effort});
test('following DSH never selects or overwrites its model; missing sessions remain detectable',async t=>{
 const f=fixture(t),cache=new Map();assert.equal(f.extension.snapshot().mode,'follow-session');
 assert.equal(await f.extension.ensureSessionModel('qq-session',cache),'applied');assert.equal(f.calls.select.length,0);assert.equal(f.calls.list,1);
 assert.equal(await f.extension.ensureSessionModel('qq-session',cache),'applied');assert.equal(f.calls.list,1);
 assert.equal(await f.extension.ensureSessionModel('missing',cache),'not-found');assert.equal(f.calls.select.length,0);
 assert.equal(await f.extension.ensureSessionModel('new-session',cache,true),'applied');assert.equal(f.calls.list,2);
});
test('model save persists independently, keeps unrelated settings, and applies to existing and new sessions',async t=>{
 const f=fixture(t),config=path.join(f.root,'config.json');fs.writeFileSync(config,'{"private":"unchanged"}');
 await f.extension.update(fixed('gpt-6-luna','medium'));assert.equal(fs.readFileSync(config,'utf8'),'{"private":"unchanged"}');
 const restarted=createChatModelExtension(f.context),cache=new Map();assert.equal(restarted.snapshot().reasoningEffort,'medium');
 assert.equal(await restarted.ensureSessionModel('qq-session',cache),'applied');assert.equal(f.calls.select[0].model,'gpt-6-luna');assert.equal(f.calls.select[0].reasoningEffort,'medium');
 assert.equal(await restarted.ensureSessionModel('qq-session',cache),'applied');assert.equal(f.calls.select.length,1);
 await restarted.update(fixed('gpt-6.1-terra','low'));await restarted.ensureSessionModel('qq-session',cache);assert.equal(f.calls.select.at(-1).model,'gpt-6.1-terra');
 if(process.platform!=='win32')assert.equal(fs.statSync(f.file).mode&0o777,0o600);
});
test('catalog validates actual provider/model and advertises medium/none without hardcoded DeepSeek restrictions',async t=>{
 const f=fixture(t),d=await f.extension.describe();assert.deepEqual(d.groups[0].models[0].reasoning.efforts.map(e=>e.id),['none','medium','high']);
 await f.extension.update(fixed('gpt-6-luna','none'));const before=fs.readFileSync(f.file,'utf8');
 await assert.rejects(f.extension.update(fixed('unknown')),/当前可用目录/);await assert.rejects(f.extension.update(fixed('gpt-6.1-terra','max')),/不支持/);
 await assert.rejects(f.extension.update({...fixed(),provider:'https://untrusted.invalid'}),/当前可用目录/);assert.equal(fs.readFileSync(f.file,'utf8'),before);
});
test('explicit none reaches a model that advertises it; other models use their default', async t => {
 const f = fixture(t, fixed('gpt-6-luna', 'none'));
 const cache = new Map();
 await f.extension.ensureSessionModel('qq-session', cache);
 assert.equal(f.calls.select[0].reasoningEffort, 'none');
 await f.extension.update(fixed('gpt-6.1-terra', 'none'));
 await f.extension.ensureSessionModel('qq-session', cache);
 assert.equal(f.calls.select[1].model, 'gpt-6.1-terra');
 assert.equal(Object.hasOwn(f.calls.select[1], 'reasoningEffort'), false);
});
test('failed fixed selection never silently falls back to DSH default or retires an existing session',async t=>{
 const f=fixture(t,fixed()),cache=new Map();f.api.sessions.selectModel=async payload=>{f.calls.select.push(payload);throw new Error('session.selectModel failed: session/model-unavailable: model not found');};
 await assert.rejects(f.extension.ensureSessionModel('qq-session',cache),/已阻止使用其他默认模型/);assert.equal(cache.size,0);assert.equal(f.calls.select.length,1);
 f.api.sessions.selectModel=async()=>{throw new Error('session/not-found: unknown session');};assert.equal(await f.extension.ensureSessionModel('qq-session',cache),'not-found');
});
test('unsupported effort retries only the same configured model with its default effort',async t=>{
 const f=fixture(t,fixed('gpt-6-luna','medium'));f.api.sessions.selectModel=async payload=>{f.calls.select.push(payload);if(payload.reasoningEffort)throw new Error('unsupported reasoning effort');return success({selected:{provider:payload.provider,model:payload.model}});};
 assert.equal(await f.extension.ensureSessionModel('qq-session',new Map()),'applied');assert.equal(f.calls.select.length,2);assert.ok(f.calls.select.every(p=>p.model==='gpt-6-luna'));assert.equal(Object.hasOwn(f.calls.select[1],'reasoningEffort'),false);
});
test('switching back to following preserves each DSH session selection and survives a restart',async t=>{
 const f=fixture(t,fixed());await f.extension.update({mode:'follow-session'});const e=createChatModelExtension(f.context);
 await e.ensureSessionModel('qq-session',new Map());assert.equal(f.calls.select.length,0);assert.equal(e.snapshot().mode,'follow-session');
});
test('concurrent save cannot cache the obsolete model as the current generation',async t=>{
 const f=fixture(t,fixed()),cache=new Map();let release,started;const entered=new Promise(r=>{started=r;});
 f.api.sessions.selectModel=payload=>{started();return new Promise(r=>{release=()=>r(success({selected:{...payload}}));});};
 const pending=f.extension.ensureSessionModel('qq-session',cache);await entered;await f.extension.update({mode:'follow-session'});release();assert.equal(await pending,'applied');assert.equal(cache.get('qq-session'),f.context.getEpoch());assert.equal(f.calls.list,1);
});
test('following can be saved during a DSH catalog outage without losing valid state',async t=>{
 const f=fixture(t,fixed());f.context.fetchModelCatalog=async()=>{throw new Error('offline');};const e=createChatModelExtension(f.context);
 const d=await e.describe();assert.ok(d.catalogError);assert.deepEqual(d.groups,[]);await e.update({mode:'follow-session'});assert.equal(JSON.parse(fs.readFileSync(f.file)).mode,'follow-session');
});
test('broken persisted state is reported instead of overwritten',t=>{
 const f=fixture(t);fs.mkdirSync(path.dirname(f.file),{recursive:true});fs.writeFileSync(f.file,'{"version":99}');assert.throws(()=>createChatModelExtension(f.context),/配置无效/);assert.equal(fs.readFileSync(f.file,'utf8'),'{"version":99}');
});
test('API save does not call the model and legacy effort endpoint cannot override follow mode',async t=>{
 const f=fixture(t);let reply;const sendJson=(body,status=200)=>{reply={body,status};};
 await f.extension.handleRequest({req:{method:'POST'},url:new URL('http://fixture/api/extensions/chat-model'),readBody:async()=>fixed('gpt-6-luna','medium'),sendJson});assert.equal(reply.status,200);assert.equal(f.calls.select.length,0);
 await f.extension.update({mode:'follow-session'});await f.extension.handleRequest({req:{method:'POST'},url:new URL('http://fixture/api/dsh/effort'),readBody:async()=>({reasoningEffort:'high'}),sendJson});assert.equal(reply.status,400);assert.equal(f.extension.snapshot().mode,'follow-session');
 assert.equal(await f.extension.handleRequest({req:{method:'GET'},url:new URL('http://fixture/api/unrelated'),sendJson}),false);
});
test('host delegates model application and places admin route after the existing agent-token guard',async()=>{
 const source=fs.readFileSync(new URL('../src/bridge.js',import.meta.url),'utf8');const start=source.indexOf('  async function ensureChatModel('),end=source.indexOf('\n  async function ensureSession(',start);let args;
 const ensure=vm.runInNewContext('('+source.slice(start,end).trim()+')',{chatModelExtension:{ensureSessionModel:async(...a)=>{args=a;return 'applied';}},modelAppliedSessions:new Map()});
 assert.equal(await ensure('qq-session',true),'applied');assert.equal(args[2],true);
 assert.ok(source.indexOf('if (await chatModelExtension.handleRequest(')>source.indexOf('const agentAllowed ='));
});
