import fs from 'node:fs';
import path from 'node:path';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {TENCENT_VOICES} from './voices.js';
const SETTINGS='/api/extensions/tts',SPEAK='/api/socialV2/speak';
export const DEFAULTS={version:2,enabled:false,voice:402000,speed:0,volume:0,characterLimit:18000};
const digest=s=>createHash('sha256').update(s).digest('hex');
const hmac=(k,s)=>createHmac('sha256',k).update(s).digest();
// Tencent TC3 TextToVoice signing, reused from Cortico's independent TTS extension.
export function signedHeaders(credentials,payload,timestamp){
 const date=new Date(timestamp*1000).toISOString().slice(0,10),scope=date+'/tts/tc3_request';
 const headers='content-type:application/json; charset=utf-8\nhost:tts.tencentcloudapi.com\nx-tc-action:texttovoice\n';
 const signed='content-type;host;x-tc-action';
 const canonical='POST\n/\n\n'+headers+'\n'+signed+'\n'+digest(payload);
 const key=hmac(hmac(hmac('TC3'+credentials.secretKey,date),'tts'),'tc3_request');
 const signature=createHmac('sha256',key).update('TC3-HMAC-SHA256\n'+timestamp+'\n'+scope+'\n'+digest(canonical)).digest('hex');
 return {'Content-Type':'application/json; charset=utf-8',Host:'tts.tencentcloudapi.com','X-TC-Action':'TextToVoice','X-TC-Version':'2019-08-23','X-TC-Timestamp':String(timestamp),Authorization:'TC3-HMAC-SHA256 Credential='+credentials.secretId+'/'+scope+', SignedHeaders='+signed+', Signature='+signature};
}
function problem(message,status=400){const e=new Error(message);e.statusCode=status;e.ttsSafe=true;return e;}
function validate(value){
 const v=value?.version===1 ? {...value,version:2,voice:value.privateVoice??DEFAULTS.voice} : {...value};
 if(v.version!==2||typeof v.enabled!=='boolean'||!TENCENT_VOICES.some(x=>x[0]===v.voice)||!Number.isFinite(v.speed)||v.speed< -2||v.speed>6||!Number.isFinite(v.volume)||v.volume< -10||v.volume>10||!Number.isInteger(v.characterLimit)||v.characterLimit<100||v.characterLimit>18000)throw problem('语音设置无效，原设置未覆盖。');
 return Object.fromEntries(Object.keys(DEFAULTS).map(k=>[k,v[k]]));
}
function atomic(file,value){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const tmp=file+'.'+randomUUID()+'.tmp';
 try{fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function createTtsExtension({root,cfg,authorize,audit,voiceCfg,voiceBudgetCheck,voiceBudgetCommit,sendAudio,recordSent,verify,fetchImpl=fetch,sleepImpl=ms=>new Promise(resolve=>setTimeout(resolve,ms)),log=()=>{}}){
 const dir=path.join(root,'state/extensions/tts'),settingsFile=path.join(dir,'settings.json'),usageFile=path.join(dir,'usage.json'),credentialFile=path.join(dir,'credentials.json');
 let settings=validate(fs.existsSync(settingsFile)?JSON.parse(fs.readFileSync(settingsFile,'utf8')):DEFAULTS),queue=Promise.resolve();
 function used(){if(!fs.existsSync(usageFile))return 0;const n=JSON.parse(fs.readFileSync(usageFile,'utf8')).characters;if(!Number.isSafeInteger(n)||n<0)throw problem('TTS 用量记录异常，已停止合成。',503);return n;}
 function agentState(){return {enabled:settings.enabled&&voiceCfg().enabled&&cfg.socialV2?.tools?.sendVoice!==false,provider:'tencent-cloud',maxTextLength:140};}
 function describe(){return {ok:true,...settings,charactersUsed:used(),credentialsSaved:fs.existsSync(credentialFile),voices:TENCENT_VOICES.map(([id,name])=>({id,name})),maxTextLength:140,voiceEnabled:voiceCfg().enabled&&cfg.socialV2?.tools?.sendVoice!==false,provider:'tencent-cloud',quotaNote:'群聊与私聊统一使用腾讯云 TTS，并与 Cortico 共享资源包；这里累计统计 QQ Bridge 群聊和私聊的合成字符，实际总用量以腾讯云控制台为准。'};}
 function save(body){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!Object.hasOwn(DEFAULTS,k)))throw problem('只允许保存音色、语速、音量和开关等语音设置。');
  const next=validate({...settings,...body,version:2});atomic(settingsFile,next);settings=next;return describe();
 }
 async function synthesize(text,options){
  if(!fs.existsSync(credentialFile))throw problem('TTS 尚未配置腾讯云凭据。',503);
  const credentials=JSON.parse(fs.readFileSync(credentialFile,'utf8'));
  if(typeof credentials.secretId!=='string'||typeof credentials.secretKey!=='string')throw problem('腾讯云凭据不可用。',503);
  const count=Array.from(text).length,characters=used();if(characters+count>options.characterLimit)throw problem('已达到 QQ Bridge 群聊与私聊 TTS 累计字符上限，请先核对资源包用量。',429);
  // Reserve before the request: a timeout may already have consumed cloud quota.
  atomic(usageFile,{characters:characters+count,updatedAt:new Date().toISOString()});
  const payload=JSON.stringify({Text:text,SessionId:randomUUID(),ModelType:1,VoiceType:options.voice,SampleRate:24000,Codec:'wav',Speed:options.speed,Volume:options.volume});
  let response;try{response=await fetchImpl('https://tts.tencentcloudapi.com/',{method:'POST',headers:signedHeaders(credentials,payload,Math.floor(Date.now()/1000)),body:payload,signal:AbortSignal.timeout(60000)});}catch{throw problem('腾讯云语音合成未确认完成，未发送 QQ 语音。',502);}
  if(!response.ok)throw problem('腾讯云语音合成请求失败，未发送 QQ 语音。',502);
  const result=(await response.json().catch(()=>({}))).Response;
  if(result?.Error)throw problem('腾讯云语音合成失败（'+String(result.Error.Code||'unknown').replace(/[^a-zA-Z0-9_.]/g,'').slice(0,80)+'），未发送 QQ 语音。',502);
  if(typeof result?.Audio!=='string'||result.Audio.length>28*1024*1024)throw problem('腾讯云未返回可用音频，未发送 QQ 语音。',502);
  const bytes=Buffer.from(result.Audio,'base64');if(bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE')throw problem('合成音频格式无效，未发送 QQ 语音。',502);
  fs.mkdirSync(path.join(dir,'audio'),{recursive:true,mode:0o700});const file=path.join(dir,'audio',randomUUID()+'.wav');fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});return file;
 }
 async function speak(body,headerToken){
  if(!body||Object.keys(body).some(k=>!['key','token','text'].includes(k)))throw problem('文字转语音仅接受 key、token、text 参数。');
  const key=typeof body.key==='string'?body.key:'',token=typeof body.token==='string'?body.token:headerToken;
  if(headerToken&&token!==headerToken)throw problem('会话令牌不一致。',403);
  if(!/^(group|private):[1-9]\d*$/.test(key))throw problem('会话目标无效。');
  const guard=authorize(key,token); // Before cloud calls, and again inside queued execution.
  const text=typeof body.text==='string'?body.text.trim():'';
  if(!text||Array.from(text).length>140||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))throw problem('每条语音请使用 1～140 字的普通文字。');
  audit(key,text);
  const task=queue.then(async()=>{
   const options={...settings};if(!options.enabled)throw problem('文字转语音扩展已关闭。',403);
   if(!voiceCfg().enabled||cfg.socialV2?.tools?.sendVoice===false)throw problem('QQ 语音工具已关闭。',403);
   guard();voiceBudgetCheck(key,voiceCfg());audit(key,text);
   const file=await synthesize(text,options);
   let sent;
   try{
    guard();if(!settings.enabled)throw problem('文字转语音扩展已关闭。',403);
    voiceBudgetCheck(key,voiceCfg());
    sent=await sendAudio(key,file,()=>{guard();if(!settings.enabled)throw problem('文字转语音扩展已关闭。',403);voiceBudgetCheck(key,voiceCfg());});
   }finally{fs.rmSync(file,{force:true});}
   voiceBudgetCommit(key);try{recordSent(key,sent,'文字转语音');}catch{log('[tts] sent, activity record failed');}
   // Gateway acceptance and independent readback are separate facts. Retry only readback,
   // never synthesis or sending; each read has a short timeout within the MCP call budget.
   let verified=false;
   if(sent.messageId){
    for(let attempt=0;attempt<3;attempt++){
     if(attempt)await sleepImpl(attempt*250);
     try{verified=(await verify(sent.messageId,{timeoutMs:3000}))?.confirmed===true;}catch{}
     if(verified)break;
    }
   }
   return {ok:true,key,messageId:sent.messageId,sent:true,sendStatus:'accepted',verified,
    readbackStatus:verified?'confirmed':'unconfirmed',provider:'tencent-cloud',detail:sent.detail,
    hint:verified?'语音条已回读确认；不要重复发送同一句或发送后台成功汇报。':'发送接口已成功返回，回读尚未确认；不要重新合成、重发同一句、补发同文文字或向聊天发送验证失败说明。只有对方明确反馈收不到时再按语境处理。'};
  });queue=task.catch(()=>{});return task;
 }
 async function handleRequest({req,url,readBody,sendJson}){
  if(url.pathname!==SETTINGS&&url.pathname!==SPEAK)return false;
  try{
   if(url.pathname===SETTINGS){
    if(req.headers['x-agent-token']!==undefined)throw problem('该接口仅控制台可用。',403);
    if(req.method==='GET')sendJson(describe());else if(req.method==='POST')sendJson(save(await readBody()));else sendJson({ok:false,error:'请求方式不支持。'},405);
   }else if(req.method==='POST')sendJson(await speak(await readBody(),req.headers['x-agent-token']));
   else sendJson({ok:false,error:'请求方式不支持。'},405);
  }catch(e){log('[tts] '+(e.ttsSafe?e.message:'request failed'));sendJson({ok:false,error:e.ttsSafe?e.message:'语音未确认完成，请检查会话或服务状态后再操作。'},e.statusCode||500);}
  return true;
 }
 return {handleRequest,describe,agentState,save,speak};
}
