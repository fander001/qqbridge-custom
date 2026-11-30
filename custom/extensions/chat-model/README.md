# QQ 聊天模型扩展 1.0.0

控制台「运行总览 → QQ 聊天模型」提供跟随 DSH 会话、固定 QQ 聊天模型两种方式。新安装默认跟随，旧的 config.json 模型字段不删除。固定模型可从 DSH 实际模型目录选择，并按模型实际能力选择思考强度；空值表示模型默认。

状态独立存储于 `state/extensions/chat-model.json`，原子替换，权限 0600。`config.json`、人格、会话记录、凭据均不由本扩展改写。只有控制台管理员能使用 `/api/extensions/chat-model`；沿用桥接已有鉴权、同源和 agent 拒绝规则。

跟随模式保留每个已有 QQ 会话的 DSH 选择，新会话由 DSH 默认决定。请在 DSH 中打开对应的 QQ 会话来改模型。固定模式在下一次 QQ 消息或唤醒时使用配置；失败会停止本次投递，不会静默改用其他默认模型。DSH 当前的 session/selectModel 会同时保存全局默认，此影响在界面提示。

业务代码集中在 `custom/extensions/chat-model/index.js`，界面为 `custom/console/11*`、`12*`、`13*` 独立片段，清单为 `extension.json`。上游 `public/console.html` 保持原文。桥接仅保留导入、构造、管理员路由和会话模型委派几个明确接入点。

现有 `scripts/build-custom-upgrade.mjs` 会把扩展与接入补丁打包；应用工具明确排除 `state/`。升级应使用重新生成的 `custom/upgrade/`，先在新上游副本执行 check，再 apply，再运行回归，最后部署并沿用原 state/。未来上游接口改变时会在补丁预检或回归中提示冲突，需要适配，不能保证任意版本自动兼容。

离线回归：`node scripts/test-chat-model-extension.mjs`。测试只使用临时状态和模拟 DSH，不连接 QQ，不登录，不调用真实模型。
