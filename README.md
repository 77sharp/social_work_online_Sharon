# AI 社工 Skill — 工程与论文工作台

> mulin 的 MSW 论文立意「AI 社工」的实现仓库。
> 三层架构（详见 docs/architecture.md，待写）：
> 1. **知识层** `knowledge/` — 社工理论体系，分类见 docs/taxonomy.md
> 2. **会话层** — 对话引擎：边对话边填充案主 schema，边按理论选策略
> 3. **介入编排层** — 拓扑工具集：1对1 / 虚拟同伴三方群聊 / 中间人审核 / 家属接入

## 目录

- `docs/taxonomy.md` — 理论分类体系与索引调用机制
- `knowledge/` — 理论文件库（每理论一文件，frontmatter 可检索）
- `docs/` — 架构、schema 设计、需求规格（待写）

## 分工约定

- sharon：知识层内容、需求规格、架构设计
- mulin（AI IDE）：工程骨架实现
- 论文引用的设计决策在此仓库留版本记录
