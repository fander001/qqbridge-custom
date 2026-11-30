import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const ROUTE='/api/extensions/chat-model';
const MODES=new Set(['follow-session','fixed']);
const sessionMissing=error=>/session\/not[-_]?found|session[^\n:]* (?:was )?not found|会话[^\n]*不存在/i.test(String(error?.message??error));
const field=value=>typeof value==='string'&&value.length<=256&&!/[\x00-\x1f]/.test(value);
function validState(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||!MODES.has(value.mode)||!field(value.provider)||!value.provider||!field(value.model)||!value.model||!field(value.reasoningEffort))throw new Error('QQ 模型扩展配置无效，原文件未覆盖。');
  return value;
}
export function createChatModelExtension({root,cfg,api,unwrap,fetchModelCatalog,withTimeout,log,getEpoch,invalidate}) {
  const file=path.join(root,'state','extensions','chat-model.json');
  let selection=fs.existsSync(file)?validState(JSON.parse(fs.readFileSync(file,'utf8'))):{version:1,mode:'follow-session',provider:String(cfg.dsh?.provider||'deepseek-official'),model:String(cfg.dsh?.model||'deepseek-flash'),reasoningEffort:String(cfg.dsh?.reasoningEffort||'')};
  let catalogInFlight=null;
  const snapshot=()=>({...selection});
  function save(next) {
    validState(next);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const tmp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    selection={...next};invalidate();
  }
  async function catalog() {
    catalogInFlight??=withTimeout(fetchModelCatalog(),8000,'QQ chat model catalog').then(r=>{
      const c=unwrap(r,'session.modelCatalog');
      if(!Array.isArray(c?.groups))throw new Error('DSH 模型目录格式无效');
      return {...c,groups:c.groups.filter(g=>field(g?.id)&&g.id&&Array.isArray(g.models)).map(g=>({id:g.id,name:typeof g.name==='string'?g.name:g.id,models:g.models.filter(m=>field(m?.id)&&m.id).map(m=>({id:m.id,name:typeof m.name==='string'?m.name:m.id,reasoning:{efforts:(m.reasoning?.efforts??[]).filter(e=>field(e?.id)&&e.id).map(e=>({id:e.id,name:typeof e.name==='string'?e.name:e.id})),defaultEffort:m.reasoning?.defaultEffort??null}}))}))};
    }).finally(()=>{catalogInFlight=null;});return catalogInFlight;
  }
  async function describe() {
    const current=snapshot();
    try{const c=await catalog();return {ok:true,...current,groups:c.groups,dshDefault:c.default??null,catalogError:null,globalSideEffect:current.mode==='fixed'};}
    catch{return {ok:true,...current,groups:[],dshDefault:null,catalogError:'读取 DSH 模型目录失败；可继续使用跟随模式，或稍后刷新。',globalSideEffect:current.mode==='fixed'};}
  }
  async function update(body) {
    if(!body||typeof body!=='object'||!MODES.has(body.mode))throw new Error('请选择跟随 DSH 会话或固定 QQ 聊天模型。');
    if(body.mode==='follow-session'){save({...snapshot(),mode:'follow-session'});return snapshot();}
    if(!field(body.provider)||!field(body.model)||!body.provider||!body.model||!field(body.reasoningEffort??''))throw new Error('模型或思考强度格式无效。');
    const c=await catalog(),entry=c.groups.find(g=>g.id===body.provider)?.models.find(m=>m.id===body.model);
    if(!entry)throw new Error('所选模型不在 DSH 当前可用目录中，请刷新后重选。');
    const requestedEffort=body.reasoningEffort??'';
    const disabledEffort=entry.reasoning.efforts.find(e=>e.id.toLowerCase()==='none');
    const effort=requestedEffort.trim().toLowerCase()==='none' ? disabledEffort?.id??'' : requestedEffort;
    if(effort&&!entry.reasoning.efforts.some(e=>e.id===effort))throw new Error('所选模型不支持此思考强度，请选择模型默认或实际可用档位。');
    save({version:1,mode:'fixed',provider:body.provider,model:body.model,reasoningEffort:effort});return snapshot();
  }
  async function handleRequest({req,url,readBody,sendJson}) {
    const own=url.pathname===ROUTE, legacy=url.pathname==='/api/dsh/model'||url.pathname==='/api/dsh/effort';
    if(!own&&!legacy)return false;
    // This hook runs after the bridge's existing administrator, origin and read-only checks.
    if(req.method==='GET'&&(own||url.pathname==='/api/dsh/model')) {
      const d=await describe(),entry=d.groups.find(g=>g.id===d.provider)?.models.find(m=>m.id===d.model),efforts=entry?.reasoning.efforts??[];
      sendJson({...d,options:efforts.map(e=>e.id),labels:Object.fromEntries(efforts.map(e=>[e.id,{name:e.name}])),default:'',providerDefault:entry?.reasoning.defaultEffort??null,catalogSource:d.catalogError?'unavailable':'dsh'});return true;
    }
    if(req.method==='POST'&&(own||url.pathname==='/api/dsh/effort')) {
      try {
        const body=await readBody();
        if(!own&&selection.mode!=='fixed')throw new Error('当前跟随 DSH 会话，请在 DSH 的对应 QQ 会话中调整思考强度，或先切换固定模型。');
        const next=await update(own?body:{...snapshot(),reasoningEffort:body.reasoningEffort});
        log(`QQ 模型扩展：${next.mode==='follow-session'?'跟随 DSH 会话':next.provider+'/'+next.model+'（'+(next.reasoningEffort||'模型默认')+'）'}`);
        sendJson({ok:true,...next,message:'已保存，下一条 QQ 消息或唤醒生效。'});
      }catch(error){sendJson({ok:false,error:error?.message??'保存失败'},400,{safeError:true});}
      return true;
    }
    sendJson({ok:false,error:'不支持的请求方法'},405);return true;
  }
  async function ensureSessionModel(sessionId,applied,knownExists=false) {
    // A concurrent settings save must not mark an obsolete choice as the new generation.
    for(let revision=0;revision<4;revision++) {
      const epoch=getEpoch();if(applied.get(sessionId)===epoch)return 'applied';
      const current=snapshot();
      if(current.mode==='follow-session') {
        if(!knownExists) {
          const list=unwrap(await withTimeout(api.sessions.list({}),8000,'session.list'),'session.list');
          if(!Array.isArray(list?.items))throw new Error('读取 DSH 会话状态失败，未改动会话模型。');
          if(!list.items.some(item=>item.sessionId===sessionId))return 'not-found';
        }
        if(getEpoch()!==epoch)continue;
        applied.set(sessionId,epoch);return 'applied';
      }
      let effort = current.reasoningEffort;
      if (effort.trim().toLowerCase() === 'none') {
        try {
          const models = await catalog();
          const entry = models.groups.find(group => group.id === current.provider)?.models.find(model => model.id === current.model);
          if (entry) effort = entry.reasoning.efforts.find(item => item.id.toLowerCase() === 'none')?.id ?? '';
        } catch {
          // A catalog outage does not erase a previously saved adapter setting.
        }
        if (getEpoch() !== epoch) continue;
      }

      let lastError;
      const plans = effort ? [effort, ''] : [''];
      selectModel:
      for (const plan of plans) {
        const payload = { sessionId, provider: current.provider, model: current.model, ...(plan ? { reasoningEffort: plan } : {}) };
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          try {
            const result = unwrap(await api.sessions.selectModel(payload), 'session.selectModel');
            if (getEpoch() !== epoch) break selectModel;
            if (result?.selected?.provider !== current.provider || result?.selected?.model !== current.model) {
              throw new Error('DSH 未应用所选 QQ 模型。');
            }
            applied.set(sessionId, epoch);
            log('QQ 模型已应用：' + current.provider + '/' + current.model + '（' + (result.selected.reasoningEffort || '模型默认') + '）');
            return 'applied';
          } catch (error) {
            if (getEpoch() !== epoch) break selectModel;
            if (sessionMissing(error)) return 'not-found';
            lastError = error;
            const message = String(error?.message ?? error);
            if (plan && /(?:unsupported|does not support).*reasoning.?effort|reasoning.?effort.*(?:unsupported|not supported)|思考强度|推理强度/i.test(message)) break;
            if (attempt === 1 && /session\/model-unavailable/i.test(message) && !/not found/i.test(message)) {
              await delay(1000);
              if (getEpoch() !== epoch) break selectModel;
              continue;
            }
            break selectModel;
          }
        }
      }
      if (getEpoch() !== epoch) continue;
      throw new Error('QQ 固定模型 ' + current.provider + '/' + current.model + ' 无法应用，已阻止使用其他默认模型：' + (lastError?.message ?? '未知错误'));
    }
    throw new Error('模型设置正在变化，请稍后再试。');
  }
  return {snapshot,describe,update,handleRequest,ensureSessionModel};
}
