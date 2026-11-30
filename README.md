# AI 社工 Skill — 工程与论文工作台

> mulin 的 MSW 论文立意「AI 社工」的实现仓库。
> 三层架构（详见 docs/architecture.md，待写）：
> 1. **知识层** `knowledge/` — 社工理论体系，分类见 docs/taxonomy.md
> 2. **会话层** `src/session/` — 对话引擎：边对话边填充案主 schema，边按理论选策略
> 3. **介入编排层** — 拓扑工具集：1对1 / 虚拟同伴三方群聊 / 中间人审核 / 家属接入

## 目录

- `docs/taxonomy.md` — 理论分类体系与索引调用机制
- `docs/indexing.md` — 五条调用通路与优先级仲裁
- `docs/schema-draft.md` — 案主资料库九维度树
- `docs/AI-IDE-BRIEF.md` — M1 施工任务书（知识层工程化）
- `docs/AI-IDE-BRIEF-M2.md` — M2 施工任务书（会话层最小闭环）
- `docs/KNOWLEDGE-FORMAT.md` — 理论卡格式规范（新增卡片照此写）
- `knowledge/` — 理论文件库（每理论一文件，frontmatter 可检索）
- `src/knowledge-index.ts` — 索引构建器（知识层）
- `src/lint-knowledge.ts` — 理论卡 lint（知识层）
- `src/session/` — 会话层（schema / 更新器 / 理论调用 / 状态机 / 生成器）
- `fixtures/` — 虚构对话样例与演示脚本

## 当前进度

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 | 知识层：索引构建 + lint（KF001–KF007）+ 52 项单测 | ✅ 已验收（197ece6） |
| M2 | 会话层：schema + 更新器 + 理论调用 + 状态机 + 可插拔生成 + 70 项单测 | ✅ 本次交付 |
| M3 | 编排层：中间人审核 / 危机升级器 / 知情同意 | ⏳ 未开始 |

## 运行

```bash
npm install
npm run lint              # 校验 knowledge/ 全部理论卡（违例退出码 1）
npm run test              # 单元测试
npm run build             # TypeScript 编译
npx tsx fixtures/demo.ts  # 用虚构样例跑通会话层闭环，打印每轮 trace
```

会话层默认使用 `MockAdapter`（确定性输出，可离线验收）。
接入真实模型时设置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`SOCIALWORK_MODEL` 即可，
未配置时适配器仅报告不可用，不影响离线流程。

## 分工约定

- sharon：知识层内容、需求规格、架构设计
- mulin（AI IDE）：工程骨架实现
- 论文引用的设计决策在此仓库留版本记录
