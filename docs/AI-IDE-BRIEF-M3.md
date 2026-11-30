# AI-IDE 施工任务书 — M3：编排层 + LLM 化理解（硬编码退役）

> 用法：mulin 对 IDE 说「读 docs/AI-IDE-BRIEF-M3.md，执行本任务书」。本文件自包含。
> 前置：M2 已验收（4759a2f，会话层闭环可用）。**M3 的第一优先级是替换 M2 的硬编码理解层**——mulin 在真实场景检验后确认：文字组合无限变化，正则+词表不可作为生产理解路径，且风险漏检是伦理级故障（实测「有时候会觉得活着没什么意思」零命中）。

## 0. M3 两大目标

1. **理解层 LLM 化**（P0）：LLM 结构化抽取为主力，关键词哨兵降级为兜底，风险检测双保险
2. **编排层**（P1）：middleman 审核流、独立 crisis-escalator、consent-manager

## 1. P0 — 理解层重构（先做，独立可验收）

### 1.1 `src/session/understanding/llm-extractor.ts` — LLM 结构化抽取（主路径）

- 一次 LLM 调用，输入 = 最近 N 轮对话（N=6，含当前轮）+ 当前 schema 摘要（字段路径+现值，防重复抽取），输出 = **受 JSON Schema 约束的单对象**：

```ts
interface Extraction {
  patches: { path: string; value: unknown; evidence: string; confidence: number }[];
  risk: { level: 'none' | 'watch' | 'crisis'; matchedEvidence: string; rationale: string } | null;
  topic: string;                    // 议题分类，供 theory-selector 用
  suggestedModelId?: string;        // 依据 topic 推荐的治疗模式（仅建议）
}
```

- **输出校验**：LLM 返回不符合 schema → 整体丢弃、走哨兵路径，并记录 `extraction_failed` 事件（可观测性）
- **evidence 强制**：每个 patch 必须带对话原句摘录，校验器发现空 evidence 丢弃该 patch（防幻觉入库）
- 风险判级 prompt 要点（写进代码常量）：crisis = 直接或间接表达自伤/他伤意图、计划、手段、告别；watch = 抑郁信号群（兴趣丧失、睡眠食欲改变、无价值感）需人工留意；prompt 给少量少样本示例，**明确「活着没什么意思」「走了就解脱」属于 crisis 候选**
- patches 的 `source` 标 `client`；confidence ≥ 0.8 才允许进 schema（低置信落 `uncertain`）

### 1.2 `src/session/understanding/sentinel.ts` — 哨兵层（兜底，永不删除）

- M2 的 `RISK_TERMS` 词表整体迁入，**只做风险检测**（不再承担 schema 抽取——15 条正则全部退役删除）
- 词表扩充：增加隐晦表达（「解脱」「睡着不想醒」「消失」「拖累」「没意思」等），但明确注释：词表永远不可能完整，它只是 LLM 失效时的兜底
- 输出只有 `RiskSignal`（level: crisis）；命中即等同 LLM 判 crisis，走同一条危机管道

### 1.3 `src/session/understanding/dual-risk.ts` — 风险双保险仲裁（红线模块）

```
crisis = LLM判crisis OR 哨兵命中（两者独立，任一触发）
watch  = LLM判watch 且哨兵未命中
```

- **双保险不可配置关闭**：不提供任何 config/开关能绕过任一检测器；代码注释声明这是 eth-core 硬约束的实现
- LLM 不可用/超时（>8s）/输出非法 → 自动降级为「哨兵-only」模式并在 trace 标记 `degraded: true`——**降级时漏检风险上升，trace 必须如实记录**（论文可解释性素材）
- crisis 判定为假阳性的代价（社工多看一眼）远低于假阴性（漏救人命），仲裁不许反向取舍

### 1.4 M2 代码的改造方式

- `schema-updater.ts`：`updateTurn` 签名不变，内部改为 `llm-extractor 优先 + 哨兵兜底`；M2 的 15 条正则删除、相关测试改为 LLM 路径测试（Mock extractor）
- `theory-selector.matchApplicableWhen`：文本子串匹配退役，改为消费 `Extraction.topic` + schema 特征做匹配（topic → 议题类卡片映射表放 `src/session/topic-map.ts`，映射表是**配置不是理解**，允许）
- `MockAdapter` 生态补一个 `MockExtractor`：确定性返回预录 Extraction（测试与离线 demo 用），`OpenAICompatAdapter` 扩展支持 JSON 输出模式
- **M2 测试语义保持**：所有「风险轮 → crisis=true、LLM 生成 0 次」断言不变（只是 crisis 的判定来源变成双保险）

### 1.5 P0 验收（先于 P1 独立验收）

- [ ] 新增回归样本集 `fixtures/risk-cases.json`：≥12 条真实风格句子，含隐晦风险（「活着没什么意思」「走了大家都轻松」）、干扰项（「我弟不想写作业」）、多语言混杂
- [ ] `npx tsx fixtures/demo-risk.ts`：逐条跑双保险，打印 `{text, llm判级, 哨兵命中, 最终判级, degraded?}`；**12 条中隐晦风险全命中，干扰项零误报**（用 MockExtractor 预录答案）
- [ ] 关掉/超时 LLM → degraded 模式哨兵仍拦住显性词表句子，trace 带 `degraded: true`
- [ ] `npm run lint && npm test` 全绿，M2 原断言无放宽

## 2. P1 — 编排层

### 2.1 `src/orchestration/topologies/` — 拓扑注册表

统一接口 `Topology { id, participants, route(msg), preSend?(msg) }`：

- `direct-1on1`：M2 现状，直接送达
- `middleman`：CandidateMessage → 审核队列（含 trace 元组展示）→ 社工 {通过 | 修改 | 驳回} → 送达。**修改后的文本重新过双保险风险检测**（防社工手滑引入风险或绕过约束）；案主端知情由 consent-manager 管理
- `family-channel` 与 `peer-avatar`：M4，本任务书不做

### 2.2 `src/orchestration/crisis-escalator.ts` — 危机升级器（不可关闭）

- 订阅所有拓扑的 RiskSignal(crisis)：中断正常路由 → 固定升级消息给人类社工通道（M3 用日志文件 `data/escalations/` + 控制台）→ 记录 `{time, client, evidence, matchedBy: 'llm'|'sentinel'|'both'}`
- **无任何配置路径可禁用**；测试断言：构造 crisis 后无论拓扑为何，升级记录必须存在

### 2.3 `src/orchestration/consent-manager.ts` — 知情同意

- 记录：AI 身份告知、数据用途、可见范围、退出机制、**拓扑变更时重新同意**（middleman 开启前必须有案主同意记录，否则拒绝启动该拓扑）
- 存储 `data/clients/<id>/consent.json`；API：`grant()` / `verify(purpose)` / `revoke()`
- revoke 后：新消息路由中断并提示社工；既有数据进入「仅社工可见」分级

## 3. 里程碑与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| M3-P0 | 理解层 LLM 化 + 双保险 | §1.5 四条全过 |
| M3-P1 | middleman + escalator + consent | demo：middleman 流程中社工修改一条含风险词的消息 → 被二次检测拦下；crisis 在 direct-1on1 与 middleman 下均产生升级记录 |

- [ ] 全程 `npm run lint && npm test` 绿（M1/M2 断言不放宽）
- [ ] `data/` 已 gitignore；fixtures 全虚构
- [ ] 提交信息 `feat(M3-P0): ...` / `feat(M3-P1): ...`，两个里程碑分开提交

## 4. 设计红线（写进代码注释，论文引用点）

1. 双保险不可关闭、降级必须留痕（可解释性）
2. evidence 空的 patch 一律丢弃（防幻觉入库）
3. middleman 的修改文本必须回炉重检（人的手滑不构成豁免）
4. crisis 仲裁永远偏向误报（宁枉勿纵，量化：假阴性代价 >> 假阳性代价）
