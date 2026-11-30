# QQ Bridge 统一 TTS 扩展

`qq_speak(key, token, text)` 朗读1～140字普通文字，发送到当前绑定会话。

- 群聊和私聊统一调用腾讯云 `TextToVoice`，共用音色、语速、音量及累计字符上限。默认云晓芙402000、语速0、音量0。
- v1设置自动兼容到v2：以原私聊privateVoice作为统一voice，原QQ原生groupVoice不再使用；保存时落盘为v2。
- 合成WAV后，两种会话均使用现有QQ语音发送器，沿用同会话发送链、文件校验和Docker兼容传输，临时音频在成功或失败后清理。
- 控制台“运行总览 → 文字转QQ语音”只保留一个统一音色入口。音色设置下一条生效；工具描述或预设修改需要重启DSH。
- 仅reserved2；保留白名单、令牌、执行期绑定、静默、群参与策略、语音限流和共享发送预算。模型仅提交当前key、token和朗读text，不能指定路径、凭据或额外接收人。
- 与Cortico共享腾讯云资源包。本扩展用量合计QQ Bridge群聊和私聊，最多18000字；合成前预记账，失败或超时也保守计入，实际账户总用量以腾讯云控制台为准。
- `ok=true,sent=true,sendStatus="accepted"`表示QQ发送接口已成功返回；`verified=true,readbackStatus="confirmed"`另表示已回读到record段。回读最多3次、每次最多3秒；不会重新合成或重发。尚未确认时返回成功受理和unconfirmed，模型不应补发失败说明或同文文字。发送接口抛错或工具结果未知时不能声称已验证。
- 预录清唱继续使用qq_list_voices/qq_send_voice；TTS用于普通说话，不把预录素材当即时口播，也不把TTS当原唱。
- settings.json、usage.json和credentials.json留在state/extensions/tts/；凭据不返回给模型或控制台，不进入升级包。
- 源码、界面片段和检查脚本由custom/upgrade保留；升级前验证补丁及控制台锚点，不覆盖用户状态和凭据。
