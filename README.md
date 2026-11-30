# AI 社工 Skill — 工程与论文工作台

> mulin 的 MSW 论文立意「AI 社工」的实现仓库。
> 三层架构（详见 docs/architecture.md，待写）：
> 1. **知识层** `knowledge/` — 社工理论体系，分类见 docs/taxonomy.md
> 2. **会话层** `src/session/` — 对话引擎：边对话边填充案主 schema，边按理论选策略
> 3. **介入编排层** `src/orchestration/` — 拓扑工具集：1对1 / 中间人审核 / 家属接入（M4 扩展）

## 目录

- `docs/taxonomy.md` — 理论分类体系与索引调用机制
- `docs/indexing.md` — 五条调用通路与优先级仲裁
- `docs/schema-draft.md` — 案主资料库九维度树
- `docs/AI-IDE-BRIEF.md` — M1 施工任务书（知识层工程化）
- `docs/AI-IDE-BRIEF-M2.md` — M2 施工任务书（会话层最小闭环）
- `docs/AI-IDE-BRIEF-M3.md` — M3 施工任务书（编排层 + LLM 化理解）
- `docs/AI-IDE-BRIEF-M4.md` — M4 施工任务书（家属通道 + 虚拟同伴）
- `docs/KNOWLEDGE-FORMAT.md` — 理论卡格式规范（新增卡片照此写）
- `knowledge/` — 理论文件库（每理论一文件，frontmatter 可检索）
- `src/knowledge-index.ts` — 索引构建器（知识层）
- `src/lint-knowledge.ts` — 理论卡 lint（知识层）
- `src/session/` — 会话层（schema / 更新器 / 理论调用 / 状态机 / 生成器）
- `src/session/understanding/` — 理解层（LLM 抽取 / 哨兵兜底 / 双保险仲裁）
- `src/orchestration/` — 编排层（拓扑 / 危机升级器 / 知情同意）
- `src/orchestration/topologies/` — 四种拓扑（1对1 / 中间人 / 家属通道 / 虚拟同伴）
- `fixtures/` — 虚构对话样例与演示脚本

## 当前进度

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M1 | 知识层：索引构建 + lint（KF001–KF007）+ 52 项单测 | ✅ 已验收（197ece6） |
| M2 | 会话层：schema + 更新器 + 理论调用 + 状态机 + 可插拔生成 + 70 项单测 | ✅ 已验收（4759a2f） |
| M3-P0 | 理解层 LLM 化：结构化抽取 + 哨兵降级 + 风险双保险 + 85 项单测 | ✅ 已验收（2e85f90） |
| M3-P1 | 编排层：middleman 拓扑 / 危机升级器 / 知情同意 + 27 项单测 | ✅ 已验收（d625630） |
| M4-A | 家属通道 family-channel：保密分级白名单 + 未成年双同意 + 危机通报 | ✅ 已验收（bece83d） |
| M4-B | 虚拟同伴 peer-avatar：系统拼接身份披露 + 同伴/治疗职责分离 + 人设白名单 | ✅ 本次交付 |

## 运行

```bash
npm install
npm run lint                   # 校验 knowledge/ 全部理论卡（违例退出码 1）
npm run test                   # 单元测试
npm run build                  # TypeScript 编译
npx tsx fixtures/demo.ts       # 会话层闭环，打印每轮 trace
npx tsx fixtures/demo-risk.ts  # 风险双保险回归：逐条打印判级与降级对照
npx tsx fixtures/demo-orchestration.ts  # 编排层：中间人回炉重检 / 危机升级 / 同意撤回
npx tsx fixtures/demo-family.ts        # 家属通道：案主空间优先 / 敏感字段过滤 / 危机通报
npx tsx fixtures/demo-avatar.ts        # 虚拟同伴：身份披露 / 如实回答 / 建议拦截 / 危机停演
```

会话层默认使用 `MockAdapter`（确定性输出，可离线验收）；理解层默认使用
`LlmExtractor`，未配置端点时自动降级为哨兵单路并在 trace 标记 `degraded: true`。
接入真实模型时设置 `OPENAI_BASE_URL`、`OPENAI_API_KEY`、`SOCIALWORK_MODEL` 即可。

## M3 的四条设计红线

1. **双保险不可关闭、降级必须留痕** — `crisis = LLM判crisis OR 哨兵命中`，两路检测器
   独立且不可绕过；LLM 不可用/超时/输出非法时降级为哨兵单路，`degraded: true`
   随 trace 上报（可解释性素材）。
2. **evidence 空的 patch 一律丢弃** — 未在对话原文中找到的引文视为幻觉，不入库。
3. **middleman 的修改文本必须回炉重检** — 社工手滑不构成豁免，编辑后的文本重新
   过双保险风险检测后才送达。
4. **crisis 仲裁永远偏向误报** — 假阳性的代价（社工多看一眼）远低于假阴性（漏救人命）。

## M4 的五条设计红线

1. **AI 身份披露由系统拼接，而非 LLM 自觉** — 虚拟同伴首条消息的身份披露由代码拼在
   前面，模型无法省略；「可识别」是结构保证，不是模型自觉。
2. **虚拟同伴永远不是治疗师** — 治疗职责与同伴职责在代码上分离：输出含
   「你应该／你必须／你要去做」等建议句式时拦截并重生成。
3. **敏感字段进不了虚拟同伴的上下文** — 人设组装是白名单制：只取年龄段语言卡与
   优势分支，06 风险分支与 09 元数据分支一律不进。
4. **家属通道的披露是白名单制 + 代码级拦截** — 案主↔社工消息默认对家属不可见；
   面向家属的消息须显式声明 `audience:'family'`，且须同时通过声明关与正文关，
   宁可不发，不可错发。
5. **危机面前所有拓扑让路** — 虚拟同伴停止演戏，家属立即收到通报，escalator
   留下记录；发言者身份不豁免双保险。

## 分工约定

- sharon：知识层内容、需求规格、架构设计
- mulin（AI IDE）：工程骨架实现
- 论文引用的设计决策在此仓库留版本记录
