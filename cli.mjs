#!/usr/bin/env node
// codeup CLI — dreambt.codeup Orca 插件的数据面。
// 纯 Node ≥18、零依赖；由 worker 部署的 ~/.orca-codeup/bin/codeup 包装脚本
// 以 ELECTRON_RUN_AS_NODE=1 的 Orca 二进制启动，也可直接 node cli.mjs 使用。
//
// 认证：x-yunxiao-token: $YUNXIAO_ACCESS_TOKEN（终端用）；`codeup auth` 把它落盘
// ~/.orca-codeup/token（0600）供插件 worker 后台只读——面板后台执行的数据通道（ADR-0001 D2）。
// 域：中心版 https://openapi-rdc.aliyuncs.com（可用 CODEUP_API_BASE 覆盖做测试）。
// 降级：任何写操作 4xx → 打印错误 + 建议转网页（codeup open mr <id>）。

import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TOKEN_PATH = join(homedir(), '.orca-codeup', 'token')

const DEFAULT_ORG = '610b3c9d86508f8da8b08436'
const DEFAULT_SPACE = '302fbeb6bcbbcc2231f90c4307'
const BASE = process.env.CODEUP_API_BASE || 'https://openapi-rdc.aliyuncs.com'
const ORG = process.env.CODEUP_ORG || DEFAULT_ORG
const SPACE = process.env.CODEUP_SPACE || DEFAULT_SPACE
const TOKEN = process.env.YUNXIAO_ACCESS_TOKEN

const OPEN_STATUSES = ['UNDER_DEV', 'UNDER_REVIEW', 'TO_BE_MERGED']
const MR_STATUS_ZH = {
  UNDER_DEV: '开发中',
  UNDER_REVIEW: '评审中',
  TO_BE_MERGED: '待合并',
  CLOSED: '已关闭',
  MERGED: '已合并'
}

const E = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', cyan: '\x1b[36m'
}
const tty = process.stdout.isTTY
const c = (code, s) => (tty ? code + s + E.reset : String(s))

class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

function requireToken() {
  if (!TOKEN) {
    console.error('✗ 环境变量 YUNXIAO_ACCESS_TOKEN 未设置')
    console.error('  → 在 ~/.zshrc 里 export YUNXIAO_ACCESS_TOKEN=<个人访问令牌> 后重开终端')
    process.exit(1)
  }
}

// ADR-0001 D2：终端一次性 auth → token 落盘 0600，worker 后台执行只读此文件（面板永不接触）。
async function cmdAuth() {
  if (!TOKEN) {
    console.error('✗ 环境变量 YUNXIAO_ACCESS_TOKEN 未设置')
    console.error('  → 在 ~/.zshrc 里 export YUNXIAO_ACCESS_TOKEN=<个人访问令牌> 后重开终端再跑 codeup auth')
    process.exit(1)
  }
  await mkdir(join(homedir(), '.orca-codeup'), { recursive: true })
  await writeFile(TOKEN_PATH, TOKEN, { mode: 0o600 })
  console.log('✓ token 已写入 ~/.orca-codeup/token（0600，worker 只读；面板后台执行已就绪）')
}

async function api(method, path, body) {
  requireToken()
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-yunxiao-token': TOKEN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!res.ok) {
    const d = (data && typeof data === 'object') || {}
    const msg =
      d.errorDescription || d.errorMessage || d.message || d.errorMsg || text.slice(0, 200) || res.statusText
    throw new ApiError(res.status, d.errorCode || '', `HTTP ${res.status} ${msg}`)
  }
  return data
}

const asList = (d) =>
  Array.isArray(d) ? d : (d?.items ?? d?.result ?? d?.data ?? d?.records ?? d?.list ?? [])

const pick = (obj, ...keys) => {
  for (const k of keys) {
    const v = obj?.[k]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return undefined
}

// ---------- 终端渲染 ----------

function vw(s) {
  let w = 0
  for (const ch of String(s)) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1
  return w
}
function pad(s, n) {
  s = String(s)
  const w = vw(s)
  return s + ' '.repeat(Math.max(0, n - w))
}
function trunc(s, n) {
  s = String(s ?? '')
  if (vw(s) <= n) return s
  let out = '', w = 0
  for (const ch of s) {
    const cw = ch.codePointAt(0) > 0x2e7f ? 2 : 1
    if (w + cw > n - 1) break
    out += ch
    w += cw
  }
  return out + '…'
}
function table(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.min(60, Math.max(vw(h), ...rows.map((r) => vw(String(r[i] ?? '')))))
  )
  const line = (cells) =>
    cells.map((cell, i) => trunc(pad(String(cell ?? ''), widths[i] + 1))).join('')
  console.log(c(E.dim, line(headers)))
  for (const row of rows) console.log(line(row))
}
function timeMs(v) {
  if (v === undefined || v === null || v === '') return 0
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) return n
  const t = Date.parse(String(v))
  return Number.isNaN(t) ? 0 : t
}
function fmtTime(v) {
  if (!v) return '-'
  const d = new Date(timeMs(v))
  if (Number.isNaN(d.getTime())) return String(v)
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const mrStatusLabel = (s) => MR_STATUS_ZH[s] || s || '-'
const mrStatusColor = (s) =>
  s === 'MERGED' ? E.green : s === 'CLOSED' ? E.dim : s === 'TO_BE_MERGED' ? E.cyan : s === 'UNDER_REVIEW' ? E.yellow : E.blue
const CONFLICT_ZH = { NO_CONFLICT: '无冲突', CONFLICT: '⚠ 有冲突', UNKNOWN: '冲突未知' }
function printBlock(s, width = 78) {
  let line = '  '
  for (const w of String(s).split(/\s+/)) {
    if (!w) continue
    if (vw(line + w) > width) { console.log(line.trimEnd()); line = '  ' }
    line += w + ' '
  }
  if (line.trim()) console.log(line.trimEnd())
}
function htmlToText(h) {
  return String(h)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function wiDescription(w) {
  const d = pick(w, 'description')
  if (!d) return ''
  let v = d
  if (typeof v === 'string') {
    const s = v.trim()
    if (s.startsWith('{') || s.startsWith('[')) {
      try { v = JSON.parse(s) } catch {}
    }
  }
  if (typeof v === 'string') return htmlToText(v)
  return htmlToText(pick(v, 'htmlValue', 'value', 'rawValue') || '')
}

// ---------- git ----------

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}
function cwdRepoSuffix() {
  const url = git(['remote', 'get-url', 'origin'], process.cwd())
  if (!url) return null
  const m = url.match(/codeup\.aliyun\.com[/:](.+?)(?:\.git)?$/)
  return m ? m[1] : null
}

// ---------- 仓库解析 ----------

let reposCache = null
async function listRepos() {
  if (reposCache) return reposCache
  const all = []
  // 服务端把 pageSize 钳到 20/页：按 20 翻到底，上限 15 页
  for (let page = 1; page <= 15; page++) {
    const d = await api('GET', `/oapi/v1/codeup/organizations/${ORG}/repositories?pageSize=20&page=${page}`)
    const items = asList(d)
    all.push(...items)
    if (items.length < 20) break
  }
  reposCache = all
  return all
}
async function resolveRepo(spec) {
  // digit 直接当 repo id 用：省掉全量仓库列表（15 页分页）拉取，写操作快 ~4s
  if (spec !== undefined && spec !== null && spec !== '' && /^\d+$/.test(spec)) {
    return { id: Number(spec), pathWithNamespace: `id:${spec}` }
  }
  const pathOf = (r) => pick(r, 'pathWithNamespace', 'path_with_namespace', 'fullPath') || ''
  const repos = await listRepos()
  if (spec === undefined || spec === null || spec === '') {
    const suffix = cwdRepoSuffix()
    if (!suffix) {
      throw new Error('当前目录不是 Codeup 仓库（读不到 origin 远端）；请用 --repo <id|路径> 指定')
    }
    const hits = repos.filter((r) => pathOf(r) === suffix || pathOf(r).endsWith('/' + suffix))
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) throw new Error(`--repo 歧义（${hits.length} 个匹配），请用数字 id：\n${hits.map((h) => `  ${h.id}  ${pathOf(h)}`).join('\n')}`)
    throw new Error(`远端 ${suffix} 不在组织仓库列表里；codeup repos 查看`)
  }
  const hits = repos.filter((r) => pathOf(r) === spec || pathOf(r).endsWith('/' + spec) || pathOf(r).endsWith('/' + spec + '.git'))
  if (hits.length === 1) return hits[0]
  if (hits.length > 0) throw new Error(`--repo 歧义（${hits.length} 个匹配），请用数字 id`)
  throw new Error(`找不到仓库 ${spec}；codeup repos 查看组织仓库列表`)
}

// ---------- MR ----------

const mrLocalId = (m) => pick(m, 'localId', 'mrLocalId', 'changeRequestId', 'id')
const mrProjectId = (m) => pick(m, 'projectId', 'repositoryId', 'repoId', 'project_id')
const mrStatus = (m) => {
  const s = pick(m, 'state', 'status')
  if (typeof s === 'string') return s
  if (s && typeof s === 'object') return pick(s, 'enName', 'name', 'identifier', 'statusName') || '-'
  return '-'
}
const mrAuthor = (m) => {
  const a = pick(m, 'authorInfo', 'author', 'creator')
  if (!a) return '-'
  if (typeof a === 'string') return a
  return pick(a, 'name', 'displayName', 'username') || '-'
}
const mrUpdated = (m) => timeMs(pick(m, 'updatedAt', 'updateTime', 'gmtModified', 'gmtCreate', 'createTime'))
const mrWebUrl = (m) => pick(m, 'detailUrl', 'webUrl', 'web_url', 'url')
const mrRepoShort = (m) => {
  const full = pick(m, 'nameWithNamespace', 'pathWithNamespace') || ''
  const parts = String(full).split('/').map((s) => s.trim()).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : '-'
}
const mrSignals = (m) => {
  const out = []
  if (pick(m, 'conflictCheckStatus') === 'CONFLICT') out.push('⚠冲突')
  const unresolved = pick(m, 'unResolvedCommentCount')
  if (typeof unresolved === 'number' && unresolved > 0) out.push(`💬${unresolved}`)
  const bucket = pick(m, 'changeSizeBucket')
  if (bucket) out.push(String(bucket))
  if (pick(m, 'workInProgress')) out.push('WIP')
  return out.join('·')
}


async function fetchMrs({ page = 1, pageSize = 20 } = {}) {
  const d = await api(
    'GET',
    `/oapi/v1/codeup/organizations/${ORG}/changeRequests?page=${page}&pageSize=${pageSize}`
  )
  return asList(d)
}

async function cmdRepos() {
  const repos = await listRepos()
  table(
    ['ID', '路径', '归档'],
    repos.map((r) => [r.id, pick(r, 'pathWithNamespace', 'path_with_namespace', 'fullPath') || '-', r.archived ? '已归档' : ''])
  )
  console.log(c(E.dim, `共 ${repos.length} 个仓库`))
}

async function cmdMrs(flags) {
  let items = []
  for (let page = 1; page <= 10; page++) {
    const part = await fetchMrs({ page, pageSize: 20 })
    items.push(...part)
    if (part.length < 20) break
  }
  if (flags.repo) {
    const repo = await resolveRepo(flags.repo)
    items = items.filter((m) => String(mrProjectId(m)) === String(repo.id))
  } else {
    // 后台执行默认收敛到 cwd 对应仓库：面板「MR 列表」预期是当前仓库，不是全组织
    const suffix = cwdRepoSuffix()
    if (suffix) {
      const hit = items.find((m) => {
        const p = String(pick(m, 'targetProjectPathWithNamespace', 'target_project_path_with_namespace') || '')
        return p === suffix || p.endsWith('/' + suffix)
      })
      if (hit) items = items.filter((m) => String(mrProjectId(m)) === String(mrProjectId(hit)))
    }
  }
  const open = items.filter((m) => OPEN_STATUSES.includes(mrStatus(m)))
  const shown = flags.all ? items : open
  shown.sort((a, b) => mrUpdated(b) - mrUpdated(a))
  const rows = shown.slice(0, 50).map((m) => [
    `!${mrLocalId(m)}`,
    mrStatusLabel(mrStatus(m)),
    pick(m, 'title', 'name') || '-',
    mrRepoShort(m),
    `${pick(m, 'sourceBranch', 'fromBranch') || '-'}→${pick(m, 'targetBranch', 'toBranch') || '-'}`,
    mrAuthor(m),
    mrSignals(m),
    fmtTime(mrUpdated(m))
  ])
  // --json：{headers, rows} 与表格同源，面板（worker cli.run）直接渲染
  if (flags.json) {
    const note = flags.repo ? undefined
      : (cwdRepoSuffix() ? `已按当前目录仓库过滤（--repo 可覆盖）`
        : '当前目录读不出 Codeup 仓库，展示全组织 MR（--repo 可指定）')
    console.log(JSON.stringify({ headers: ['#', '状态', '标题', '仓库', '源→目标', '作者', '信号', '更新'], rows, note }))
    return
  }
  table(['#', '状态', '标题', '仓库', '源→目标', '作者', '信号', '更新'], rows)
  console.log(c(E.dim, `open ${open.length} / 总 ${items.length} 条（--all 看全部）· 信号：⚠冲突 · 💬未解决评论数 · XS-XL变更规模 · WIP · codeup mr <id> [--repo R] 看详情`))
}

async function cmdMr(localId, flags) {
  const repo = await resolveRepo(flags.repo)
  const d = await api(
    'GET',
    `/oapi/v1/codeup/organizations/${ORG}/repositories/${repo.id}/changeRequests/${localId}`
  )
  const m = (d && typeof d === 'object' && !Array.isArray(d)) ? d : (asList(d)[0] || {})
  if (flags.json) {
    console.log(JSON.stringify(m, null, 2))
    return
  }
  const repoPath = String(
    pick(m, 'targetProjectPathWithNamespace', 'target_project_path_with_namespace') ||
    pick(repo, 'pathWithNamespace', 'path_with_namespace') || ''
  ).replace(new RegExp(`^${ORG}/`), '')
  console.log(c(E.bold, `!${mrLocalId(m)}  ${pick(m, 'title', 'name') || '-'}`))
  console.log(`  状态    ${c(mrStatusColor(mrStatus(m)), mrStatusLabel(mrStatus(m)))}   仓库 ${repoPath}`)
  console.log(`  分支    ${pick(m, 'sourceBranch', 'fromBranch') || '-'} → ${pick(m, 'targetBranch', 'toBranch') || '-'}`)
  console.log(`  作者    ${mrAuthor(m)}   更新 ${fmtTime(mrUpdated(m))}`)
  const bucket = pick(m, 'changeSizeBucket')
  const ahead = pick(m, 'ahead')
  const conflict = pick(m, 'conflictCheckStatus')
  const size = [
    bucket && `规模 ${bucket}`,
    ahead !== undefined && ahead !== null && `ahead ${ahead}/behind ${pick(m, 'behind') ?? 0}`,
    conflict && (CONFLICT_ZH[conflict] || conflict)
  ].filter(Boolean).join(' · ')
  if (size) console.log(`  变更    ${size}`)
  const gate = pick(m, 'allRequirementsPass')
  if (gate === true || gate === false) {
    const failed = ((m && m.checkList && m.checkList.requirementRuleItems) || [])
      .filter((r) => !r.pass).map((r) => r.itemType)
    console.log(`  门槛    ${gate ? c(E.green, '✓ 合并要求全部通过') : c(E.red, `✗ 未通过：${failed.join(', ') || '见网页'}`)}`)
  }
  const reviewers = Array.isArray(m && m.reviewers) ? m.reviewers : []
  if (reviewers.length) {
    const rv = reviewers.map((r) => {
      const op = r && r.reviewOpinionStatus
      const mark = op === 'PASS' ? c(E.green, '✓') : op === 'REJECTED' ? c(E.red, '✗') : '…'
      return `${pick(r, 'name') || '-'} ${mark}`
    }).join(' · ')
    console.log(`  评审    ${rv}`)
  }
  const total = pick(m, 'totalCommentCount')
  if (total !== undefined && total !== null) {
    console.log(`  评论    ${total} 条（未解决 ${pick(m, 'unResolvedCommentCount') ?? 0}）`)
  }
  const desc = pick(m, 'description', 'desc')
  if (desc) {
    console.log(c(E.dim, '  —— 描述 ——'))
    printBlock(trunc(String(desc).replace(/\s+/g, ' ').trim(), 600))
  }
  const url = mrWebUrl(m)
  if (url) console.log(`  链接    ${url}  （codeup open mr ${mrLocalId(m)}${flags.repo ? ' --repo ' + flags.repo : ''}）`)
  if (flags.diff) await printMrDiff(m, repo)
}

const DIFF_HEADER_RE = /^(diff --git |index |--- |\+\+\+ |new file|deleted file|old mode|new mode|similarity |rename |copy |Binary files|GIT binary patch)/
const colorDiffLine = (line) =>
  line.startsWith('+++') || line.startsWith('---') ? c(E.dim, line)
    : line.startsWith('+') ? c(E.green, line)
    : line.startsWith('-') ? c(E.red, line)
    : line.startsWith('@@') ? c(E.cyan, line)
    : line

// 在终端里渲染 base..tip 的完整变更视图：commits → 逐文件 +/− 统计 → 补丁正文
// （每文件/总量封顶，防大 MR 刷屏）。导出供离线验证；printMrDiff 是它的 MR 封装。
export function renderDiff(base, tip, dir, label) {
  const commitLines = String(git(['log', '--oneline', '--no-decorate', `${base}..${tip}`], dir) || '')
    .split('\n').filter(Boolean)
  console.log(c(E.dim, `  —— commits（${commitLines.length} 个${label ? '，' + label : ''}）——`))
  for (const line of commitLines.slice(0, 30)) console.log('  ' + line)
  if (commitLines.length > 30) console.log(c(E.dim, `  …还有 ${commitLines.length - 30} 个`))

  const numstat = String(git(['diff', '--numstat', `${base}...${tip}`], dir) || '')
  const files = numstat.split('\n').filter(Boolean).map((line) => {
    const [a, d, ...path] = line.split('\t')
    return { a: /^\d+$/.test(a) ? Number(a) : null, d: /^\d+$/.test(d) ? Number(d) : null, path: path.join('\t') }
  })
  if (!files.length) {
    console.log(c(E.yellow, '  变更为空'))
    return
  }
  const totalAdd = files.reduce((s, f) => s + (f.a || 0), 0)
  const totalDel = files.reduce((s, f) => s + (f.d || 0), 0)
  console.log(c(E.dim, `  —— 文件（${files.length} 个，合计 +${totalAdd}/-${totalDel}）——`))
  for (const f of files.slice(0, 40)) {
    const plain = f.a === null ? '二进制' : `+${f.a} -${f.d}`
    const cell = f.a === null
      ? pad(plain, 15)
      : c(E.green, '+' + f.a) + ' ' + c(E.red, '-' + f.d) + ' '.repeat(Math.max(1, 14 - plain.length))
    console.log(`  ${cell}${f.path}`)
  }
  if (files.length > 40) console.log(c(E.dim, `  …还有 ${files.length - 40} 个文件`))

  const patch = String(git(['diff', '--unified=3', '--no-color', `${base}...${tip}`], dir) || '')
  const chunks = []
  let cur = null
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) { cur = []; chunks.push(cur) }
    if (cur) cur.push(line)
  }
  const FILE_CAP = 60
  const TOTAL_CAP = 300
  let shown = 0
  let omittedFiles = 0
  console.log(c(E.dim, `  —— 补丁（每文件 ≤${FILE_CAP} 行，总 ≤${TOTAL_CAP} 行）——`))
  for (const chunk of chunks) {
    if (shown >= TOTAL_CAP) { omittedFiles++; continue }
    let content = 0
    let cut = false
    for (const line of chunk) {
      if (DIFF_HEADER_RE.test(line)) { console.log('  ' + colorDiffLine(line)); continue }
      content++
      if (content > FILE_CAP || shown >= TOTAL_CAP) { cut = true; break }
      shown++
      console.log('  ' + colorDiffLine(line))
    }
    if (cut) console.log(c(E.dim, '  …（本文件截断）'))
  }
  if (omittedFiles) console.log(c(E.yellow, `  …${omittedFiles} 个文件的补丁未显示（行数上限）；完整版：git diff ${base}...${tip}`))
}

async function printMrDiff(m, repo) {
  const localId = mrLocalId(m)
  const dir = process.cwd()
  const remote = git(['remote', 'get-url', 'origin'], dir)
  const suffix = cwdRepoSuffix()
  const repoPath = pick(repo, 'pathWithNamespace', 'path_with_namespace') || ''
  if (!remote || !suffix || !repoPath.endsWith('/' + suffix)) {
    console.log(c(E.yellow, '  --diff 需要在对应仓库目录里执行（本地 clone 的 refs/changes 协议免 API）'))
    return
  }
  const ref = `refs/changes/${localId}/head`
  const tmp = `refs/orca-codeup/mr-${localId}`
  const fetched = git(['fetch', '-q', 'origin', `${ref}:${tmp}`], dir)
  if (fetched === null) {
    console.log(c(E.yellow, `  git fetch ${ref} 失败 → 建议网页看 diff`))
    return
  }
  const target = pick(m, 'targetBranch', 'toBranch')
  const base = git(['rev-parse', '--verify', `-q`, `origin/${target}`], dir) || git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${target}`], dir)
  if (!base) {
    console.log(c(E.yellow, `  本地没有 origin/${target}，先 git fetch origin`))
    return
  }
  renderDiff(base, tmp, dir, `${target}..MR`)
}

// ---------- 工作项 ----------

const WI_CATEGORIES = { req: 'Req', task: 'Task', bug: 'Bug', defect: 'Bug' }

async function searchWorkitems(category, spaceId, page = 1, perPage = 30) {
  const d = await api('POST', `/oapi/v1/projex/organizations/${ORG}/workitems:search`, {
    category,
    spaceId,
    page,
    perPage
  })
  return asList(d)
}

async function cmdWorkitems(flags) {
  const space = flags.space || SPACE
  const cats = flags.category
    ? [WI_CATEGORIES[String(flags.category).toLowerCase()] || flags.category]
    : ['Req', 'Task', 'Bug']
  const items = []
  const failed = []
  for (const cat of cats) {
    try {
      items.push(...(await searchWorkitems(cat, space)))
    } catch (error) {
      failed.push(`${cat}: ${error.message}`)
    }
  }
  // D4 最小看板：类别徽标 + 当前分支关联（分支名含 serialNumber 时标 ⚑）
  const branch = typeof process.env.CODEUP_BRANCH === 'string' ? process.env.CODEUP_BRANCH : null
  const catOf = (w) => String(pick(w, 'category') || (String(pick(w, 'serialNumber') || '').split('-')[0] || '?'))
  const linked = (w) => {
    const serial = String(pick(w, 'serialNumber') || '')
    return branch && serial && branch.toUpperCase().includes(serial) ? '⚑' : ''
  }
  const rows = items.map((w) => [
    linked(w) + catOf(w),
    pick(w, 'serialNumber', 'id') || '-',
    pick(w, 'subject', 'title') || '-',
    wiStatusName(w),
    wiAssignee(w),
    fmtTime(pick(w, 'gmtModified', 'gmtCreate'))
  ])
  // --json：{headers, rows} 与表格同源，面板（worker cli.run）直接渲染
  if (flags.json) {
    console.log(JSON.stringify({ headers: ['类别', '编号', '标题', '状态', '负责人', '更新'], rows, warnings: failed }))
    return
  }
  table(['类别', '编号', '标题', '状态', '负责人', '更新'], rows)
  const note = `共 ${items.length} 条${flags.category ? '' : '（需求+任务+缺陷）'} · codeup transition <编号> --status <状态id> 流转`
  console.log(c(E.dim, note))
  for (const f of failed) console.log(c(E.yellow, `⚠ ${f}`))
}
const wiStatusName = (w) => {
  const s = w?.status
  if (!s) return '-'
  if (typeof s === 'string') return s
  return pick(s, 'name', 'displayName', 'zhName') || pick(s, 'identifier', 'id') || '-'
}
const wiStatusId = (w) => {
  const s = w?.status
  if (!s) return null
  if (typeof s === 'string') return s
  return pick(s, 'identifier', 'id') || null
}
const wiAssignee = (w) => {
  const a = pick(w, 'assignedTo', 'assignee', 'owner')
  if (!a) return '-'
  if (typeof a === 'string') return a
  return pick(a, 'name', 'displayName') || '-'
}

async function findWorkitemId(serial, spaceId) {
  for (const cat of ['Req', 'Task', 'Bug']) {
    try {
      for (let page = 1; page <= 5; page++) {
        const ws = await searchWorkitems(cat, spaceId || SPACE, page, 20)
        const hit = ws.find((w) => pick(w, 'serialNumber') === serial)
        if (hit) return pick(hit, 'id')
        if (ws.length < 20) break
      }
    } catch {}
  }
  return null
}

// 状态名 → id：无状态列表 API（MCP 亦无），只能扫现有工作项反查。
// 传数字串直接透传。未命中返回 null，由调用方决定报错还是降级。
async function resolveStatusId(name, spaceId) {
  if (/^\d+$/.test(name)) return name
  // payload 的 status.id 是字符串数字（如 "28"）
  const found = new Map()
  for (const cat of ['Req', 'Task', 'Bug']) {
    try {
      for (let page = 1; page <= 5; page++) {
        const ws = await searchWorkitems(cat, spaceId || SPACE, page, 20)
        for (const w of ws) if (wiStatusName(w) === name) found.set(wiStatusName(w), wiStatusId(w))
        if (ws.length < 20) break
      }
    } catch {}
  }
  return found.get(name) || null
}

async function cmdTransition(id, flags) {
  if (!flags.status) {
    console.error('✗ 需要 --status <状态id|状态名>')
    process.exit(1)
  }
  const statusId = await resolveStatusId(flags.status, flags.space)
  if (!statusId) {
    console.error(`✗ 状态名 “${flags.status}” 未命中任何工作项的当前状态；请直接传状态标识符`)
    process.exit(1)
  }
  // API 路径要 hex 工作项 id；用户输入通常是 serialNumber（如 KFPT-196）
  const inputId = id
  if (!/^[0-9a-f]{16,}$/i.test(id)) {
    const wid = await findWorkitemId(id, flags.space)
    if (!wid) {
      console.error(`✗ 没找到编号 ${id} 的工作项；codeup workitems 核对`)
      process.exit(1)
    }
    id = wid
  }
  await api('PUT', `/oapi/v1/projex/organizations/${ORG}/workitems/${id}`, { status: statusId })
  // 回读用详情接口：搜索索引有延迟，立即读 search 会拿到旧状态
  const after = await api('GET', `/oapi/v1/projex/organizations/${ORG}/workitems/${id}`)
  console.log(c(E.green, `✓ 工作项 ${pick(after, 'serialNumber') || inputId} 状态已更新为 ${after?.status?.name ?? flags.status}（${statusId}）`))
}

async function cmdWorkitem(id, flags) {
  if (!id) {
    console.error('✗ 用法：codeup workitem <serialNumber|hexId> [--space S] [--json]')
    process.exit(1)
  }
  if (!/^[0-9a-f]{16,}$/i.test(id)) {
    const hex = await findWorkitemId(id, flags.space)
    if (!hex) {
      console.error(`✗ 没找到编号 ${id} 的工作项；codeup workitems 核对`)
      process.exit(1)
    }
    id = hex
  }
  const w = await api('GET', `/oapi/v1/projex/organizations/${ORG}/workitems/${id}`)
  if (flags.json) {
    console.log(JSON.stringify(w, null, 2))
    return
  }
  console.log(c(E.bold, `${pick(w, 'serialNumber') || '-'}  ${pick(w, 'subject', 'title') || '-'}`))
  const type = pick(w && w.workitemType, 'name') || pick(w, 'categoryId') || '-'
  const space = pick(w && w.space, 'name') || '-'
  const sprint = pick(w && w.sprint, 'name')
  console.log(`  类型    ${type} · 空间 ${space}${sprint ? ' · 迭代 ' + sprint : ''}`)
  console.log(`  状态    ${wiStatusName(w)}   负责人 ${wiAssignee(w)}`)
  const creator = pick(w && w.creator, 'name')
  const verifier = pick(w && w.verifier, 'name')
  console.log(`  人员    创建 ${creator || '-'} · 验证 ${verifier || '-'}   更新 ${fmtTime(pick(w, 'gmtModified', 'updateStatusAt'))} · 创建 ${fmtTime(pick(w, 'gmtCreate'))}`)
  const desc = wiDescription(w)
  if (desc) {
    console.log(c(E.dim, '  —— 描述 ——'))
    for (const line of trunc(desc, 900).split('\n').slice(0, 20)) console.log('  ' + trunc(line, 90))
  }
  console.log(c(E.dim, `  流转：codeup transition ${pick(w, 'serialNumber') || '<编号>'} --status <id|名>`))
}

// 认领：指派给自己 + 流转「处理中」。幂等（已指派/已在目标态自动跳过）。
// 无编号 = 浏览模式：默认空间未指派的需求/缺陷前 10 条。
async function cmdClaim(id, flags) {
  const space = flags.space || SPACE
  if (!id) {
    const rows = []
    const failed = []
    for (const cat of ['Req', 'Bug']) {
      try {
        const ws = await searchWorkitems(cat, space, 1, 30)
        for (const w of ws) {
          if (rows.length >= 10) break
          if (wiAssignee(w) !== '-') continue
          rows.push([
            pick(w, 'serialNumber', 'id') || '-',
            pick(w, 'subject', 'title') || '-',
            wiStatusName(w),
            fmtTime(pick(w, 'gmtModified', 'gmtCreate'))
          ])
        }
      } catch (error) { failed.push(`${cat}: ${error.message}`) }
    }
    // --json：{headers, rows} 与表格同源，面板（worker cli.run）直接渲染
    if (flags.json) { console.log(JSON.stringify({ headers: ['编号', '标题', '状态', '更新'], rows, warnings: failed })); return }
    table(['编号', '标题', '状态', '更新'], rows)
    console.log(c(E.dim, rows.length ? '未指派的需求/缺陷（每类最近 30 条内） · codeup claim <编号> 认领' : '最近 30 条内没有未指派的需求/缺陷'))
    for (const f of failed) console.log(c(E.yellow, `⚠ ${f}`))
    return
  }
  // 解析 serialNumber（如 KFPT-196）→ hex 工作项 id
  const inputId = id
  if (!/^[0-9a-f]{16,}$/i.test(id)) {
    const wid = await findWorkitemId(id, flags.space)
    if (!wid) {
      console.error(`✗ 没找到编号 ${id} 的工作项；codeup workitems 核对`)
      process.exit(1)
    }
    id = wid
  }
  const detailUrl = `/oapi/v1/projex/organizations/${ORG}/workitems/${id}`
  let w = await api('GET', detailUrl)
  // 认领 = 指派给自己：PUT 扁平 body（MCP updateWorkItemFunc 同款，assignedTo 传 userId）
  const me = await api('GET', '/oapi/v1/platform/user')
  const meId = pick(me, 'id')
  if (!meId) {
    console.error('✗ /oapi/v1/platform/user 未返回用户 id，无法指派；检查 token 是否个人访问令牌')
    process.exit(1)
  }
  const meName = pick(me, 'name', 'displayName') || String(meId)
  const serial = pick(w, 'serialNumber') || inputId
  const a = pick(w, 'assignedTo', 'assignee', 'owner')
  const assignedId = a ? (typeof a === 'string' ? a : pick(a, 'id')) : null
  const steps = []
  if (assignedId === meId) {
    steps.push(`负责人已是 ${meName}，跳过指派`)
  } else {
    await api('PUT', detailUrl, { assignedTo: meId })
    steps.push(`已指派给 ${meName}`)
  }
  const target = flags.status || '处理中'
  if (wiStatusName(w) === target) {
    steps.push(`状态已是 ${target}，跳过流转`)
  } else {
    const statusId = await resolveStatusId(target, flags.space)
    if (!statusId) {
      console.error(c(E.yellow, `⚠ 状态 “${target}” 未命中现有工作项状态，跳过流转；指派已完成，手动流转：codeup transition ${serial} --status <id|名>`))
    } else {
      try {
        await api('PUT', detailUrl, { status: statusId })
        steps.push(`状态已流转为 ${target}（${statusId}）`)
      } catch (error) {
        console.error(c(E.yellow, `⚠ 流转失败（${error.message}）；指派已完成。状态机单向，先 codeup workitem ${serial} 看当前状态`))
      }
    }
  }
  // 回读走详情接口（搜索索引有延迟）
  w = await api('GET', detailUrl)
  if (flags.json) { console.log(JSON.stringify({ note: `✓ 已认领 ${serial}  ${pick(w, 'subject', 'title') || ''}`, steps, 状态: wiStatusName(w), 负责人: wiAssignee(w) })); return }
  console.log(c(E.green, `✓ 已认领 ${serial}  ${pick(w, 'subject', 'title') || ''}`))
  for (const s of steps) console.log(`  · ${s}`)
  console.log(`  现状    状态 ${wiStatusName(w)}   负责人 ${wiAssignee(w)}`)
  console.log(c(E.dim, `  详情 codeup workitem ${serial} · 流转 codeup transition ${serial} --status <id|名>`))
}

// ---------- 写操作 ----------

async function mrWritePath(localId, flags) {
  const repo = await resolveRepo(flags.repo)
  return {
    repo,
    url: `/oapi/v1/codeup/organizations/${ORG}/repositories/${repo.id}/changeRequests/${localId}`
  }
}
function degrade(e, hint) {
  const apiErr = e instanceof ApiError
  // SYSTEM_FORBIDDEN_ERROR 是业务策略拒绝（如“不支持该合并方式”），不是 token 问题
  const tokenish = apiErr && (e.status === 401 || (e.status === 403 && e.code !== 'SYSTEM_FORBIDDEN_ERROR'))
  console.error(c(E.red, `✗ ${e.message}`))
  if (tokenish) console.error('  → token 无权限或已过期；建议网页操作')
  if (hint) console.error(`  → 降级：${hint}`)
}

async function cmdCreateMr(flags) {
  const repo = await resolveRepo(flags.repo)
  const repoId = Number(pick(repo, 'id'))
  const source = flags.source || git(['rev-parse', '--abbrev-ref', 'HEAD'], process.cwd())
  if (!source) {
    console.error('✗ 解析不到当前分支（请在仓库目录执行，或 --source 指定）')
    process.exit(1)
  }
  const target =
    flags.target ||
    (git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], process.cwd()) || '').replace(/^origin\//, '') ||
    'master'
  const title = flags.title || `WIP: ${source} → ${target}`
  const d = await api('POST', `/oapi/v1/codeup/organizations/${ORG}/repositories/${repoId}/changeRequests`, {
    sourceBranch: source,
    sourceProjectId: repoId,
    targetBranch: target,
    targetProjectId: repoId,
    title
  })
  const m = (d && typeof d === 'object' && !Array.isArray(d)) ? (asList(d)[0] || d) : d
  const id = mrLocalId(m)
  console.log(c(E.green, `✓ MR 已创建：!${id ?? '?'}  ${title}`), c(E.dim, `（${source} → ${target}）`))
  const url = mrWebUrl(m)
  if (url) console.log(`  链接 ${url}`)
  console.log(c(E.dim, `  下一步：codeup comment ${id} --text '...' · codeup approve ${id} · codeup merge ${id}`))
}

async function cmdComment(localId, flags) {
  if (!flags.text) {
    console.error("✗ 需要 --text '评论内容'")
    process.exit(1)
  }
  const { url } = await mrWritePath(localId, flags)
  const body = { comment_type: flags.type || 'GLOBAL_COMMENT', content: flags.text, resolved: flags.resolved === 'true' }
  if (!flags.file !== !flags.line) throw new Error('行级评论需同时给 --file 与 --line')
  if (flags.file || flags.line) {
    // 行内评论必传版本 id：to=最新源版本，from=Base 版本（refs/changes 的 patches）
    const patches = await api('GET', `${url}/diffs/patches`)
    const src = patches.filter((p) => p.relatedMergeItemType === 'MERGE_SOURCE')
    const to = src[src.length - 1]
    const base = patches.find((p) => p.relatedMergeItemType === 'MERGE_TARGET')
    if (!to || !base) throw new Error('读不到 MR 版本列表，行内评论无法定位；转网页')
    Object.assign(body, {
      comment_type: 'INLINE_COMMENT',
      file_path: flags.file,
      line_number: Number(flags.line),
      patchset_biz_id: to.patchSetBizId,
      to_patchset_biz_id: to.patchSetBizId,
      from_patchset_biz_id: base.patchSetBizId
    })
  }
  await api('POST', `${url}/comments`, body)
  console.log(c(E.green, `✓ 已评论 MR !${localId}${flags.file ? `（行级 ${flags.file}:${flags.line}）` : ''}`))
}

async function cmdApprove(localId, flags) {
  const { url } = await mrWritePath(localId, flags)
  const body = { reviewAction: flags.action || 'APPROVE' }
  if (flags.note) body.content = flags.note
  await api('POST', `${url}/review`, body)
  console.log(c(E.green, `✓ 已评审通过 MR !${localId}`))
}

async function cmdMerge(localId, flags) {
  const { url, repo } = await mrWritePath(localId, flags)
  let type = flags.type
  if (type) {
    type = { MERGE: 'no-fast-forward', FF: 'ff-only', FAST_FORWARD: 'ff-only' }[String(type).toUpperCase()] || type
  } else {
    // T2 破坏性操作不猜默认：预读失败即退出，逃生门是显式 --type（该路径不走预读）
    try {
      const d = await api('GET', url)
      type = d?.supportMergeFastForwardOnly ? 'ff-only' : 'no-fast-forward'
    } catch (e) {
      console.error(`✗ 读取仓库合并策略失败（${e && e.message ? e.message : e}）；显式传 --type ff-only|no-fast-forward|squash|rebase 可跳过预读，或转网页`)
      process.exit(1)
    }
  }
  await api('POST', `${url}/merge`, { merge_type: type })
  console.log(c(E.green, `✓ MR !${localId} 已合并（${type}，${pick(repo, 'pathWithNamespace', 'path_with_namespace')}）`))
}

async function cmdOpen(kind, id, flags) {
  if (kind === 'mr') {
    const repo = await resolveRepo(flags.repo)
    const d = await api(
      'GET',
      `/oapi/v1/codeup/organizations/${ORG}/repositories/${repo.id}/changeRequests/${id}`
    )
    const m = (d && typeof d === 'object' && !Array.isArray(d)) ? d : (asList(d)[0] || {})
    const url = mrWebUrl(m)
    if (!url) {
      console.error(`✗ API 未返回 web 链接；请在 Codeup 网页打开（仓库 ${pick(repo, 'pathWithNamespace')} MR !${id}）`)
      process.exit(1)
    }
    spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
    console.log(`→ ${url}`)
    return
  }
  console.error("✗ 暂只支持 codeup open mr <id>；工作项请从 workitems 列表的编号在网页检索")
  process.exit(1)
}

async function cmdSelftest() {
  const hasToken = Boolean(TOKEN)
  console.log(`token        ${hasToken ? c(E.green, '已设置（来自 YUNXIAO_ACCESS_TOKEN）') : c(E.red, '缺失：export YUNXIAO_ACCESS_TOKEN=...')}`)
  console.log(`org          ${ORG}`)
  console.log(`space(默认)  ${SPACE}`)
  // 后台执行（cli.run）诊断：worker 把 cwd 设为当前工作区路径；origin 推不出时 MR 命令需 --repo
  console.log(`cwd          ${process.cwd()}`)
  console.log(`git origin   ${cwdRepoSuffix() || '（读不到 origin 远端；MR 命令需 --repo）'}`)
  if (!hasToken) process.exit(1)
  try {
    const d = await api('GET', `/oapi/v1/codeup/organizations/${ORG}/repositories?pageSize=1&page=1`)
    console.log(`api 连通     ${c(E.green, `OK（仓库示例 ${asList(d)[0]?.id ?? '?'}）`)}`)
  } catch (e) {
    console.log(`api 连通     ${c(E.red, e.message)}`)
    process.exit(1)
  }
}

// ---------- 参数与入口 ----------

function parseArgs(argv) {
  const flags = {}
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json' || a === '--all' || a === '--diff') {
      flags[a.slice(2)] = true
    } else if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      positionals.push(a)
    }
  }
  return { flags, positionals }
}

const USAGE = `codeup — 云效 Codeup MR / Projex 工作项 CLI（dreambt.codeup Orca 插件数据面）

用法：
  codeup selftest                                  环境自检（token/org/API 连通）
  codeup repos                                     组织仓库列表
  codeup mrs [--repo R] [--all]                  MR 列表（默认 open；--repo 支持 id 或路径后缀）
  codeup mr <id> [--repo R] [--diff] [--json]      MR 详情（评审人/规模/合并门槛）
                                                   --diff 需本地 clone（refs/changes 免 API）
  codeup workitems [--category req|task|bug]       工作项列表（需求+任务+缺陷）
           [--space S] [--json]
  codeup workitem <编号> [--space S] [--json]      工作项详情（描述/负责人/迭代）
  codeup create-mr [--repo R] [--title T]          建 MR（源=当前分支，目标=默认分支）
                  [--source B] [--target B]
  codeup comment <id> --text '...' [--repo R]      MR 评论（T1，resolved 默认 false）；--file F --line N
                  [--resolved true|false]           两者同给=行内评论，--resolved true 标已解决
  codeup approve <id> [--repo R] [--note '...']    评审通过（T2，面板有二次确认）
  codeup merge <id> [--repo R] [--type ff-only|    合并（T2，面板有二次确认；缺省按仓库
                no-fast-forward|squash|rebase]     能力自动选合并方式）
  codeup transition <编号> --status <id|名>         工作项流转（T1）
  codeup claim <编号> [--status <id|名>] [--space S]   认领工作项：指派给自己 + 流转「处理中」（T1）
  codeup claim [--space S] [--json]                    待认领：未指派需求/缺陷前 10 条
  codeup open mr <id> [--repo R]                   浏览器打开 MR
  codeup auth                                      把 $YUNXIAO_ACCESS_TOKEN 落盘 ~/.orca-codeup/token（0600）
                                                   供插件面板后台执行（只跑一次；终端用法不变）

环境变量：YUNXIAO_ACCESS_TOKEN（必填）· CODEUP_ORG · CODEUP_SPACE · CODEUP_API_BASE
写操作 4xx 时会打印降级提示；T2 操作请在 Orca 面板里点（有确认弹层）。`

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const { flags, positionals } = parseArgs(rest)
  try {
    switch (cmd) {
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(USAGE)
        return
      case 'auth': return await cmdAuth()
      case 'selftest': return await cmdSelftest()
      case 'repos': return await cmdRepos()
      case 'mrs': return await cmdMrs(flags)
      case 'mr': return await cmdMr(positionals[0], flags)
      case 'workitems': case 'wis': return await cmdWorkitems(flags)
      case 'create-mr': return await cmdCreateMr(flags)
      case 'comment': return await cmdComment(positionals[0], flags)
      case 'approve': return await cmdApprove(positionals[0], flags)
      case 'merge': return await cmdMerge(positionals[0], flags)
      case 'transition': return await cmdTransition(positionals[0], flags)
      case 'claim': return await cmdClaim(positionals[0], flags)
      case 'workitem': case 'wi': return await cmdWorkitem(positionals[0], flags)
      case 'open': return await cmdOpen(positionals[0], positionals[1], flags)
      default:
        console.error(`✗ 未知命令 ${cmd}\n${USAGE}`)
        process.exit(1)
    }
  } catch (e) {
    const workitemCmd = cmd === 'transition' || cmd === 'claim' || cmd === 'workitems' || cmd === 'wis'
    degrade(e, workitemCmd ? '网页操作（Projex 工作项）' : 'codeup open mr <id> 或网页操作')
    process.exit(1)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
