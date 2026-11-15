# dreambt.codeup — Orca 里的云效 Codeup / Projex 控制台

在 Orca 里查看与变更阿里云云效 Codeup MR、Projex 工作项的**纯插件**（不改 Orca 源码）。

> ⚠️ **EXPERIMENTAL**：基于 Orca pluginApi v1（官方标注 EXPERIMENTAL），Orca 升级可能破坏兼容。
> 写操作直连生产 OpenAPI；T2 操作（评审通过/合并）有面板二次确认，但无撤销。

## 架构

```
┌─ Orca 面板（panel.html）────────────┐   ┌─ 终端 ─────────────────────┐
│ 控制台 + 输出区（表格/键值/⚠ 警告）    │   │ create-mr / diff 预览       │
│ create-mr / diff 仍送终端执行         │   │ codeup auth（写 token）     │
└──────┬──────────────────────────────┘   └──────┬─────────────────────┘
       │ host.call(plugin.request)              │
┌──────▼──────────────────────────────────────▼─▼────────────────────┐
│ worker（main.mjs）：orca.panels.handle('cli.run'|'terminal.sendText')│
│   读 ~/.orca-codeup/token（0600）→ 后台 spawn cli.mjs → 结果回面板    │
└───────────────────────────────────────────────────────────────────┘
```

- **面板 = 控制台 + 数据视图**：除「建 MR / diff 预览」（依赖终端 cwd 的 git）外，全部按钮后台执行、结果渲染在面板输出区（表格 / 键值 / 纯文本 + ⚠ 警告块）；写操作 4xx 降级提示原样带回。
- **终端 = git 依赖入口 + bootstrap**：create-mr / diff 预览在终端跑；`codeup auth` 一次性写入 `~/.orca-codeup/token`（0600）。
- **cwd 匹配（已知限制）**：worker 把 CLI 的 cwd 设为当前工作区路径（readContext 的 displayName/branch × workspace.list 的 path）。仅本机 worktree（hostId 为空）参与匹配；远程主机（WSL/SSH）的 path 不会用作本机 cwd。同名多 worktree 时优先 branch 命中，否则取第一个并在结果带 ⚠。匹配失败时 MR 命令需在弹层填 `--repo`。

## 前置条件

- Orca ≥ 1.4.215
- 云效个人访问令牌（Codeup 读 + 写、Projex 工作项权限），在 `~/.zshrc`：
  ```sh
  export YUNXIAO_ACCESS_TOKEN=<你的令牌>
  ```
  （终端是插件的运行环境，令牌必须出现在终端 shell 的环境里）

## 安装（dev 模式）

1. Orca 设置 → Plugins → 开发者插件路径（devPluginPaths），添加本目录 `/Users/dreambt/sources/orca-codeup`。
2. 重启 Orca，在插件列表启用 `dreambt.codeup`（接受权限提示：workspace:read / terminal:send / notifications:show）。
3. ⌘J 运行 **Codeup: 重新部署 CLI**（写入 `~/.orca-codeup/bin/codeup`，用 Orca 自带 Node，无需安装 Node）。
4. 终端跑一次 `codeup auth`（读 `$YUNXIAO_ACCESS_TOKEN`，写 `~/.orca-codeup/token` 0600；面板后台执行的凭据来源）。
5. 打开 Codeup 面板，点「环境自检」确认 token / API 连通（结果在面板输出区）。

## ⌘J 命令

| 命令 | 效果 |
|---|---|
| `codeup.mrs` | 在当前 worktree 的终端里跑 `codeup mrs` |
| `codeup.workitems` | 工作项列表（需求+任务+缺陷） |
| `codeup.claim` | 待认领清单：未指派需求/缺陷前 10 条（认领用 `codeup claim <编号>`） |
| `codeup.deploy` | 重新部署 CLI wrapper |

## CLI（终端直用）

```
codeup selftest                                  环境自检
codeup repos                                     组织仓库列表（含归档标记）
codeup mrs [--repo R] [--all]                    MR 列表（默认 open；--repo id|路径后缀；信号列：⚠冲突 · 💬未解决评论 · XS-XL 规模 · WIP）
codeup mr <id> [--repo R] [--diff] [--json]      MR 详情（评审人✓/✗、规模与 ahead/behind、合并门槛、评论数、全描述）
                                                 --diff 全量补丁渲染：提交列表 + 每文件增删统计 + 截断的补丁段落（本地 clone 免 API）
codeup workitems [--category req|task|bug]       工作项
codeup workitem <编号> [--space S] [--json]      工作项详情（描述含测试地址/步骤/期望、负责人、验证人、迭代、状态）
codeup create-mr [--title T] [--source B] [--target B]   建 MR（源=当前分支，目标自动推导）
codeup comment <id> --text '...'                 MR 评论；--file F --line N 同给=行内评论，--resolved true 标已解决
codeup approve <id> [--note '...']               评审通过（T2）
codeup merge <id> [--type ff-only|no-fast-forward|squash|rebase]  合并（T2；缺省按仓库能力自动选）
codeup transition <编号> --status <状态名|id>      工作项流转（编号如 KFPT-206）
codeup claim <编号> [--status <id|名>] [--space S]   认领工作项：指派给自己 + 流转「处理中」（T1）
codeup claim [--space S] [--json]                    待认领：未指派需求/缺陷前 10 条
codeup open mr <id>                              浏览器打开 MR
```

## 写操作分层

| 层 | 操作 | 面板行为 | 已验证（真写） |
|---|---|---|---|
| T1 | 建 MR / 评论 / 工作项流转 / 认领 | 表单弹层 → 直接执行 | ✅ wop-java-showcase MR !2 全流程；认领见验证记录 |
| T2 | 评审通过 / 合并 | 危险色确认弹层 → 执行 | ✅ approve + ff-only 合并，master SHA 前进 |

## 降级矩阵（写操作 4xx 时）

| 场景 | CLI 行为 |
|---|---|
| 401 / 403（非策略） | 打印「token 无权限或已过期；建议网页操作」 |
| 403 策略拒绝（如仓库不支持该合并方式） | 打印服务端 errorDescription + 网页降级提示 |
| 400 参数枚举错误 | 打印服务端报错（会点名缺字段/合法值）+ `codeup open mr <id>` |
| MR diff 拉取失败 | 提示网页查看 diff |

## 已验证的 API 契约（维护备忘）

- 列表分页被服务端钳到 **20/页**（`pageSize` 传 100 也回 20），必须按 20 翻页。
- MR 列表用 `state`（字符串），详情用 `status`；时间：列表 ISO 字符串（`updatedAt`），详情 `createTime/updateTime`。
- MR 网页链接：详情 `detailUrl`（`webUrl` 是仓库首页）。
- 评论：`comment_type` 仅 `GLOBAL_COMMENT` / `INLINE_COMMENT`，必须显式 `resolved` 布尔（根评论必填，回复可省）。行内评论需 `file_path`（无前导 `/`）+ `line_number` + `patchset_biz_id`/`to_patchset_biz_id`（最新 `MERGE_SOURCE`）+ `from_patchset_biz_id`（`MERGE_TARGET` Base），版本 id 取 `GET .../changeRequests/{localId}/diffs/patches`；新 API 无评论列表/更新接口，回复用 `parent_comment_biz_id`。
- 合并：`merge_type` 为 kebab-case（`ff-only`/`no-fast-forward`/`squash`/`rebase`），仓库设置决定可用集合（FF-only 仓库传其他值报 403 策略拒绝）；缺省自动预读仓库能力选型，**预读失败不猜默认**（T2 fail-closed），要求显式 `--type` 或转网页。
- 工作项：PUT 路径用 **hex id**（`serialNumber` 需反查）；`status` 是 `{name, id}` 对象；**状态机单向**（如 已修复→待确认 400 非法，改错可能回不去）；写后立即读 `workitems:search` 有索引延迟，回读用详情 GET。
- 组织仓库列表无 `defaultBranch` 字段；建 MR 的目标分支用 `git symbolic-ref origin/HEAD` 推导，失败兜底 `master`。

## 已知限制

- MR/仓库列表深分页窗口：MR 最多 10 页（200 条）、仓库 15 页（300 条）。
- 工作项只在默认 space（`302fbeb6bcbbcc2231f90c4307`，可用 `--space`/`CODEUP_SPACE` 覆盖）。
- 面板上下文：点开面板时读一次；终端下拉 **4 秒静默轮询 + 聚焦时自动重读**（新开终端无需重载面板），刷新按钮常开；数据都在终端里看。
- Orca「任务」模块无法由插件贡献：宿主 `TaskProvider` 是封闭联合（github/gitlab/linear/jira），manifest `contributes` 无 tasks 类型，v1 无对应 API —— Codeup 入口 = 侧栏面板 + ⌘J 四命令（自动认领走 `codeup claim`：面板「认领工作项…」按钮 / ⌘J「认领工作项」/ 终端直用）。
- `--diff` 需要在对应仓库的本地 clone 里执行。
- 开发模式编辑传播（2026-09-29 实证修正）：dev 目录已注册在 设置 → 插件 → 开发，运行时直接执行 dev 目录代码；宿主 `PluginDevWatcher` 对 dev 目录任何文件事件 300ms 防抖后自动触发与「刷新」按钮相同的 `pluginService.refresh()` —— **内容编辑即时生效，无需手动刷新**。consent 指纹只由 capabilities 与 main 构成（本插件无 keybindings/vmRecipes/agents 贡献，内容不参与指纹），仅当增删能力或增删 main 时才需重新授权；`plugins/dreambt.codeup/<hash>/` 的 staged 安装目录在 dev 轨下是休眠残迹，无需重新 stage。

## 升级路径

当前「面板控制台 + 终端数据视图」是 Orca pluginApi v1 约束下的形态（面板无数据通道）。若 Orca 未来开放以下任一能力，可升级为面板内数据渲染：

1. 面板可读 storage / worker→panel 主动推送 → 表格进面板；
2. secrets API → token 由宿主保管，摆脱终端环境变量依赖。

届时 CLI 保留为终端直用工具，面板换数据源即可。

## 验证记录（2026-09-29）

- 五类写端点真写全通（wop-java-showcase MR !2：建→评→审→并，master `68bf7a5`→`113a276`，测试分支已删、仓库可重新归档）。
- 工作项流转真写：KFPT-206 待确认→已修复（PUT 204 + 详情回读确认）；回退被状态机拒绝，属 API 单向性。
- 分页修复后全量：300 仓库、200 MR（均触及页上限）。
- 复盘：真写合并会真实推进目标分支且不可回退（本次为 showcase 仓库 + ff-only 快进，提交消息自明，保留不回滚）。今后重跑真写验证请用「一次性源分支 + 一次性目标分支」（建两个临时分支 → MR → 评论 → 评审 → 合并 → 双删），目标分支零残留、不惊动观察者。
- 面板 380px 布局实测（iframe 强制宽度 + DOM 溢出审计）：零横向溢出（DOCW=380 OVER=[]）；T2 弹层与 diff 预览按钮完整可读；终端下拉 label「终端 N · <id>」与选中保持经 mock 桥截图验证，4 秒轮询拾取新开终端（OPTIONS 3→4）经虚拟时钟验证。MR 富详情（!39）与工作项详情（KFPT-206）CLI 真调通过；renderDiff 离线 11 断言全过。
- 认领命令（v0.3.0，2026-09-29）：`GET /oapi/v1/platform/user` 活体验证（返回 hex id + name，无 displayName）；browse 模式真调 Projex 搜索（默认空间近 30 条无未指派项，空列表为有效结果）；面板「认领工作项…」弹层经 headless Chrome mock 桥 harness 端到端通过（SENT=OK：命令串含 `codeup claim KFPT-208`，TERMS=1，弹层点击后复位，OVER=[]；380px 无横向溢出由 `.row` flex-wrap + 按钮 `min-width:min-content` 结构性保证）。真写认领待首个目标后补记。
