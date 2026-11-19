# AI 社工 Skill — 需求规格书 v1.0

> 写给工程实现（mulin 的 AI IDE 消费）。设计依据：docs/taxonomy.md、docs/schema-draft.md、docs/indexing.md。
> 仓库分工：本仓库承载知识层（已完成 v1）+ 工程骨架（本文档定义）；实现语言建议 TypeScript（YAML 解析与 LLM API 生态最顺）。

## 0. 总体架构（三层解耦）

```
┌─────────────────────────────────────────────┐
│  介入编排层 (orchestration)                  │
│  拓扑注册表 + 消息路由 + 参与者权限 + 审核流   │
├─────────────────────────────────────────────┤
│  会话层 (conversation-engine)                │
│  schema 更新器 + 理论调用器 + 策略选择 + 生成  │
├─────────────────────────────────────────────┤
│  知识层 (knowledge)                          │
│  knowledge/*.md 理论卡 + 索引构建 + lint 工具 │
└─────────────────────────────────────────────┘
```

**解耦铁律**：会话层输出的是「候选消息 + 元数据」，永远不知道消息最终发给谁；编排层决定路由、审核与身份呈现。两层只通过 `CandidateMessage` 结构交互。

## 1. 知识层模块

### 1.1 索引构建器 `knowledge-index.ts`
- 输入：`knowledge/**/*.md`
- 解析 YAML frontmatter（id/title/category/level/band/applicable-when/conversation-moves/risk-flags/core-concepts）
- 输出：内存索引对象 + `getById` / `matchByFeatures` / `matchByBand(age)` / `scanRiskFlags(text|schema)` 查询接口
- `scanRiskFlags` 需支持对 schema 风险字段与对话文本的双向匹配

### 1.2 lint 工具 `lint-knowledge.ts`（CLI：`npm run lint`）
校验规则（违例即非零退出码，CI 可用）：
1. frontmatter 字段完整性（按 category 差异化必填集：07 类必须 band，05 类必须 risk-flags）
2. `id` 全局唯一、命名符合 `类别前缀-短名`
3. 07 类 `band` 区间不重叠
4. `theory-links` 引用的 id 必须存在
5. 编码 UTF-8、无 CRLF、frontmatter 可解析
- 附 `lint --fix`：可自动修的（格式、排序）自动修，不可自动修的列明文件与行

## 2. 会话层模块

### 2.1 案主资料库 `client-schema.ts`
- 按 docs/schema-draft.md 九维度树实现强类型结构
- 每叶子字段：`{ value, status: uncollected|collecting|confirmed|uncertain, source: dossier|client|inferred, confidence, updatedAt }`
- **推断与事实分离**：`source: inferred` 的值永不直接展示为事实
- 持久化：JSON 文件（每案主一目录），支持导出为社工可读的报告

### 2.2 schema 更新器 `schema-updater.ts`
- 输入：每轮对话文本 + 当前 schema
- 输出：字段级更新补丁（新增/修正/状态流转）
- 风险分支（06）命中时同时输出 `RiskSignal` 事件

### 2.3 理论调用器 `theory-selector.ts`
- 实现 docs/indexing.md 五条通路，按优先级仲裁：`hard-constraint > risk-flags > 当前模式 > 特征匹配(含 07 语言库 band) > 元理论透镜`
- 每轮注入 ≤3 个理论全文 + 常驻索引
- 输出：本轮可用 conversation-moves + 语言卡参数（语域/关注点/禁忌）

### 2.4 对话生成器 `dialogue-generator.ts`
- 输入：schema + 本轮理论配置 + 拓扑上下文（由编排层传入）
- 输出 `CandidateMessage`：`{ content, meta: { trace: { schemaField, theoryIds, moves, phase }, audience: 'client'|'supervisor'|'group' } }`
- 生成约束由配置注入：年龄段语言卡参数 > 治疗模式技巧 > 伦理硬约束（硬约束可否决已生成内容）

### 2.5 状态机 `phase-machine.ts`
- proc-flow 六阶段 + 危机路径；阶段可回退；危机未解除不得切长程模式；结案须案主参与（禁止 AI 单方终止）
- 阶段转换记录进 trace

## 3. 介入编排层模块

### 3.1 拓扑注册表 `topologies/`
统一接口 `Topology { id, participants, route(msg), preSend?(msg) }`，首批实现四种：
- `direct-1on1`：直接送达
- `middleman`：候选消息 → 社工审核队列（附 trace 元组）→ 通过/修改/驳回 → 送达。案主端需知情（知情同意文件，见 3.3）
- `family-channel`：家属并行端口；权限按 09 保密分级矩阵；未成年人按 eth-minors
- `peer-avatar`：虚拟同伴；人设生成必须消费 07 语言卡；**AI 身份可识别**（eth-core 硬约束）

### 3.2 危机升级器 `crisis-escalator.ts`
- 独立于拓扑，监听 `RiskSignal`：任一参与者（含群聊多人）的危机信号 → 中断当前路由 → 通知人类社工 → 输出升级记录。**不可配置关闭**。

### 3.3 知情同意管理 `consent-manager.ts`
- 记录：AI 身份告知、数据用途、可见范围、退出机制、每次拓扑变更的重同意
- 中间人模式需单独开关：案主是否知悉审改（默认知悉）

## 4. 非功能需求

- **可解释性**：每条送达消息必须可还原 trace（论文评估依赖此）
- **数据最小化**：schema 字段外的对话原文不落盘超过配置期限；默认不用于训练
- **本地化**：知识卡中文；代码与字段名英文（i18n 预留）
- **测试**：知识层 lint + 索引单测先行；会话层用固定剧本回放测试（样例剧本 `fixtures/dialogues/` 待 mulin 补充案例素材）
- **CI**：lint + test 过门，知识卡增改不破规范

## 5. 里程碑

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M1 | 知识层工程化：索引构建 + lint + 单测 | `npm run lint && npm test` 绿 |
| M2 | 会话层最小闭环：schema + 更新器 + 调用器 + 生成器，1on1 直达 | 演示对话产出 trace |
| M3 | 编排层：middleman + crisis-escalator + consent | 升级路径演练通过 |
| M4 | family-channel + peer-avatar | 虚拟同伴语言卡联动演示 |

## 6. 已知设计张力（写进代码注释与论文）

1. 增能原则 vs 自动化效率（AI 代办边界）
2. 依恋信任 vs 反依赖设计（不得用情感绑定提升粘性）
3. 虚拟同伴的信任收益 vs 身份暴露风险（eth-core：可识别为前提）
4. 保密 vs 家属/监护人可见（三视角矩阵待 mulin 定稿 schema 09）
