# AI-IDE 施工任务书 — M1：知识层工程化

> 用法：mulin 直接对 IDE 说「读 docs/AI-IDE-BRIEF.md，执行本任务书」。本文件自包含，不依赖对话上下文。
> 完成标准见文末「验收清单」。设计背景如需了解可读 docs/requirements.md（非必需）。

## 任务目标

在本仓库内实现知识层的工程化：索引构建器 + lint 工具 + 单元测试。**只做知识层，不要实现会话层和编排层**（那是 M2/M3 的内容，本任务书未授权）。

## 技术栈约定

- TypeScript（Node ≥ 20），ESM
- YAML 解析用 `yaml` 包；测试用 `vitest`；lint 脚本本身不需要额外依赖
- `package.json` scripts：`"lint": "tsx src/lint-knowledge.ts"`、`"test": "vitest run"`、`"build": "tsc"`（可用 `tsx` 免编译直接跑）
- 不引入 LLM API、网络请求、数据库依赖——本层是纯本地解析

## 要实现的文件

### 1. `src/types.ts` — 类型定义

```ts
// 理论卡的 frontmatter 结构。字段以 knowledge/ 现有 31 个文件为准：
// id, title, category, level, originator?, core-concepts?, applicable-when?,
// conversation-moves?, risk-flags?, sources?, theory-links?, band?
// band 是 [number, number] 区间（仅 category: 07-age-communication 有）
export interface TheoryCard { /* 按上述字段实现，必填: id/title/category/level */ }
export type Category = '01-meta' | '02-human-behavior' | '03-casework-models'
  | '04-group' | '05-ethics' | '06-process' | '07-age-communication';
```

### 2. `src/knowledge-index.ts` — 索引构建器

- `buildIndex(dir = 'knowledge')`：扫描 `**/*.md`，解析 frontmatter，返回索引对象
- 提供 API：
  - `getById(id)` / `getByCategory(cat)`
  - `matchByBand(age: number)`：返回 `band` 覆盖该年龄的卡片
  - `scanRiskFlags(schemaRiskText: string)`：将文本与各卡 `risk-flags` 条目做关键词/语义命中（M1 先做包含匹配即可，接口签名留好）
- 正文惰性加载：索引只存元数据 + 文件路径；`getById` 时可选返回全文

### 3. `src/lint-knowledge.ts` — lint 工具（CLI）

校验规则（违例 → stderr 输出 `文件:行号: 规则ID 说明`，退出码 1）：
1. `KF001` frontmatter 可解析且字段齐全（必填：id/title/category/level）
2. `KF002` `id` 全局唯一，且命名 = `类别前缀-短名`（如 `cw-task-centered` 对 `03-casework-models` 前缀映射：et/hb/cw/grp/eth/proc/age）
3. `KF003` `category` 必须是七类之一
4. `KF004` 07 类必须有 `band: [min,max]`，且 min ≤ max；**所有 07 卡的 band 区间互不重叠**
5. `KF005` 非零类的 `level` ∈ `meta-theory | perspective | practice-model | technique | process | hard-constraint | communication-pattern`
6. `KF006` `theory-links` 引用的每个 id 必须存在于库中
7. `KF007` 文件为 UTF-8、无 CRLF、frontmatter 后有正文或空正文均可

支持 `npm run lint -- --fix`：自动修可修项（CRLF→LF、id 前缀错误时报告但不自动改名），其余只报告。

### 4. `src/knowledge-index.test.ts` + `src/lint-knowledge.test.ts` — vitest 单测

- 索引：用真实 `knowledge/` 目录测试（31 张卡）——`getById('cw-crisis')` 能取到且 `risk-flags` 非空；`matchByBand(15)` 返回青少年卡
- lint：在临时目录构造违规样本（重复 id、band 重叠、坏链接、缺字段），断言每条规则被检出且退出码/报告正确；再对真实目录跑一遍断言零违例

### 5. `docs/KNOWLEDGE-FORMAT.md` — 卡片格式规范（给人看）

从 lint 规则提取成一页规范：必填字段表、id 命名、band 规则、七类前缀。未来新增理论卡按此写。

## 边界与红线

- **不得修改 `knowledge/` 现有内容**——lint 若在现有文件上报错，如实报告，不要自动改写知识内容（band 重叠等需人工裁决的，报告出来即可）
- 不得引入网络/LLM/DB 依赖
- `package.json`、`tsconfig.json` 新建；不要动 `docs/` 下其他文档
- 代码注释用英文，文档用中文

## 验收清单（全部满足才算完成）

- [ ] `npm install && npm run lint` → 退出码 0（现有 31 张卡零违例）
- [ ] `npm run test` → 全绿
- [ ] 人为把两张 07 卡 band 改重叠 → lint 报 `KF004`；恢复后归零
- [ ] `git` 提交信息格式：`feat(M1): ...`，一次或少量多次提交均可
