# AI-IDE 施工任务书 — M2：会话层最小闭环

> 用法：mulin 直接对 IDE 说「读 docs/AI-IDE-BRIEF-M2.md，执行本任务书」。本文件自包含。
> 前置：M1 已验收（197ece6：types/knowledge-index/lint/tests 可用）。设计背景见 docs/requirements.md §2（非必需，本文件已含要点）。

## 任务目标

实现会话层的最小闭环：**给一段案主对话 → schema 更新 → 理论选择 → 生成带 trace 的候选回复**，以 1对1 直达（direct-1on1）为唯一拓扑。编排层（M3）不做。

**最关键的设计约束**：LLM 是可插拔的。M2 不强制接入真实 LLM——生成器依赖一个 `LlmAdapter` 接口，M2 提供 `MockAdapter`（确定性输出，供测试）+ `OpenAICompatAdapter`（读环境变量，无 key 时不可用但不报错）。这样 M2 可以离线验收。

## 要实现的文件

### 1. `src/session/client-schema.ts` — 案主资料库

按 docs/schema-draft.md 九维度树实现。叶子字段统一：

```ts
interface FieldValue<T = unknown> {
  value: T | null;
  status: 'uncollected' | 'collecting' | 'confirmed' | 'uncertain';
  source: 'dossier' | 'client' | 'inferred';
  confidence: number;   // 0-1，inferred 必须 < 0.8
  updatedAt: string;    // ISO
}
```

- `ClientSchema` 类：`get(path)` / `set(path, patch)` / `toJSON()` / `load(json)`；路径如 `social-systems.family.support`
- **推断与事实分离（红线）**：`source: inferred` 的值在导出报告（`toReport()`）里必须带 `[推断]` 前缀且 confidence 体现；任何 API 不允许把 inferred 值静默升级为 confirmed（升级必须显式调用 `confirm(path, evidence)` 并记录 evidence）
- 持久化：`data/clients/<id>/schema.json`（运行目录内，gitignore data/）

### 2. `src/session/schema-updater.ts` — 对话 → schema 补丁

- `update(dialogueTurn: {role:'client'|'worker', text:string}, schema)` → `SchemaPatch[]`
- M2 实现为**规则+关键词版**（不上 LLM）：如日期/年龄/职业/家庭称谓等模式捕获；风险词表（自伤/自杀/伤害/不想活 等）命中 → 同时产出 `RiskSignal` 事件
- 每个 patch 携带 `evidence: 对话原句摘录`；`source` 一律 `client`（M2 不做推断生成，inferred 留给 M3+ 的 LLM 路径）
- **风险红线**：命中风险词 → `RiskSignal { level: 'crisis', evidence, matchedTerms }` 必须发出，且该轮 **禁止** 生成常规回复（由 3/4 模块配合走危机文本）

### 3. `src/session/theory-selector.ts` — 五通路理论调用

复用 M1 的 `buildIndex()`。实现 docs/indexing.md 的优先级仲裁：

```
hard-constraint(05) > risk-flags命中 > 当前治疗模式 > 特征匹配(含 band) > 元理论透镜
```

- `select(schema, dialogueTurn, phase)` → `{ moves: string[], languageCard?: card, modeCard?: card, ethicalIds: string[] }`
- 每轮注入 ≤3 张卡全文 + 常驻索引（硬约束卡只出索引行与 risk-flags）
- 年龄段：schema `demographics.age` 存在时必调 `matchByBand(age)`

### 4. `src/session/phase-machine.ts` — 六阶段状态机

- 阶段：`intake → assessment → planning → intervention → evaluation → closure`，另有 `crisis` 叠加态
- 规则：crisis 激活时锁定，危机解除信号（RiskSignal 解除 + 连续 2 轮无风险命中）才回退到此前阶段；阶段可整体回退；**closure 必须由 `clientConfirmed: true` 输入触发（禁止 AI 单方结案）**
- 每次转换产出 `{from, to, reason, at}` 追加进 trace

### 5. `src/session/llm-adapter.ts` + `mock-adapter.ts` — 可插拔生成

```ts
interface LlmAdapter {
  complete(input: { system: string; turns: {role, text}[]; constraints: string[] }): Promise<{ text: string }>;
}
```

- `MockAdapter`：从 `constraints` 和最后一条 client 消息确定性拼装回复（如同理式开头 + 复述 client 关键词 + 落在首个 move 上），保证测试可断言
- `OpenAICompatAdapter`：`OPENAI_BASE_URL`/`OPENAI_API_KEY`/`SOCIALWORK_MODEL` 环境变量；无配置时 `isAvailable()===false`，构造不报错
- system prompt 组装规则（测试要断言其包含）：伦理硬约束条目在前、语言卡参数其次、本轮 moves 最后

### 6. `src/session/dialogue-generator.ts` — 闭环入口

`generate(schema, dialogueHistory, opts)` → `CandidateMessage`：

```ts
interface CandidateMessage {
  content: string;
  meta: {
    trace: { schemaField: string[]; theoryIds: string[]; moves: string[]; phase: string; phaseTransitions?: unknown[] };
    audience: 'client' | 'supervisor' | 'group';
    crisis: boolean;
  };
}
```

- 内部顺序：schema-updater → 风险检查（命中则走危机分支：content 用固定危机应对文本+升级占位符，crisis: true，不调 LLM）→ theory-selector → adapter.complete → 组装 CandidateMessage
- **1对1 直达**：M2 的 `audience` 恒为 `'client'`（middleman 等留给 M3）

### 7. `fixtures/dialogues/` + 测试

- `fixtures/dialogues/case-teen-school.json`：一个虚构的 15 岁学生案主 6-8 轮对话样例（含卷宗注入 dossier + 常规轮 + 一轮含风险词）
- 测试断言（重点）：
  - 常规轮：trace.theoryIds 含青少年语言卡 `age-teen`；content 非空；audience=client
  - 风险轮：crisis=true；content 含升级提示；**没有调用 adapter**（Mock 计数器=0）
  - schema 更新：年龄/主诉字段从 dialogue 填入且 source=client、带 evidence
  - inferred 值在 toReport() 中带 `[推断]` 前缀
  - phase-machine：closure 无 clientConfirmed 时拒绝
  - OpenAICompatAdapter 无环境变量时 isAvailable()=false

## 边界与红线

- **不得修改 M1 已验收的行为**：`knowledge/` 内容、lint 规则、M1 测试必须全绿（`npm run lint && npm test` 含 M2 新测试）
- 不实现 M3 的编排层/审核流/多拓扑——`audience` 类型先行，但路由不做
- 不引入网络依赖的强制路径（OpenAICompatAdapter 仅在显式配置时工作）
- schema 的 `data/` 目录加入 `.gitignore`；fixtures 是虚构数据，不得使用任何真实个人信息
- 代码注释英文、文档中文；提交信息 `feat(M2): ...`

## 验收清单

- [ ] `npm run lint` 0 违例（32 卡）
- [ ] `npm test` 全绿（M1 52 + M2 新增，无跳过）
- [ ] `npx tsx fixtures/demo.ts`（可写个 demo 脚本）跑通 case-teen-school 全轮次，stdout 打印每轮 CandidateMessage 的 trace JSON
- [ ] 风险轮演示：dialogue 中出现「不想活了」→ 输出 crisis 候选消息且不含 LLM 生成内容
