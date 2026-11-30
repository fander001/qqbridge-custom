import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {test} from 'node:test';
import {createTtsExtension,DEFAULTS,signedHeaders} from '../custom/extensions/tts/index.js';
import {registerTtsTool} from '../custom/extensions/tts/mcp.js';
import {bridgeHarness} from './audit-bridge-harness.mjs';
const wav=Buffer.alloc(48);wav.write('RIFF');wav.write('WAVE',8);
const ok=body=>({ok:true,json:async()=>body});
function fixture(t,overrides={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-tts-')),dir=path.join(root,'state/extensions/tts');fs.mkdirSync(dir,{recursive:true});
 t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('qq-tts-'));fs.rmSync(root,{recursive:true,force:true});});
 fs.writeFileSync(path.join(dir,'credentials.json'),JSON.stringify({secretId:'fixture-id',secretKey:'fixture-secret'}));
 const calls={network:[],audio:[],commits:0,records:0};let allowed=true;
 const context={root,cfg:{snowluma:{httpUrl:'http://fixture.invalid',accessToken:'mock-token'},socialV2:{tools:{sendVoice:true}}},
  authorize(key,token){assert.equal(token,'fixture-token');return ()=>{if(!allowed)throw new Error('session changed');};},audit(){},
  voiceCfg:()=>({enabled:true}),voiceBudgetCheck(){},voiceBudgetCommit(){calls.commits++;},recordSent(){calls.records++;},verify:async()=>({confirmed:true}),
  async sendAudio(key,file,beforeSend){beforeSend?.();calls.audio.push({key,file,data:fs.readFileSync(file)});return {messageId:8,detail:'QQ voice'};},sleepImpl:async()=>{},
  async fetchImpl(url,init){calls.network.push({url:String(url),init,body:JSON.parse(init.body)});return String(url).includes('tencentcloudapi')?ok({Response:{Audio:wav.toString('base64')}}):ok({status:'ok',retcode:0,data:{message_id:9}});},...overrides};
 const e=createTtsExtension(context);e.save({enabled:true});
 return {root,dir,calls,context,e,setAllowed(v){allowed=v;}};
}
const request=(key='private:123',text='晚安')=>({key,token:'fixture-token',text});

test('private synth uses fixed Tencent endpoint, selected voice and QQ record sender; generated file is cleaned',async t=>{
 const f=fixture(t);const r=await f.e.speak(request());assert.equal(r.provider,'tencent-cloud');assert.equal(r.verified,true);assert.equal(f.calls.network.length,1);
 const c=f.calls.network[0];assert.equal(c.url,'https://tts.tencentcloudapi.com/');assert.equal(c.body.VoiceType,402000);assert.equal(c.body.Text,'晚安');assert.equal(c.body.Codec,'wav');
 assert.equal(f.calls.audio.length,1);assert.deepEqual(f.calls.audio[0].data,wav);assert.equal(fs.existsSync(f.calls.audio[0].file),false);assert.equal(f.e.describe().charactersUsed,2);assert.equal(f.calls.commits,1);
 assert.ok(!JSON.stringify(r).includes(f.root));assert.ok(!JSON.stringify(f.e.describe()).includes('fixture-secret'));
});
test('group and private use one Tencent API, shared voice and shared character quota',async t=>{
 const f=fixture(t);f.e.save({voice:402001,speed:1,volume:2});
 for(const key of ['group:456','private:123']){
  const r=await f.e.speak(request(key));assert.equal(r.messageId,8);assert.equal(r.provider,'tencent-cloud');
  assert.equal(r.sent,true);assert.equal(r.sendStatus,'accepted');assert.equal(r.readbackStatus,'confirmed');
 }
 assert.equal(f.calls.network.length,2);assert.ok(f.calls.network.every(x=>x.url==='https://tts.tencentcloudapi.com/'));
 assert.ok(f.calls.network.every(x=>x.body.VoiceType===402001&&x.body.Speed===1&&x.body.Volume===2));
 assert.deepEqual(f.calls.audio.map(x=>x.key),['group:456','private:123']);assert.equal(f.e.describe().charactersUsed,4);
 assert.ok(f.calls.audio.every(x=>!fs.existsSync(x.file)));
});
test('v1 migration preserves the private cloud voice and usage, dropping obsolete native voice',t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.dir,'settings.json'),JSON.stringify({version:1,enabled:true,groupVoice:'lucy-voice-f34',privateVoice:402001,speed:1,volume:2,characterLimit:1000}));
 fs.writeFileSync(path.join(f.dir,'usage.json'),JSON.stringify({characters:33}));
 const e=createTtsExtension(f.context);assert.equal(e.describe().voice,402001);assert.equal(e.describe().version,2);assert.equal(e.describe().charactersUsed,33);
 assert.equal(Object.hasOwn(e.describe(),'groupVoice'),false);e.save({});const saved=JSON.parse(fs.readFileSync(path.join(f.dir,'settings.json')));assert.equal(saved.voice,402001);assert.equal(saved.version,2);assert.equal(Object.hasOwn(saved,'privateVoice'),false);
});
test('settings survive restart without changing bridge config; invalid fields cannot redirect endpoints or paths',t=>{
 const f=fixture(t);const config=path.join(f.root,'config.json');fs.writeFileSync(config,'unchanged');f.e.save({voice:402001,speed:1,volume:2,characterLimit:1000});
 assert.equal(createTtsExtension(f.context).describe().voice,402001);assert.equal(fs.readFileSync(config,'utf8'),'unchanged');
 for(const x of [{voice:1},{voice:'unknown'},{enabled:'yes'},{speed:9},{volume:-20},{characterLimit:18001},{url:'http://evil'},{credentialFile:'file'}])assert.throws(()=>f.e.save(x));
 assert.equal(f.e.describe().voice,402001);
});
test('empty, oversized, invalid target, arbitrary path field and mismatched token fail before any external call',async t=>{
 const f=fixture(t);for(const body of [request('private:123',''),request('private:123','好'.repeat(141)),request('../file'),{...request(),file:'/etc/passwd'},{...request(),token:'different'}])await assert.rejects(f.e.speak(body,'fixture-token'));
 assert.equal(f.calls.network.length,0);
 const r=await f.e.speak(request('private:123','😀'.repeat(140)));assert.equal(r.ok,true);assert.equal(f.e.describe().charactersUsed,140);
});
test('disabled extension, disabled voice tool, failed audit and failed authorization all prevent synthesis',async t=>{
 const f=fixture(t);f.e.save({enabled:false});await assert.rejects(f.e.speak(request()));f.e.save({enabled:true});f.context.cfg.socialV2.tools.sendVoice=false;await assert.rejects(f.e.speak(request()));assert.equal(f.calls.network.length,0);
 const a=fixture(t,{audit(){throw new Error('sensitive text');}});await assert.rejects(a.e.speak(request()));assert.equal(a.calls.network.length,0);
 const b=fixture(t,{authorize(){throw new Error('wrong session');}});await assert.rejects(b.e.speak(request()));assert.equal(b.calls.network.length,0);
});
test('quota checks are serialized; failed or malformed cloud requests are conservatively charged but never sent',async t=>{
 const f=fixture(t);f.e.save({characterLimit:100});const results=await Promise.allSettled([f.e.speak(request('private:123','好'.repeat(60))),f.e.speak(request('private:123','好'.repeat(60)))]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.calls.network.length,1);assert.equal(f.e.describe().charactersUsed,60);
 for(const response of [()=>{throw new Error('network secret');},()=>ok({Response:{Audio:Buffer.from('not audio').toString('base64')}}),()=>ok({Response:{Error:{Code:'ResourceInsufficient',Message:'private secret'}}})]){
  const b=fixture(t,{fetchImpl:response});await assert.rejects(b.e.speak(request()));assert.equal(b.calls.audio.length,0);assert.equal(b.e.describe().charactersUsed,2);
 }
});
test('session retirement or disable during synthesis cancels sending and cleans generated audio',async t=>{
 for(const action of ['retire','disable']){
  let release,start;const started=new Promise(r=>{start=r;});const f=fixture(t,{fetchImpl:async()=>{start();return new Promise(r=>{release=()=>r(ok({Response:{Audio:wav.toString('base64')}}));});}});
  const pending=f.e.speak(request());await started;if(action==='retire')f.setAllowed(false);else f.e.save({enabled:false});release();await assert.rejects(pending);
  assert.equal(f.calls.audio.length,0);assert.deepEqual(fs.readdirSync(path.join(f.dir,'audio')),[]);
 }
});
test('private transport failure cleans audio; failed post-send readback still reports success without a second send',async t=>{
 const f=fixture(t,{sendAudio:async()=>{throw new Error('gateway');}});await assert.rejects(f.e.speak(request()));assert.deepEqual(fs.readdirSync(path.join(f.dir,'audio')),[]);assert.equal(f.calls.commits,0);
 const b=fixture(t,{verify:async()=>{throw new Error('readback');},recordSent(){throw new Error('disk');}});const r=await b.e.speak(request());assert.equal(r.ok,true);assert.equal(r.verified,false);assert.equal(b.calls.audio.length,1);
});
test('settings route refuses agent tokens; backend failures do not echo secrets or paths',async t=>{
 const f=fixture(t,{fetchImpl:async()=>{throw new Error('fixture-secret /etc/private');}});let reply;
 const call=async(pathname,method,body,headers={})=>{await f.e.handleRequest({req:{method,headers},url:new URL('http://fixture'+pathname),readBody:async()=>body,sendJson:(body,status=200)=>{reply={body,status};}});return reply;};
 assert.equal((await call('/api/extensions/tts','GET',null,{'x-agent-token':'x'})).status,403);
 const r=await call('/api/socialV2/speak','POST',request());assert.equal(r.status,502);assert.ok(!JSON.stringify(r).includes('fixture-secret'));assert.ok(!JSON.stringify(r).includes('/etc/'));
});
test('Tencent signing emits scoped TC3 headers and required action/version',()=>{
 const h=signedHeaders({secretId:'AKIDfixture',secretKey:'secret-fixture'},'{"Text":"hello"}',1600000000);
 assert.match(h.Authorization,/^TC3-HMAC-SHA256 Credential=AKIDfixture\/2020-09-13\/tts\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[a-f0-9]{64}$/);
 assert.equal(h['X-TC-Action'],'TextToVoice');assert.equal(h['X-TC-Version'],'2019-08-23');
});
test('MCP tool forwards only bound text arguments to guarded route',async()=>{
 const {z}=await import('zod');let tool,call;registerTtsTool({server:{tool(name,description,schema,handler){tool={name,description,schema,handler};}},z,agentApi:async(...args)=>{call=args;return {ok:true};},serializeModelData:JSON.stringify});
 assert.equal(tool.name,'qq_speak');assert.ok(Object.hasOwn(tool.schema,'key'));await tool.handler(request());assert.equal(call[0],'/api/socialV2/speak');assert.deepEqual(JSON.parse(call[1].body),request());
});
test('real bridge group route uses shared synthesis and record sender, preserving token, quota, pause and mode gates',async t=>{
 const network=[];const h=await bridgeHarness({config:{groupPolicy:{enabled:false},socialV2:{voice:{enabled:true,maxPerMinute:1,maxPerHour:2},tools:{sendVoice:true},groupObserver:{enabled:false}}},files:{'state/extensions/tts/settings.json':{...DEFAULTS,enabled:true},'state/extensions/tts/credentials.json':{secretId:'fixture-id',secretKey:'fixture-secret'}},globals:{
  inspectAudio:async()=>({ok:true,size:48,duration:2,codec:'pcm_s16le',warnings:[]}),
  fetch:async(url,init)=>{network.push({url:String(url),body:JSON.parse(init.body)});return String(url).includes('tencentcloudapi')?ok({Response:{Audio:wav.toString('base64')}}):ok({status:'ok',retcode:0,data:{message_id:9001,message:[{type:'record',data:{duration:2}}]}});}}});
 h.setMode('reserved2');await h.ensureSession('group:456');const token=h.getSocialV2State('group:456').agentToken;const server=h.startConsoleServer();if(!server.listening)await new Promise(r=>server.once('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await h.close();});const base='http://127.0.0.1:'+server.address().port;
 const api=async(route,body,agent=token)=>{const r=await fetch(base+route,{method:body?'POST':'GET',headers:{'x-console-token':'fixture-console-token',...(agent?{'x-agent-token':agent}:{}),'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,...await r.json()};};
 assert.equal((await api('/api/extensions/tts',null)).status,403);assert.equal((await api('/api/extensions/tts',null,'')).provider,'tencent-cloud');
 assert.equal((await api('/api/socialV2/speak',{key:'group:456',token:'bad',text:'晚安'},'bad')).status,403);
 assert.equal((await api('/api/socialV2/speak',{key:'group:789',token,text:'晚安'})).status,403);assert.equal(network.length,0);
 let r=await api('/api/socialV2/speak',{key:'group:456',token,text:'晚安'});assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.verified,true);assert.equal(r.sent,true);
 assert.equal(network.filter(x=>x.url.includes('tencentcloudapi')).length,1);const sends=network.filter(x=>x.url.endsWith('/send_group_msg'));assert.equal(sends.length,1);assert.equal(sends[0].body.message[0].type,'record');assert.match(sends[0].body.message[0].data.file,/^base64:\/\//);assert.equal(network.filter(x=>x.url.endsWith('/send_group_ai_record')).length,0);
 r=await api('/api/socialV2/speak',{key:'group:456',token,text:'晚安'});assert.equal(r.status,429);
 h.socialV2.paused=true;r=await api('/api/socialV2/speak',{key:'group:456',token,text:'晚安'});assert.equal(r.status,403);h.socialV2.paused=false;
 h.setMode('chat');r=await api('/api/socialV2/speak',{key:'group:456',token,text:'晚安'});assert.equal(r.status,403);
});
test('delayed or unavailable readback never synthesizes or sends twice',async t=>{
 for(const eventual of [true,false]){
  let reads=0;const f=fixture(t,{verify:async(id,options)=>{assert.equal(options.timeoutMs,3000);reads++;return {confirmed:eventual&&reads===3};}});
  const r=await f.e.speak(request('group:456'));assert.equal(r.ok,true);assert.equal(r.sent,true);assert.equal(r.verified,eventual);assert.equal(reads,3);
  assert.equal(f.calls.network.length,1);assert.equal(f.calls.audio.length,1);assert.equal(f.calls.commits,1);assert.equal(r.readbackStatus,eventual?'confirmed':'unconfirmed');
 }
 const f=fixture(t,{sendAudio:async()=>({messageId:null,detail:'accepted without id'}),verify:async()=>{throw new Error('should not read without id');}});const r=await f.e.speak(request());assert.equal(r.sent,true);assert.equal(r.verified,false);assert.equal(r.sendStatus,'accepted');
});
test('group and private cancellation or dispatch rejection share cleanup and charge no voice slot',async t=>{
 for(const key of ['group:456','private:123']){
  let sends=0;const f=fixture(t,{sendAudio:async()=>{sends++;throw new Error('gateway rejection');}});await assert.rejects(f.e.speak(request(key)));assert.equal(sends,1);assert.equal(f.calls.commits,0);assert.deepEqual(fs.readdirSync(path.join(f.dir,'audio')),[]);
 }
});
test('queued sender rechecks voice limits just before dispatch',async t=>{
 let checks=0;const f=fixture(t,{voiceBudgetCheck(){checks++;if(checks===3)throw new Error('voice limit changed');}});await assert.rejects(f.e.speak(request('group:456')));assert.equal(f.calls.audio.length,0);assert.equal(f.calls.commits,0);assert.deepEqual(fs.readdirSync(path.join(f.dir,'audio')),[]);
});
test('console reads and saves one shared voice field without old group/private selectors',async()=>{
 const vm=await import('node:vm');const fragment=fs.readFileSync(new URL('../custom/console/15-tts-client.fragment',import.meta.url),'utf8');
 const elements=new Map();for(const id of ['qqTtsMsg','qqTtsSave','qqTtsRefresh','qqTtsEnabled','qqTtsVoice','qqTtsSpeed','qqTtsVolume','qqTtsLimit','qqTtsStatus','qqTtsQuota'])elements.set(id,{value:'',disabled:false,listeners:{},addEventListener(k,f){this.listeners[k]=f;},replaceChildren(){},add(){}});
 const calls=[];const response={ok:true,enabled:true,voice:402000,voices:[{id:402000,name:'fixture'}],speed:0,volume:0,characterLimit:18000,credentialsSaved:true,charactersUsed:33,voiceEnabled:true,quotaNote:'fixture'};
 vm.runInNewContext(fragment,{document:{getElementById:id=>{assert.ok(elements.has(id),'unexpected control '+id);return elements.get(id);}},Option:function(name,value){this.name=name;this.value=value;},api:async(...args)=>{calls.push(args);return response;},setConsolePage(){},location:{hash:''}});
 await new Promise(r=>setTimeout(r,0));assert.equal(elements.get('qqTtsVoice').value,'402000');await elements.get('qqTtsSave').listeners.click();assert.equal(calls.at(-1)[2].voice,402000);assert.equal(Object.hasOwn(calls.at(-1)[2],'groupVoice'),false);
 const panel=fs.readFileSync(new URL('../custom/console/14-tts-panel.fragment',import.meta.url),'utf8');assert.match(panel,/id="qqTtsVoice"/);assert.doesNotMatch(panel,/id="qqTtsGroup"|id="qqTtsPrivate"/);
});
