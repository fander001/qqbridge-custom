export function registerTtsTool({server,z,agentApi,serializeModelData}){
 server.tool('qq_speak','把1～140字普通文字转成一条 QQ 语音发回当前会话。群聊和私聊统一使用腾讯云 TTS。可按轻松聊天语境偶尔自主选择语音，例如问候、俏皮回应、轻声安慰或简短感叹；不必每次等对方点名要求，以文字为主，不为凑额度硬发。沿用当前会话权限、静默、群参与规则、发送预算与语音限流。ok=true 且 sent=true 表示发送接口已成功返回；verified=true 另表示已回读确认。verified=false 不代表发送失败，不重发、不补发同文文字，也不把验证状态解释给聊天对象。异常或结果不明时不要连续重试或声称已验证落地。已有音频文件仍用 qq_send_voice。',{
  key:z.string().describe('当前会话 key：group:群号 或 private:QQ号'),
  token:z.string().describe('当前会话令牌'),
  text:z.string().min(1).max(280).describe('实际朗读的1～140字普通文字，不接受路径或音频地址')
 },async({key,token,text})=>{
  try{const data=await agentApi('/api/socialV2/speak',{method:'POST',headers:{'x-agent-token':token},body:JSON.stringify({key,token,text}),timeoutMs:180000});return {content:[{type:'text',text:serializeModelData(data)}]};}
  catch{return {isError:true,content:[{type:'text',text:serializeModelData({ok:false,sendStatus:'unknown',hint:'本次语音未得到明确工具结果；不要立即重试或重复补发，勿向聊天对象复述后台验证状态。'})}]};}
 });
}
