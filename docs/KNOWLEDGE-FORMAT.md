# 理论卡格式规范

> 面向「写新卡的人」。本规范由 `npm run lint` 的 KF001–KF007 规则反推而来；
> 规则与规范如有出入，以 lint 的实际行为为准，并请同步修订本文档。
> 校验命令：`npm run lint`（有违例时退出码为 1）。

## 一、文件与编码

| 项目 | 规定 |
|---|---|
| 位置 | `knowledge/<类目目录>/<id>.md`，文件名 = 卡片的 `id` |
| 编码 | UTF-8（无 BOM） |
| 换行 | LF（`--fix` 可自动把 CRLF 转成 LF） |
| 结构 | YAML frontmatter（`---` 包裹）+ 可选正文（正文可为空） |

> 正文目前是可选的：现有 31 张卡全部把知识放在 frontmatter 里。正文留空是合法的。

## 二、字段总表

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | ✅ | 全局唯一，命名规则见第三节 |
| `title` | string | ✅ | 中文名 + 英文名，如 `危机介入模式 (Crisis Intervention)` |
| `category` | enum | ✅ | 七类之一，见第四节 |
| `level` | enum | ✅ | 七种层级之一，见第五节 |
| `originator` | string | | 提出者/来源学派 |
| `core-concepts` | string[] | | 核心概念，检索维度之一 |
| `applicable-when` | string[] | | 「什么问题用什么」，检索维度之一 |
| `conversation-moves` | string[] | | 转成对话动作，检索维度之一 |
| `risk-flags` | string[] | | 红线。**红线扫描（通路 5）直接消费此字段，写具体、写可匹配的词** |
| `sources` | string[] | | 参考来源 URL |
| `theory-links` | string[] | | 引用的其它卡 id，必须存在于库中（见第五节） |
| `band` | [number, number] | 07 类必填 | 年龄区间，闭区间，见第六节 |
| `speech-features` | string[] | 07 类建议 | 说话特点 |
| `how-to-talk` | string[] | 07 类建议 | 对话方法 |
| `they-care-about` | string[] | 07 类建议 | 关注点 |
| `pitfalls` | string[] | 07 类建议 | 坑 |

列表字段允许写成一行流式数组（`core-concepts: [甲, 乙]`），也允许写成 YAML 列表（`- 甲`）。

## 三、`id` 命名规则（KF002）

```
id = <类目前缀>-<短名>
```

- 前缀由 `category` 唯一决定，见第四节；前缀写错即 KF002 违例。
- 短名为小写 kebab-case：`^[a-z0-9]+(-[a-z0-9]+)*$`，如 `task-centered`、`cbt`。
- `id` 在全库唯一；重复会在**按路径排序的后一个文件**上报错，并指明首次出现的位置。
- **改名不做自动修复**——`--fix` 只处理 CRLF。改名需要同步改文件名与所有引用它的 `theory-links`。

## 四、七类与前缀（KF003）

| category | 前缀 | 收什么 |
|---|---|---|
| `01-meta` | `et-` | 元理论 / 宏观视角 |
| `02-human-behavior` | `hb-` | 人类行为与社会环境 |
| `03-casework-models` | `cw-` | 个案工作治疗模式 |
| `04-group` | `grp-` | 小组工作理论 |
| `05-ethics` | `eth-` | 伦理与价值（硬约束来源） |
| `06-process` | `proc-` | 介入流程 |
| `07-age-communication` | `age-` | 年龄段语言库 |

## 五、`level` 取值（KF005）

`meta-theory` | `perspective` | `practice-model` | `technique` | `process` | `hard-constraint` | `communication-pattern`

- `05-ethics` 用 `hard-constraint`，它在运行时优先级最高（见 `docs/indexing.md`）。
- `07-age-communication` 用 `communication-pattern`。
- `06-process` 用 `process`。

## 六、`band` 年龄区间规则（KF004）

- `band` 是**闭区间** `[min, max]`：年龄等于 `min` 或 `max` 都算命中。
  现有卡片标题写的是「约6-12岁」「约13-18岁」，都是含端点的写法。
- 05/06 等非 07 类的卡片**不能**带 `band`。
- **重叠判定**：两个区间只有在共享**正长度**范围时才算重叠。
  仅共享一个端点（如 `[13,18]` 与 `[18,35]` 共享 18）**不算重叠**，
  因为边界年龄必须始终有卡可命中；这种「端点相接」会以 NOTE 形式提示，但不阻断构建。
- 真正重叠（例：`[6,20]` 与 `[13,18]`）是 KF004 违例，退出码 1。
- 当前覆盖范围为 **6–120 岁**；0–5 岁尚无对应语言卡（已知缺口，待补幼儿期卡）。

## 七、`theory-links` 引用规则（KF006）

- 指向的每个 id 都必须**已存在于库中**；悬空引用是 KF006 违例。
- 若指向的是「计划中但尚未撰写」的卡，请登记到根目录 `lint.config.json` 的 `knownGaps`：

  ```json
  {
    "knownGaps": [
      { "from": "age-elderly", "target": "cw-reminiscence", "reason": "补卡后请删除本条登记。" }
    ]
  }
  ```

  登记后该引用以 **NOTE** 形式提示（每次 lint 都会显示），不阻断构建；
  **未登记**的悬空引用一律报错。目标卡一旦提交，请同步删除登记。

## 八、红线（`risk-flags`）写法建议

红线扫描（`scanRiskFlags`）在 M1 用关键词包含匹配，请：

- 写出**具体可被命中的词**（如「自杀意念」「他伤」「虐待未成年人」），不要只写抽象判断；
- 一条红线只讲一件事，方便定位；
- 涉及生命安全的红线，同时写明**处置动作**（「强制升级人类社工，AI 不得自行处置」），
  这部分会随卡片一起注入当轮策略。

## 九、新卡模板

```markdown
---
id: cw-example
title: 示例模式 (Example)
category: 03-casework-models
level: practice-model
originator: Someone
core-concepts: [概念一, 概念二]
applicable-when:
  - 适用场景一
  - 适用场景二
conversation-moves:
  - 对话动作一
risk-flags:
  - 不适用于xxx的情形
sources:
  - https://example.com
---

（可选正文）
```

写完执行：

```bash
npm run lint      # 必须退出码 0
npm run test      # 必须全绿
```

## 十、常见违例速查

| 现象 | 规则 | 处理 |
|---|---|---|
| 缺少 `title` 等字段 | KF001 | 补齐 frontmatter |
| id 报「重复」 | KF002 | 改其中一个 id（连带改文件名与引用） |
| id 前缀与类目不符 | KF002 | 换成该类目的前缀 |
| category 不在七类内 | KF003 | 归到正确的类目目录 |
| band 重叠 / 缺失 | KF004 | 调整区间，使其只与相邻卡端点相接 |
| level 取值非法 | KF005 | 换成第七节列出的值 |
| theory-links 悬空 | KF006 | 补目标卡，或登记到 `knownGaps` |
| CRLF 换行 | KF007 | `npm run lint -- --fix` |
