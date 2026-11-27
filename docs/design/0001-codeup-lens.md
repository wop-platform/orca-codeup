# 0001 — Codeup Lens：在 MR 里展示变更的架构 / 数据流 / 数据模型

状态：已裁决并落地（2026-11-24；发布层取 A，B 实验完成，本地 HTML 报告已实现；见 §11）
日期：2026-11-23

## 1. 结论

不重写渲染器。三层里只有第三层是空白：

| 层 | 复用 | 自建 |
| --- | --- | --- |
| 变更 → 图文档 | 无（schema 定契约） | 图文档生成（会话内 / 模型） |
| 图文档 → SVG | `@coldtea/pr-lens-renderer`（MIT，纯本地） | PNG 栅格化胶水 |
| 图 → Codeup MR | 无 | **卡点**，见 §5 |

`graph.json` 的三个 `lenses` 恰好就是用户要的三件事，且是同一份文档的三个视图，不用做三套工具：

- `architecture` — 服务/模块/调用/数据存储（node kind 含 `service|app|module|route|job|queue|datastore|cache|external`）
- `data-flow` — `flows[]`，每条 2–12 参与者、1–64 条消息（`sync|async|return|self`）
- `data-model` — `dataModel.stores/tables/columns/relations`，列级 ERD，列带 `key: primary|foreign|index` 与 `delta`/`previousType`

## 2. 数据契约（已实测）

`pr-lens validate` 是纯 parser，**不需要模型、不需要 API key、不外发任何东西**。实测：手写
`graph.json` → `✓ graph document · 1 lane, 2 nodes, 1 edge, 0 flows · architecture` →
`✓ manifest.json — 1 SVGs across 1 diagram`。首轮失败信息即完整契约（未知 key 直接拒绝）：

```
kind: expected "graph"        lenses: expected array      provenance: expected object
flows[].title: expected string
flows[].participants[].node: expected string   (无 id 字段)
flows[].messages[].id: expected string         (无 label 字段)
```

顶层键：`schemaVersion kind generatedAt title summary lenses provenance lanes nodes edges flows dataModel stats views walkthrough`。

评审价值的关键字段：

- `node.delta = added|modified|removed|unchanged` —— `unchanged` 不是噪音，是 blast radius（被牵连但没改的部分）
- `node.files[]`（≤64，含 `startLine/endLine`）—— 图上节点可回指 diff 行
- `node.summary` + `badges[]` —— 卡片里的文字解释
- `edge.emphasis = hero|muted` —— 标出主线
- 上限：lanes 1–16、nodes ≤256、edges ≤512、flows ≤16、views ≤32

## 3. 图文档从哪来（三个模式，按推荐度）

**M1 会话内生成（推荐）** —— 由 agent 读 diff 直接写 `graph.json`。
- 优点：diff 不出内网、零 key、零额外成本；人审过的图
- 缺点：需人在场；大 MR（>200 文件）要分片
- 与 prlens.dev 的差异点就在这里：它必须把 diff 发给模型供应商

**M2 CLI + 模型** —— `pr-lens analyze --base origin/<t> --head <ref>`，`--provider openai-compatible --base-url <内部网关>`。
- 优点：无人值守、可进 MR 事件 CI
- 缺点：成本随 diff 线性涨（`--max-diff-bytes` 默认 400000）；必须先估成本
- 前置：内部网关地址，否则 diff 出内网

**M3 纯静态（无模型）** —— 从 codebase-memory 图谱 + `git diff --numstat` 抽模块级节点与调用边。
- 优点：确定、免费、可复现
- 缺点：只有 architecture 一层，data-flow / data-model 基本出不来

## 4. 管线与最小改动

`cli.mjs` 现在零依赖（纯 Node ≥18，仅 `node:` 内建）。**不要 import renderer**——zod 8.1M + renderer 1.0M + schema 728K，会把零依赖这个性质打掉。用子进程：

```
codeup lens <mrId> [--repo R] [--out DIR] [--graph FILE] [--publish] [--png]
```

1. `resolveRepo()` → repo（cli.mjs:226）
2. `git fetch origin refs/changes/<localId>/head:refs/orca-codeup/mr-<localId>`（`printMrDiff` 已有同款）
3. base = `origin/<targetBranch>`；`git diff base...tip` 得 numstat + patch
4. 图文档：默认读 `--graph`；缺省则打印 diff 摘要后由调用方（会话）补图，或走 M2
5. 渲染：`npx --yes @coldtea/pr-lens-cli render <graph> -o <out> --theme neutral --no-config`
   - `--theme neutral` 是官方为「单图界面（GitLab/Bitbucket 式）」准备的，Codeup 同类
   - `CODEUP_PR_LENS_BIN` 可指向预装路径，避免每次联网
6. PNG：`rsvg-convert -z 2 <svg> -o <png>`（本机已验证：2756×1936，291KB，忠实）
7. 发布：§5

产物落在 `~/.orca-codeup/lens/<repoId>/<localId>/`，不进工作区（避免污染被审仓库）。

预计改动：`cli.mjs` +180~250 行（一个新命令 + 一个 render 封装 + 一个 publish 分支），`panel.html` +30 行（`renderOut` 加 SVG/图片分支，现只有 note/table/kv/text）。不动 `api()`、`resolveRepo()`、`cmdComment()` 的既有语义 → L0 = 0。

## 5. 发布层：四选一

### A. 图随分支提交 + 纯文本链接（今天就能跑，0 未知）

渲染产物提交到专用分支（不与 MR 源分支混），评论 content 写已上线的图片 URL。

已验证：
- 评论接口无任何图片/附件/上传参数，`content` 1–65535 纯文本（官方 .md 原文 + `@alicloud/devops20210625@5.0.3` 的 `CreateCommentRequest` 无富文本字段）
- `CreateFile` API 存在：`{branchName, commitMessage, content, encoding, filePath, organizationId}` → 可编程提交，不必 clone

未验证：
- 评论 content 里的裸 URL 是否自动成链接
- 私有仓 raw 链接在**浏览器会话**下是否直出（curl 无 cookie 时 302 → `account-devops.aliyun.com/logout`，属预期；浏览器带同一 SSO cookie 大概率能过，但没实测）

falsifier：评审者点开链接看不到图（登录墙 / 404 / 下载而非预览）→ 方案死，转 B。
可回滚：删分支 + 删评论，零残留。
失效面：图随代码仓库走，需要清理策略（保留 N 个 MR，或 MR 关闭即删）。

### B. 富文本 JSON 内联图（体验最好，需一次授权实验）

网页编辑器写评论时的真实 content 是 JSON 字符串，键恰为 `["htmlValue","jsonMLValue"]`，
`htmlValue` 形如 `<article class="4ever-article"><p><span data-type="text"></span><img src="https://codeup.aliyun.com/api/v3/common/image?path=<base64>"></article>`。
实测拿到两份真实样本（同一 Codeup 组织内的两个测试 MR）。

**未知且必须实测**：`CreateChangeRequestComment` 是否接受这个 JSON 并渲染成富文本。若不接受，会存成原始字符串或被拒。

决定性实验（一次生产写，需授权）：在测试 MR 发一条 `content = {"htmlValue":"<img src=URL>","jsonMLValue":[...]}` 的评论 → 网页看效果 → 立即删除。
falsifier：显示成原始 JSON / 400 → B 死，A 保持。
代价：一条可删的测试评论；不可逆性=低。

若 B 成立，还缺一环：图存哪。`/api/v3/common/image` 的上传端点未找到（web 编辑器用的，OpenAPI/SDK 里没有），所以图仍要来自 A 的 raw URL 或内部 OSS。图片 URL 需要浏览器会话 → 评审者本来就有会话，反过来也让「图可以被外部分享」不成立（无妨）。

### C. 内部 OSS 公共读桶 + B

需提供桶。优点：图不随代码仓走、可长期托管、URL 稳定、可被 B 内联。缺点：多一个系统依赖 + 出网边界。

### D. 只渲染在 Orca 面板

零托管零风险，但不在 MR 里 → 不满足原始需求，仅作降级（B 失败且不愿留分支时的兜底）。

**推荐顺序：A → B（并行申请一次实验）→ C → D。**

## 6. 不做什么

- 不重写渲染器 / 不做 SVG 生成。pr-lens renderer 已经满足，且 SVG 无 script、无外链、同输入同字节
- 不做 `canvas push`（把仓库结构推到 prlens.dev，出内网，企业不可用）
- 不做行内评论挂图（行内评论锚在 diff 行，图放不下）
- 不做图文档的可视编辑器
- 不在 `cli.mjs` 里 import renderer（保零依赖）
- 不做自动 PR 触发（除非有内部网关 + 成本估算）

## 7. 失败模式（pre-mortem，按致死概率）

1. **图说假话**（最高）。模型/会话把不存在的调用画上去，评审者据此误判。对策：`node.files[]` 必须落在 diff 文件集内、`validate` 只查结构不查事实，需额外自查；图上只画 diff 里出现或直接牵连的边。
2. **评论不渲染**（A/B 都受影响）。Codeup 官方 2024-08-14 答复明确：「从 OpenAPI 写入的文本，暂时没法渲染出 markdown」。这意味着**连现有 `codeup comment` 发的 `## 巡检复核` 在网页上很可能也是原文**——这是个既存问题，不只影响本方案。
3. **图太密没人看**。nodes ≤256 是上限不是目标；单图 >40 节点基本没人读。对策：默认只画 added/modified + 一跳 unchanged，其余折叠。

## 8. 日落条件

- 若 A 上线 4 周内，被打开链接次数 < MR 数的 20% → 降级为 D（只面板）
- 若 B 实验失败且 OSS 桶拿不到 → 停在 A
- 若内部网关就绪 → 升级为 MR 打开即自动出图（M2）

## 9. 验证要素

**① 原始素材（本地实测，非二手）**
- 手写 graph.json 通过 `pr-lens validate` + `render`，产出 4 SVG + manifest（无模型、无 key）
- `rsvg-convert -z 2` 输出 2756×1936 / 291KB PNG
- 官方文档 .md 原文（`.md` 后缀可取）：`CreateChangeRequestComment` 字段表无图片/附件/上传参数，content 1–65535
- `@alicloud/devops20210625@5.0.3` 模型清单：全 SDK 只有 `WorkitemAttachment*`（Projex 工作项），无 Codeup 图片上传
- 真实评论样本：content = `{"htmlValue","jsonMLValue"}` 字符串，图片指向 `/api/v3/common/image?path=<base64 of {dir,file}>`，dir = `codeup/<repoId>/<yyyymm>/comment/`

**② 外部证据**
- codeup 官方口径：OpenAPI 写入的文本不渲染 markdown（developer.aliyun.com/ask/682512，2024-08-14）
- Codeup README 图片必须用 `raw` 链接，`blob`/`?raw=true`/中文名均失败（CSDN 实测，2025-01-02）
- pr-lens 为 MIT 开源，analyze 是唯一需要模型 key 的命令

**③ 缺证声明（本方案不能替你保证的事）**
- **评论是否存在任何富文本/图片通道** —— 需一次生产写（§5 B 实验），未授权前不做
- **私有仓 raw 链接在浏览器会话下是否直出** —— 需浏览器实测，curl 无法证明
- **现有纯文本 markdown 评论在网页上的实际呈现** —— 同上，需浏览器会话；这决定 A 的链接是否可读
- **Codeup v4 GitLab 兼容 `/uploads` 端点** —— 未证实
- 因此 §5 A 的「链接可点 + 图能显示」是**推理不是实测**，落地前必须先做一次人工点击验证

## 10. 裁决记录

用户 2026-11-24 裁决（已记入 `~/.claude/decision-journal.md`）：

1. **发布层取 A**（图提交专用分支 + 纯文本 raw 链接评论）。
2. **测试 B**：在测试 MR 上做一次富文本 JSON 生产写。已执行并清理，结果见 §11。
3. **审查结果本地保存为 HTML 文件**：`codeup lens` 生成自包含 `review.html`（内联 SVG，无外链）。
4. 未裁决项按默认实施并披露：图文档来源默认 **M1**（会话内生成，diff 不出内网）→ 已落为 `--graph` 可选，缺省走 M3-lite 目录聚合；产物落**专用分支** `pr-lens/<id>`。

## 11. 落地与实验结论（2026-11-24）

**实现**（`cli.mjs`，零新增依赖，L0=0：不动 `api`/`resolveRepo`/`cmdComment` 语义）
- `codeup lens <id>[@repo]… [--dir D] [--graph G|ID=G,…] [--out DIR] [--png] [--publish]`
- 多仓多 MR 批量：spec 支持 `<mrId>@<repoSpec>`（数字 id 或路径后缀）；clone 定位顺序 `--dir` → cwd 匹配 → 按 origin 后缀自动发现（`CODEUP_LENS_ROOTS` 冒号分隔，默认 `~/sources`，深度 3）
- >1 个 MR 时额外写 `~/.orca-codeup/lens/index.html` 汇总页（nav 锚点 + 分节）
- `--graph` 单值作用于全部 MR；`ID=路径,…` 按 MR 指定
- 缺 `--graph` → M3-lite：java 取「模块/源码集/首层包」为架构单元，其余取目录；`edges`/`flows` 留空不推断
- 自检 falsifier：`node.files[].path ⊆ git diff --name-only base...tip`，越界红字告警
- 渲染走子进程（`CODEUP_PR_LENS_BIN` 可指预装，否则 `npx --yes @coldtea/pr-lens-cli`），不 import renderer
- 产物：`~/.orca-codeup/lens/<repoId>/<localId>/{graph.json,render/,review.html}`

**实测（一个 216 文件的真实 MR）**
- M3-lite 出图：22 节点、3 lane，自检 ✓ 全部落在真实 diff —— 但只有节点无边，读者看不出数据流；已实测确认「仅目录聚合的图信息量不足」
- M1 手写图（11 节点 / 6 边 / 2 flows / 3 表列级 ERD）→ `✓ 3 SVGs across 3 diagrams`，`review.html` 75.8K 自包含，三图（架构 / 数据流 / 数据模型）均通过 PNG 目视核验
- 渲染器行为约束（实测）：节点标签约 20 字符处截断；同 lane 节点纵向堆叠，超过 ~12 节点成高竖列不可读；`flows[].messages[].kind` 只接受 `sync|async|return|self`；`dataModel.relations[].from/to` 必须是 `{table,column}` 对象

**B 实验结论**
- `POST .../comments` 接受 `content = JSON.stringify({htmlValue, jsonMLValue})`，读回与网页编辑器真实样本同形 → **API 接受并原样存储**（已 `draft:true` 发出并 `DELETE` 清理，返回值 `{"result":true}`）
- **前端是否渲染富文本仍未实测**：无可用浏览器会话 → 缺证保留，不得当作已验证
- 图片上传端点仍未找到；`htmlValue` 里的 `/api/v3/common/image?path=<base64>` URL 无会话即 302 登录 → B 若要用需先解决上传 + 会话鉴权

**新增缺证声明**
- `POST .../branches`（建分支）与 `POST .../files` 的字段名（文档 `branch` vs SDK `branchName`）从未实测 → `--publish` 首跑必须人工观察响应
- 私有仓 raw 链接在浏览器会话下是否直出，仍无实测
