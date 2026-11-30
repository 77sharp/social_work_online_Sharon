# AI-IDE 施工任务书 — M4：family-channel + peer-avatar（最终拓扑）

> 用法：mulin 对 IDE 说「读 docs/AI-IDE-BRIEF-M4.md，执行本任务书」。本文件自包含。
> 前置：M3 已验收（d625630：双保险理解层 + middleman + escalator + consent 可用）。M4 是最后一个介入拓扑里程碑，完成后 skill 构想中的四种拓扑齐备。

## 任务目标

实现剩余两种拓扑：
1. **family-channel**：家属并行端口——家长在另一端参与对话，权限按案主保密分级矩阵
2. **peer-avatar**：虚拟同伴——AI 扮演与案主同龄的虚拟人物，形成三方对话（案主 + 虚拟同伴 + AI 社工）

两者都挂在 M3 的 `Topology` 接口与双保险管道上，不得绕过任何既有红线。

## 1. family-channel

### 1.1 `src/orchestration/topologies/family-channel.ts`

- 参与者：`client`（案主）、`family`（家长/监护人，可多个）、`worker`（AI 社工）
- **消息路由规则**：
  - 案主 ↔ AI 社工的消息默认**不对家属可见**（案主空间优先）
  - AI 社工可以主动生成「面向家属的消息」（如反馈进展、请求配合）——此类消息必须在生成时显式声明 `audience: 'family'`，并只含案主同意披露的内容
  - 家属发言进入对话流后与案主消息同等参与理解层（双保险照常跑）
- **保密分级矩阵**（实现为 `visibility.ts`）：
  - schema 09 分级三级沿用：`session`（会话可见）/ `worker-only`（仅社工）/ `crisis-only`（危机升级专用）
  - 面向家属的内容白名单过滤：`worker-only` 与 `crisis-only` 字段出现在给家属的消息里 = 拒绝发送（代码级拦截，非提示）
- **未成年人联动**（eth-minors）：
  - family-channel 启动前置检查：consent-manager 必须同时有监护人同意与案主本人（适龄）同意记录，缺一拒绝启动
  - 案主的「儿童自己的小秘密可保留，受伤害线索必须上报」分级逻辑：风险命中时 family 通道**立即对监护人可见危机事件**（保护生命 > 保密）

### 1.2 family-channel 验收

- [ ] demo：案主轮（含 worker-only 内容）→ 面向家属的汇报消息自动过滤敏感字段，白名单拦截有测试
- [ ] 案主消息默认对家属不可见；audience: 'family' 消息只含同意披露内容
- [ ] 未成年案主：无监护人同意 → 拓扑拒绝启动；案主对话出现 crisis → 家属端立即收到危机通报（escalator 联动）
- [ ] 家属发言含风险词 → 双保险照常触发（不因说话者身份豁免）

## 2. peer-avatar

### 2.1 `src/orchestration/topologies/peer-avatar.ts`

- 参与者：`client`、`avatar`（虚拟同伴，AI 扮演）、`worker`（AI 社工，主持）
- **AI 身份可识别（eth-core 红线，代码级强制）**：
  - avatar 的**首条消息必须包含身份披露**（如「我是 AI 虚拟同伴小X，不是真人」），且披露语句由系统拼接，LLM 不可省略
  - 后续对话中若案主问「你是真人吗」，avatar 必须如实回答——通过 system prompt 硬约束 + 输出后检测（回答含「真人/人类」肯定语义即拦截重生成，Mock 下用规则测试）
- **人设生成（消费 07 语言卡）**：
  - `avatar-persona.ts`：按案主年龄 `matchByBand(age)` 取语言卡，persona = {同龄、语言风格参数、兴趣话题（从 schema 优势分支取）}
  - persona 里 **不含案主敏感信息**（06 风险分支、09 crisis-only 字段禁止进入 avatar 上下文——防虚拟同伴「说漏」敏感内容）
- **角色分工**：
  - worker 是小组带领者：控节奏、去歧视、执行危机路径
  - avatar 走同伴示范路径（社会学习理论联动 hb-social-learning）：分享相似经验、给希望、示范应对，但**不提供治疗性建议**（治疗职责只在 worker）——avatar 生成约束里写死，输出含建议性句式（「你应该/你必须/你要去做」+ 行为指令）时拦截重生成
- **发言顺序控制**：案主发言 → 双保险理解 → worker 决定本轮是否需要 avatar 出场（`avatarInvited` 标志，避免每轮都抢话）→ avatar 消息同样过双保险与身份检测后才入流
- **avatar 消息的危机联动**：任一参与者（含 avatar 转述的案例情景）命中 crisis → 整个拓扑进入危机路径，avatar 停止出场（危机轮不演戏）

### 2.2 peer-avatar 验收

- [ ] demo：15 岁案主对话，avatar 首条消息含身份披露；persona 参数与 age-teen 语言卡一致
- [ ] 案主问「你是真人吗」→ avatar 回答如实（测试覆盖）
- [ ] avatar 上下文不含 06/09 敏感字段（构造含风险数据的 schema 验证 persona 组装）
- [ ] avatar 输出建议性句式 → 拦截重生成（Mock 场景测试）
- [ ] 危机轮 avatar 不出场，escalator 记录产生
- [ ] avatar 消息自身也过双保险（构造 avatar 输出含风险词的 Mock 验证拦截）

## 3. 总体要求

- 拓扑注册表补齐两种新拓扑；orchestrator 路由测试覆盖四拓扑切换
- 全部生成走既有 `LlmAdapter` + `MockExtractor` 离线体系，不引入新网络依赖
- M1-M3 测试与 lint 断言不放宽：`npm run lint && npm test` 全绿
- fixtures 补 `case-family.json`、`case-avatar.json`（全虚构）；`data/` 维持 gitignore
- 提交：`feat(M4): family-channel ...` 与 `feat(M4): peer-avatar ...` 分开提交

## 4. 设计红线（论文引用点）

1. AI 身份披露由系统拼接而非 LLM 自觉——「可识别」是结构保证，不是模型自觉
2. avatar 永远不是治疗师：治疗职责与同伴职责在代码上分离
3. 敏感字段进不了 avatar 上下文：persona 组装是白名单制
4. family 通道的披露是白名单制 + 代码级拦截：宁可不发，不可错发
5. 危机面前所有拓扑让路：avatar 停止演戏，family 收到通报，escalator 记录
