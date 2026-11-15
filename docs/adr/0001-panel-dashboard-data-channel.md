# ADR-0001: 面板看板数据通道与 token 管理

- 状态：Accepted（D2/D4 落地于 v0.4.0；D1 patch 路线已废弃，实际走 `plugin.request` + `cli.run`，见文末修订）
- 日期：2026-09-29（提出）· 2026-11-15（Accepted）
- 决策人：dreambt
- 推翻的前决策：纯插件路线（2026-09-29，会话记录 #50952）；token 零落盘（收窄，见 D2）；D1 本地 patch（被宿主内置 RPC 取代，见修订）

## 背景

需求：面板内展示当前 space 工作项看板——类别徽标（需求/缺陷/任务）、状态色、当前分支关联标记、状态同步刷新、定期总结进展并以评论同步到 Codeup。

Orca pluginApi v1 对面板的三重封锁（2026-09-29 实测证据）：

| # | 约束 | 证据位置 |
|---|---|---|
| 1 | 面板可调宿主方法仅 3 个（workspace.readContext / terminal.sendText / notifications.show），无返回业务数据的读方法，无 panel→worker RPC | `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/plugins/plugin-host-api.js`（v0 方法表，zod 校验）⚠ 2026-09-29 旧宿主实测；2026-11-10 宿主升级后已过时，见文末修订 |
| 2 | 面板 CSP `connect-src 'none'`，直接网络全断 | 同上 + PluginPanel.tsx |
| 3 | 宿主→面板仅 ping/pong + action 结果，无推送；action payload 上限 4096 字符（`PANEL_ACTION_TEXT_MAX_LENGTH`） | plugin-panel-bridge.js ⚠ 同上，旧宿主协议，2026-11-10 已过时，见文末修订 |
| 4 | 方法名不在宿主目录内被能力门控拒绝，manifest 声明绕不过 | src/main/plugins/plugin-host-methods.ts 单一 chokepoint |

结论：**接受打破 token 约束是必要条件但远不充分**——token 给到 worker 后，面板依然没有任何通道拿到数据。面板路线必须同时改 Orca 宿主（本地 patch 或上游 PR）。

## 方案对比

| 方案 | 数据通道 | 交互 | 代价 | 结论 |
|---|---|---|---|---|
| A. 本地 patch 宿主 + worker RPC | patch 新增 | 面板内，最佳 | Orca 升级需重打 patch；签名/asar 完整性风险待冒烟 | **采纳**（用户裁决） |
| B. 上游 PR 开放通道 | 等上游 | 面板内 | 时间不可控 | 并行提 issue，不阻塞 A |
| C. 本地 HTTP 看板（codeup board） | CLI 自带 | 浏览器内，接近 | 零平台风险 | A 的 Phase 0 失败兜底 |

## 决策

### D1. 数据通道：patch 新增 panel→worker RPC（最小面）

patch 内容（以独立幂等脚本 `scripts/patch-orca.sh` 管理，可卸载）：

- 宿主新增一个面板可调方法 `plugin.callWorker(action, params)`，路由到本插件 worker（main.mjs）注册的 handler，走现有 `orca-panel-action` / `orca-panel-action-result` 协议。
- 新增能力类型 `worker:rpc`，manifest 声明，保持能力门控模型不破。
- **CSP 不动**（面板零网络），**worker 持有全部数据逻辑**，面板只收 JSON 渲染。
- ~~worker 数据实现复用 cli.mjs 的 api()/解析函数（抽公共模块）~~ → **实际（0.4.0）**：worker `cli.run` 直接 spawn CLI 子进程（cwd=工作区路径、token 经 env 注入、90s 超时），结果 stdout JSON 归一返回。弃用共享模块：CLI 已实测稳定、子进程零重构隔离崩溃面，代价是每次面板操作冷启动一个 node（~100ms 级，可接受）；若延迟敏感再提抽公共模块。

### D2. token：终端侧 bootstrap，worker 只读，面板永不接触

- 终端执行一次 `codeup auth` → CLI（运行于终端，token 来自 `YUNXIAO_ACCESS_TOKEN` 环境变量）写 `~/.orca-codeup/token`，权限 0600。
- worker 运行时只读该文件，**永不写**；面板进程内不出现 token 明文（D1 通道只传业务 JSON）。
- 401/403 时面板提示「token 过期：终端跑 codeup auth」。
- 原约束「插件零存密」收窄为：**worker 零写、面板零接触、单文件 0600**。净增风险 ≈ 0（token 已明文存在于 ~/.zshrc），但多一份副本即多一个可读点，known tradeoff。

### D3. 结果尺寸：字段裁剪 + 分页

- worker 返回精简字段（serialNumber/subject/类别/状态/负责人/更新时间），单页 ≤50 项；分页由面板触发。
- 若实测 action **结果**侧也有 cap（4096 只确认了请求侧），按项数自适应减半直至可过。

### D4. 面板展示

- 合并视图：📋需求 / 🐞缺陷 / ⚙️任务 徽标 + 状态色（复用 CLI 已映射的中文状态机）+ 当前分支关联项置顶（分支名抽 `serialNumber`，与 CLI 同规则）。
- 刷新：面板打开即拉 + 手动刷新按钮 + 30s 静默轮询（面板存活期间，`document.hidden` 跳过）。
- 终端数据面（现有 CLI/⌘J 命令）原样保留——patch 失效时的降级形态。

### D5. 进展同步（评论）

- 前置：探测工作项评论 OpenAPI 端点（已验证 recipe 仅覆盖 `workitems:search`；MR 评论已验证）。**未验证前不写死协议**。
- CLI 新增 `codeup comment-workitem <编号> --text`；周期总结 = Claude Code 定时任务汇总（git log + 状态变化 + 时间窗）→ 生成草稿 → 面板/终端人工确认后发出（保持 T1 表单 + 4xx 降级提示，不自动直发）。

## 否决变更记录

1. 「纯插件、不动 Orca 源码」→ 变更为「插件 + 本地 host patch」。patch 独立脚本、幂等、可卸载；Orca 升级后重跑，失败即回退纯插件形态（数据面不依赖 patch）。
2. 「token 零落盘」→ 收窄为 D2 三条。沉淀为门禁：worker 代码禁止出现 token 的写路径；面板代码禁止出现 token 字面量/变量。

## 风险与回滚

| 风险 | 缓解 | 回滚 |
|---|---|---|
| patch 落在 app.asar 内（非 unpacked）且 asar 完整性校验阻止编辑 | Phase 0 冒烟第 1 步先定位；被阻 → ADR 作废，转方案 C | 删 patch 产物即回原状 |
| Orca 升级覆盖 patch | 升级后重跑 patch 脚本；插件检测 RPC 不可用自动降级提示终端形态 | 纯插件形态始终可用 |
| macOS 签名失效导致 Orca 拒启 | 冒烟第 3 步真机验证；保留原文件备份，脚本可一键还原 | 还原备份 |
| token 文件泄露面扩大 | 0600 + 目录属主；与 .zshrc 等同暴露面 | 删文件 + 重走 bootstrap |

## Phase 0 结果（2026-09-29）

1. ✅ 定位：白名单在渲染进程（asar 内联）与主进程双端强制；spec 表内联 7 份于 app.asar + 1 份 unpacked，前缀完全一致。
2. ✅ 补丁已应用（`scripts/patch-orca.sh apply|restore|status`，幂等、备份在旁）：asar 7 份 + unpacked 1 份等长翻转 `storage.get` 的 `panel` 标志。asar 完整性 fuse 实测 Disabled，原位编辑合法。
3. ⏳ 真机验证：重启 Orca + 刷新 dev consent + 面板「storage.get 冒烟」按钮（预期 `✓ {"hello":"adr0001",…}`；旧 bundle → `invalid_request`；缺 consent → `capability_denied`）。
4. ✅ 评论 API：`POST /oapi/v1/projex/organizations/{orgId}/workitems/{hexId}/comments` body `{content}`（来源 alibabacloud-devops-mcp-server dist，与已验证域名同源；真写验证留待实现期按 showcase 模式执行）。

**D1 修订**：不新增 `plugin.callWorker` RPC——改翻转 `storage.get` panel 标志，复用宿主现成 storage 服务（patch 面从「新方法+路由+能力」缩到「等长翻转一个布尔标志」）。worker 定时拉 Codeup → `storage.set`；面板 `storage.get` 读。面板消息预算 64KB，裁剪字段后充足。

## Phase 0 原始冒烟定义（批准后立即执行，任一步失败 → ADR 作废转方案 C）

1. 定位桥接路由代码物理位置：`app.asar.unpacked/out/shared/plugins/` vs `app.asar` 内部（决定 patch 可行性）。
2. 最小 no-op patch：新增 `plugin.callWorker` 空方法 → 重启 Orca → 面板调用拿到回包？
3. 编辑后 Orca 正常启动（签名/完整性不拦截）？
4. 探测工作项评论 API（D5 前置）：读端点格式 + 测试 space 一次真写验证。

## 验收

- 面板打开 ≤2s 显示当前 space 工作项，徽标/状态色/当前分支关联正确。
- 流转后刷新可见状态变化；patch 卸载后终端形态完整可用。
- 进展评论在 Codeup 网页端可见、可回溯触发者。
- `patch-orca.sh` 连跑两次幂等、卸载后 Orca 原样。

## 修订（2026-11-10，宿主升级后重验）

Orca 升级后，2026-09-29 实测的方法表与面板协议均已过时，补丁路线作废：

- **约束 #1 失效**：`terminal.sendText` 现为 `WORKER_ONLY`（面板不可调）；面板可调面含 `workspace.readContext` / `notifications.show` / `storage.get` / `agents.list` / `shell.openExternal` / `files.saveAs` / `plugin.request`。证据：`app.asar.unpacked/out/shared/plugins/workers/plugin-host-api.js` 的 `surfaces` 字段（`ALL_SURFACES` / `WORKER_ONLY` / `FRAMES_ONLY`）。
- **约束 #3 失效**：现无 `orca-panel-action` / `orca-panel-action-result` 协议（旧 build 的 plugin-panel-bridge.js 已不存在，全宿主 0 匹配）。宿主注入 `window.orca.host.call(method, params)`，走共享信封 `{orca:1, kind:'req'|'res'|'evt'|'cancel', id, method, params}`；宿主→面板有 `plugin.push` 推送。证据：`frames/plugin-panel-shell.js`（frameApiScript）、`frames/plugin-frame-bridge.js`。
- **D1 的 patch 不再需要**：宿主已内置 panel→worker RPC——`plugin.request`（`FRAMES_ONLY`，since 2）→ worker 侧 `orca.panels.handle(name, handler)`。旧 `panel:!1→!0` 格式在当前 asar 中 0 匹配（storage.get 现默认 `ALL_SURFACES`）。`scripts/patch-orca.sh` 及其备份已于 2026-11-15 删除。
- **0.3.1 起面板改走内置桥**：`panel.html` 的 `call()` 切到 `window.orca.host.call`；`terminal.sendText` 经 `plugin.request('terminal.sendText')` 由 `main.mjs` 的 `orca.panels.handle` 转发（宿主只给 worker 终端全权）。D1 中「新增 plugin.callWorker + worker:rpc 能力」条目视为被内置桥取代。

### 修订（2026-11-10，0.4.0 D2 落地）

- **D2 已实现**：`codeup auth`（终端）写 `~/.orca-codeup/token` 0600，worker `runCli` 只读并在 spawn 时注入子进程 env；面板全程零接触 token。CLI 各命令 401/403 时降级提示走 stderr → worker 归一为 `{ok:false,error}`。
- **数据面后台化**：`main.mjs` 注册 `orca.panels.handle('cli.run')`，面板除「建 MR / diff 预览」（依赖终端 cwd 的 git）外全部按钮改为后台执行 + 面板渲染（表格/键值/纯文本 + ⚠ 警告块），不再向用户终端敲命令。写操作成功 stdout ✓；claim 部分成功（指派成功、流转失败）的 ⚠ 在 stderr 且退出码 0，`runCli` 以 `warning` 带回面板。
- **D3 部分落地（0.4.1）**：`mrs` 默认收敛到 cwd 对应仓库（读不出 origin 时全组织 + note 提示），行数本就 slice(0,50)；结果侧 cap 未实测到问题（表格 JSON 远小于请求 cap），「按项数自适应减半」暂不实施——出现结果截断再补。
- **D4 最小落地（0.4.1）**：workitems 表加类别列 + 当前分支关联 ⚑（worker 注入 `CODEUP_BRANCH` env，分支名含 serialNumber 即标记）；未做：30s 静默轮询（面板按钮即拉即看，轮询价值待定）、评论进展同步（D5 前置未验证）。
