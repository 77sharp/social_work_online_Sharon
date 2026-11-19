# 社工理论知识库 — 分类体系（Taxonomy）v0.1

> 目的：为 AI 社工 skill 的「知识层」设计分类与索引结构。
> 原则：每个理论一个文件，frontmatter 携带可检索字段；目录只做一级分类，检索靠字段不靠目录。
> 来源基础：王思斌《社会工作概论》西方社会工作理论流派框架 + 英文社工理论全景
> （[socialworklicensemap](https://socialworklicensemap.com/social-work-resources/theories-and-practice-models)、
> [mastersinsocialworkonline](https://mastersinsocialworkonline.org/resources/theories)、
> [Campbellsville](https://online.campbellsville.edu/social-work/social-work-theories)）

## 一级分类（六类）

| 编号 | 类别 | 收什么 | 支撑哪层 |
|---|---|---|---|
| 01-meta | 元理论 / 宏观视角 | 系统理论、生态系统、优势视角、增能(增权)、社会支持网络、标签理论、女权主义、马克思主义/激进视角 | 评估框架（看人的方式） |
| 02-human-behavior | 人类行为与社会环境 | 心理社会发展(Erikson)、依恋理论、社会学习理论、沟通理论、毕生发展 | 理解案主发展阶段与关系 |
| 03-casework-models | 个案工作治疗模式 | 心理社会治疗、人本治疗、认知行为/理性情绪、行为修正、任务中心、危机介入、问题解决、结构式家庭治疗、叙事治疗、焦点解决 | 对话策略直接来源 |
| 04-group | 小组工作理论 | 小组动力学、互动模式、社会目标模式、发展模式 | 群聊拓扑（虚拟同伴等）的理论支撑 |
| 05-ethics | 伦理与价值 | 保密、案主自决、知情同意、伦理抉择原则、危机升级义务 | skill 硬约束来源 |
| 06-process | 介入流程 | 接案、预估、计划、介入、评估、结案全流程知识 | 会话状态机与 schema 填充节奏 |
| 07-age-communication | 年龄段语言库 | 各年龄段说话特点/对话方法/关注点/坑（child/teen/young-adult/middle-aged/elderly） | 语言匹配层：对话风格与虚拟同伴人设校准 |

## 理论文件的 frontmatter 规范（索引调用靠它）

```yaml
---
id: cw-task-centered          # 类别前缀 + 短名
title: 任务中心模式
category: 03-casework-models
level: practice-model         # meta-theory | perspective | practice-model | technique
originator: Reid & Epstein
core-concepts: [问题清单, 任务协商, 有限时间, 案主主动性]
applicable-when:              # 检索维度1：什么问题用什么
  - 案主有明确可述问题且动机可动员
  - 适合短期、结构化服务
conversation-moves:           # 检索维度2：转成对话策略
  - 把大问题拆成可操作任务清单
  - 与案主协商任务与期限
risk-flags:                   # 检索维度3：红线
  - 不适用于无问题认知的案主
sources: []
---
```

## 索引调用机制（skill 运行时）

- **三个检索维度**：① 按理论 ID 直接调；② 按 `applicable-when` 匹配案主问题类型；③ 按 `conversation-moves` 注入当轮对话策略。
- **注入节奏**：元理论常驻（评估透镜）；治疗模式按介入阶段切换；伦理 05 全程硬约束，最高优先级。
- **与案主 schema 的联动**：schema 字段（如 `风险信号`）命中 `risk-flags` 时，强制升级流程（06-process 的危机路径）。

## 待补

- [ ] 每类先写 1 个样板文件验证 frontmatter 规范，再批量填
- [ ] 中国本土语境理论（如「枫桥经验」基层治理、民政社会工作政策话语）是否单列一类
- [ ] 小组工作与群聊拓扑的映射细化
