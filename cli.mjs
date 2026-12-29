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
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
    title,
    ...(typeof flags.description === 'string' ? { description: flags.description } : {})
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

// ---------- lens：MR 变更 → 图文档 → SVG → 本地 HTML（--publish 走 A 方案：分支 + raw 链接） ----------

const LENS_MAX_NODES = 40
const LENS_LABEL = { architecture: '架构', 'data-flow': '数据流', 'data-model': '数据模型' }
const LENS_NODE_TYPES = new Set(['service', 'app', 'module', 'function', 'route', 'job', 'queue', 'datastore', 'cache', 'external', 'ui', 'config', 'test', 'package', 'other'])

const escHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))

function gitOk(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  } catch (e) {
    throw new Error(`git ${args.join(' ')} 失败：${String(e.stderr || e.message).trim().split('\n')[0]}`)
  }
}

// 图节点按「变更落点」聚合：每个目录一个节点，files[] 全部来自真实 diff，不猜调用关系。
function lensGraphFromDiff({ repo, m, base, baseRef, tip, tipRef, dir, title }) {
  const nsLines = gitOk(['diff', '--name-status', `${base}...${tip}`], dir).split('\n').filter(Boolean)
  const files = []
  for (const line of nsLines) {
    const cols = line.split('\t')
    const st = cols[0][0]
    const path = cols[cols.length - 1]
    files.push({ path, status: st === 'A' ? 'added' : st === 'D' ? 'removed' : 'modified' })
  }
  const churn = new Map()
  for (const line of gitOk(['diff', '--numstat', `${base}...${tip}`], dir).split('\n').filter(Boolean)) {
    const [a, d, ...p] = line.split('\t')
    churn.set(p.join('\t'), { a: /^\d+$/.test(a) ? Number(a) : 0, d: /^\d+$/.test(d) ? Number(d) : 0 })
  }
  const totals = files.reduce((s, f) => {
    const ch = churn.get(f.path) || { a: 0, d: 0 }
    return { a: s.a + ch.a, d: s.d + ch.d }
  }, { a: 0, d: 0 })

  // 聚合粒度 = 架构单元：java 取「模块/源码集/首层包」（application、domain、infrastructure…），
  // 其余取文件所在目录。叶子目录聚合会得到 40 个同前缀节点（图太密、读不出结构）。
  const unitOf = (path) => {
    const java = path.match(/^(.*?)\/src\/(main|test)\/java\/(?:com\/wanlianyida\/)?([^/]+)\//)
    if (java) return `${java[1]}|${java[2]}|${java[3]}`
    return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '(root)'
  }
  const byDir = new Map()
  for (const f of files) {
    const dirOf = unitOf(f.path)
    if (!byDir.has(dirOf)) byDir.set(dirOf, { files: [], added: 0, modified: 0, removed: 0, a: 0, d: 0 })
    const g = byDir.get(dirOf)
    g.files.push(f.path)
    g[f.status]++
    const ch = churn.get(f.path) || { a: 0, d: 0 }
    g.a += ch.a
    g.d += ch.d
  }
  const ranked = [...byDir.entries()].sort((x, y) => (y[1].a + y[1].d) - (x[1].a + x[1].d))
  const kept = ranked.slice(0, LENS_MAX_NODES)
  const rest = ranked.slice(LENS_MAX_NODES)

  const laneOf = (p) => {
    if (p.includes('|')) return p.split('|')[0]
    return p.includes('/') ? p.split('/')[0] : '(root)'
  }
  const laneIds = new Map()
  const laneId = (label) => {
    if (!laneIds.has(label)) laneIds.set(label, `lane-${laneIds.size + 1}`)
    return laneIds.get(label)
  }
  // id 必须唯一：只截断会撞（同前缀深目录），用序号后缀
  const nodeId = (p, i) => `n${i}-` + (p.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'root')
  // 标签要点：长路径前 20 字符完全相同 → 图上全是 gtsp-wop-callback-cor…，等于无标签。
  const baseLabel = (p) => {
    const java = p.match(/^(.*?)\|(main|test)\|(.+)$/)
    if (java) return (java[2] === 'test' ? 'test·' : '') + java[3]
    const seg = p.split('/').filter(Boolean)
    return seg.length <= 2 ? seg.join('/') : seg.slice(-2).join('/')
  }
  const labels = new Map()
  for (const [p] of kept) {
    let label = baseLabel(p)
    const seg = p.split(/[/|]/).filter(Boolean)
    for (let n = 3; n <= seg.length && [...labels.values()].includes(label); n++) label = seg.slice(-n).join('/')
    if ([...labels.values()].includes(label)) label = p
    labels.set(p, label)
  }
  const kindOf = (p) => {
    if (p.includes('|test|')) return 'test'
    if (p.includes('|main|')) return 'module'
    if (/(^|\/)(resources|config|\.lefthook)\//.test(p) || /\.(ya?ml|json|env|toml|properties)$/.test(p)) return 'config'
    if (/(^|\/)(web|ui|frontend|pages|components)\//.test(p)) return 'ui'
    return 'module'
  }

  const nodes = kept.map(([p, g], i) => {
    const delta = g.added && !g.modified && !g.removed ? 'added' : g.removed && !g.added && !g.modified ? 'removed' : 'modified'
    return {
      id: nodeId(p, i),
      label: labels.get(p) || p,
      kind: kindOf(p),
      lane: laneId(laneOf(p)),
      delta,
      summary: `${g.files.length} 文件 · +${g.a}/-${g.d}`,
      files: g.files.slice(0, 64).map((path) => ({ path }))
    }
  })
  if (rest.length) {
    const restFiles = rest.flatMap(([, g]) => g.files)
    nodes.push({
      id: 'n-rest',
      label: `其余 ${rest.length} 个目录`,
      kind: 'other',
      lane: laneId('(root)'),
      delta: 'modified',
      summary: `${restFiles.length} 文件`,
      files: restFiles.slice(0, 64).map((path) => ({ path }))
    })
  }

  return {
    schemaVersion: '0.3.1',
    kind: 'graph',
    generatedAt: new Date().toISOString(),
    title: title || `!${mrLocalId(m)} 变更落点`,
    summary: `${files.length} 文件 · +${totals.a}/-${totals.d}（架构视角：按目录聚合，边未推断）`,
    lenses: ['architecture'],
    provenance: {
      repo: { owner: String(repo.pathWithNamespace || '').split('/')[0] || ORG, name: mrRepoShort(m) || String(repo.pathWithNamespace || ''), host: 'codeup.aliyun.com' },
      base: { sha: base, ref: baseRef },
      head: { sha: tip, ref: tipRef },
      generator: { name: 'codeup lens', version: '0.5.0' }
    },
    lanes: [...laneIds.entries()].map(([label, id]) => ({ id, label })),
    nodes,
    edges: [],
    flows: [],
    stats: { filesChanged: files.length, additions: totals.a, deletions: totals.d }
  }
}

function prLensRun(args, cwd, { quiet = false } = {}) {
  const bin = process.env.CODEUP_PR_LENS_BIN
  const [cmd, ...rest] = bin ? [bin, ...args] : ['npx', '--yes', '@coldtea/pr-lens-cli', ...args]
  try {
    return execFileSync(cmd, rest, { cwd, encoding: 'utf8', stdio: ['ignore', quiet ? 'pipe' : 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  } catch (e) {
    const msg = String(e.stderr || e.stdout || e.message).trim()
    throw new Error(`pr-lens ${args[0]} 失败：${msg.split('\n').filter(Boolean).slice(-3).join(' / ')}`)
  }
}

// lens 支持多 spec：<mrId> 或 <mrId>@<repo>（repo 为数字 id 或路径后缀），跨仓时自动发现本地 clone
function parseLensSpecs(positionals, defaultRepo) {
  const specs = []
  for (const p of positionals) {
    const at = p.indexOf('@')
    if (at > 0) specs.push({ localId: p.slice(0, at), repoSpec: p.slice(at + 1) })
    else specs.push({ localId: p, repoSpec: defaultRepo })
  }
  return specs
}

// --graph 兼容两种形态：单个文件路径；批量时 ID=路径,ID=路径（只取当前 MR 对应那份）
function graphFor(localId, flags) {
  const g = flags.graph
  if (!g) return null
  const parts = String(g).split(',').map((s) => s.trim()).filter(Boolean)
  if (parts.length === 1 && !parts[0].includes('=')) return parts[0]
  for (const p of parts) {
    const i = p.indexOf('=')
    if (i > 0 && p.slice(0, i) === String(localId)) return p.slice(i + 1)
  }
  return null
}

// 按 origin 后缀在 CODEUP_LENS_ROOTS（冒号分隔，默认 ~/sources）下找本地 clone，浅扫 3 层
function findCloneByOrigin(fullPath, repoPath) {
  const roots = String(process.env.CODEUP_LENS_ROOTS || join(homedir(), 'sources')).split(':').filter(Boolean)
  const suffix = `/${repoPath}`.replace(/\.git$/, '')
  for (const root of roots) {
    let frontier = [root]
    for (let depth = 0; depth < 3 && frontier.length; depth++) {
      const next = []
      for (const d of frontier) {
        let entries
        try { entries = readdirSync(d, { withFileTypes: true }) } catch { continue }
        for (const e of entries) {
          if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'target') continue
          const child = join(d, e.name)
          if (!existsSync(join(child, '.git'))) { next.push(child); continue }
          const origin = git(['remote', 'get-url', 'origin'], child)
          if (origin && String(origin).replace(/\.git$/, '').endsWith(suffix)) return child
        }
      }
      frontier = next
    }
  }
  return null
}

async function lensCloneDir(repo, m, flags) {
  const repoPath = String(
    pick(m, 'targetProjectPathWithNamespace', 'target_project_path_with_namespace') ||
    pick(repo, 'pathWithNamespace', 'path_with_namespace') || ''
  ).replace(new RegExp(`^${ORG}/`), '')
  const fullPath = `${ORG}/${repoPath}`
  if (flags.dir) {
    const dir = String(flags.dir)
    const origin = git(['remote', 'get-url', 'origin'], dir)
    if (!origin || !String(origin).replace(/\.git$/, '').endsWith(`/${repoPath}`)) {
      throw new Error(`--dir ${dir} 的 origin 不是 ${fullPath}`)
    }
    return dir
  }
  const suffix = cwdRepoSuffix()
  if (suffix && (fullPath === suffix || fullPath.endsWith('/' + suffix))) return process.cwd()
  const found = findCloneByOrigin(fullPath, repoPath)
  if (found) return found
  throw new Error(`找不到 ${fullPath} 的本地 clone：在 clone 内执行，或 --dir 指定，或设 CODEUP_LENS_ROOTS（默认 ~/sources）`)
}

async function cmdLens(positionals, flags) {
  if (!positionals.length) {
    throw new Error('用法：codeup lens <mrId>[@repo]… [--repo R] [--graph G|ID=G,…] [--out DIR] [--dir D] [--png] [--publish]')
  }
  const specs = parseLensSpecs(positionals, flags.repo)
  const results = []
  for (const s of specs) {
    const repo = await resolveRepo(s.repoSpec)
    const d = await api('GET', `/oapi/v1/codeup/organizations/${ORG}/repositories/${repo.id}/changeRequests/${s.localId}`)
    const m = (d && typeof d === 'object' && !Array.isArray(d)) ? d : (asList(d)[0] || {})
    const dir = await lensCloneDir(repo, m, flags)
    if (dir !== process.cwd()) console.log(c(E.dim, `  （!${s.localId} clone：${dir}）`))
    results.push(await lensOne({ localId: s.localId, repo, m, dir, flags }))
  }
  if (results.length > 1) {
    const indexFile = join(homedir(), '.orca-codeup', 'lens', 'index.html')
    await writeFile(indexFile, renderLensPage(results))
    console.log(c(E.bold, `✓ 汇总 ${results.length} 个 MR → ${indexFile}`))
  }
}

async function lensOne({ localId, repo, m, dir, flags }) {
  const targetBranch = pick(m, 'targetBranch', 'toBranch')
  const sourceBranch = pick(m, 'sourceBranch', 'fromBranch')
  const fetched = git(['fetch', '-q', 'origin', `refs/changes/${localId}/head:refs/orca-codeup/mr-${localId}`], dir)
  if (fetched === null) throw new Error(`git fetch refs/changes/${localId}/head 失败（无权限或分支已删）`)
  const tip = String(git(['rev-parse', 'refs/orca-codeup/mr-' + localId], dir) || '')
  const base = String(git(['rev-parse', 'origin/' + targetBranch], dir) || '')
  if (!tip || !base) throw new Error(`解析基线失败：base=origin/${targetBranch} tip=refs/orca-codeup/mr-${localId}`)

  const outDir = flags.out ? String(flags.out) : join(homedir(), '.orca-codeup', 'lens', String(repo.id), String(localId))
  await mkdir(outDir, { recursive: true })

  // 图文档：--graph 用外部（M1，可含 flows / dataModel），否则按真实 diff 生成架构视图（M3）
  let graph
  let graphSource
  const externalGraph = graphFor(localId, flags)
  if (externalGraph) {
    graph = JSON.parse(await readFile(externalGraph, 'utf8'))
    graphSource = externalGraph
  } else {
    graph = lensGraphFromDiff({ repo, m, base, baseRef: targetBranch, tip, tipRef: sourceBranch, dir, title: pick(m, 'title', 'name') })
    graphSource = 'diff'
  }
  if (!graph.provenance) throw new Error('图文档缺 provenance（repo/base/head 必填）')
  // 已合并 MR：tip 已在 origin/<target> 里，diff 为空，图文档必然非法（lanes/nodes 为空）——提前给出可行动的错误，而不是让渲染器报 INVALID_DOCUMENT
  if (!(graph.nodes || []).length) {
    throw new Error(`!${localId} 相对 origin/${targetBranch} 无变更（MR 已合并或目标分支已包含该提交）；已合并 MR 请用 --graph 指向合入前的图文档`)
  }
  const graphFile = join(outDir, 'graph.json')
  await writeFile(graphFile, JSON.stringify(graph, null, 2))

  const renderOut = join(outDir, 'render')
  await mkdir(renderOut, { recursive: true })
  prLensRun(['render', graphFile, '-o', renderOut, '--theme', 'neutral', '--no-config'], dir)
  const manifest = JSON.parse(await readFile(join(renderOut, 'manifest.json'), 'utf8'))
  const assets = manifest.assets || []
  if (!assets.length) throw new Error('pr-lens 未产出任何图（lenses 为空？）')

  // 自检（falsifier：图说假话）——节点 files[] 必须落在真实 diff 文件集内
  const diffSet = new Set(
    gitOk(['diff', '--name-only', `${base}...${tip}`], dir).split('\n').filter(Boolean)
  )
  const strayFiles = []
  for (const n of graph.nodes || []) {
    for (const f of n.files || []) if (f.path && !diffSet.has(f.path)) strayFiles.push(`${n.label}: ${f.path}`)
  }

  // PNG（可选）：中立主题 SVG → rsvg-convert -z 2
  const pngs = []
  if (flags.png) {
    for (const a of assets) {
      if (!String(a.mediaType || '').includes('svg')) continue
      const src = join(renderOut, a.path)
      const dst = src.replace(/\.svg$/, '@2x.png')
      try {
        execFileSync('rsvg-convert', ['-z', '2', src, '-o', dst], { stdio: ['ignore', 'pipe', 'pipe'] })
        pngs.push({ svg: a.path, png: dst })
      } catch {
        console.log(c(E.yellow, `  rsvg-convert 不可用，跳过 PNG（${a.path}）`))
      }
    }
  }

  const htmlFile = join(outDir, 'review.html')
  const result = { repo, m, localId, outDir, graphFile, renderOut, diffSet, strayFiles, graphSource, base, tip, targetBranch, sourceBranch, manifest, graph, assets, pngs, htmlFile }
  await writeFile(htmlFile, renderLensPage([result]))

  console.log(c(E.bold, `✓ lens !${localId} ${pick(m, 'title', 'name') || ''}`))
  console.log(`  图文档   ${graphFile}${graphSource === 'diff' ? c(E.dim, '（按 diff 目录聚合；要数据流/数据模型请用 --graph）') : ''}`)
  console.log(`  图       ${assets.length} 张 · ${assets.map((a) => a.path).join(', ')}`)
  if (pngs.length) console.log(`  PNG      ${pngs.map((p) => p.png).join(', ')}`)
  console.log(`  报告     ${htmlFile}`)
  console.log(
    strayFiles.length
      ? c(E.red, `  自检     ✗ ${strayFiles.length} 个节点文件不在 diff 内（图说假话）：${strayFiles.slice(0, 3).join('；')}`)
      : c(E.green, `  自检     ✓ 节点文件全部落在真实 diff（${diffSet.size} 个文件）`)
  )

  if (flags.publish) {
    const published = await publishLens({ repo, m, localId, dir, graphFile, renderOut, assets, htmlFile, pngs, targetBranch })
    console.log(c(E.green, `✓ 已发布到分支 ${published.branch}`))
    for (const u of published.urls) console.log(`  ${u}`)
    if (published.commentId) console.log(c(E.dim, `  评论 ${published.commentId}；撤销：codeup uncomment ${localId} ${published.commentId}`))
  } else {
    console.log(c(E.dim, `  发布：codeup lens ${localId} --publish（提交到 pr-lens/${localId} 分支并发纯文本评论）`))
  }
  return result
}

// A 方案：把图提交到专用分支 pr-lens/<id>，评论里给 raw 链接。
// 未在本会话实测（会写仓库）；两处未验证契约已在 docs/design/0001-codeup-lens.md 标注。
async function publishLens({ repo, m, localId, dir, graphFile, renderOut, assets, htmlFile, pngs, targetBranch }) {
  const branch = `pr-lens/${localId}`
  const baseUrl = `/oapi/v1/codeup/organizations/${ORG}/repositories/${repo.id}`
  const headSha = String(git(['rev-parse', `refs/orca-codeup/mr-${localId}`], dir) || '')
  // Codeup CreateBranch 收 query 参数（body 形态 400：Required request parameter 'branch'）
  const branchQuery = `branch=${encodeURIComponent(branch)}&ref=${encodeURIComponent(headSha || targetBranch)}`
  await api('POST', `${baseUrl}/branches?${branchQuery}`)

  const repoPath = pick(repo, 'pathWithNamespace', 'path_with_namespace') || ''
  const dirPrefix = `docs/lens/${localId}`
  const uploads = []
  for (const a of assets) {
    uploads.push({ local: join(renderOut, a.path), remote: `${dirPrefix}/${a.path}` })
  }
  for (const p of pngs) uploads.push({ local: p.png, remote: `${dirPrefix}/${p.png.split('/').pop()}` })
  uploads.push({ local: graphFile, remote: `${dirPrefix}/graph.json` })
  uploads.push({ local: htmlFile, remote: `${dirPrefix}/review.html` })

  const urls = []
  for (const u of uploads) {
    const content = (await readFile(u.local)).toString('base64')
    await api('POST', `${baseUrl}/files`, {
      branch: branch,
      commitMessage: `docs(lens): !${localId} 变更图（codeup lens）`,
      content,
      encoding: 'base64',
      filePath: u.remote
    })
    urls.push(`https://codeup.aliyun.com/${repoPath}/raw/${branch}/${u.remote}`)
  }

  const text = [
    `## 变更图（codeup lens）`,
    ``,
    `基线 ${targetBranch}..${pick(m, 'sourceBranch', 'fromBranch')}，架构 / 数据流 / 数据模型图见下（点开 raw 链接看图）：`,
    ...urls.map((u) => `- ${u}`),
    ``,
    `_由 codeup lens 生成；图文档 ${dirPrefix}/graph.json_`
  ].join('\n')
  const res = await api('POST', `${baseUrl}/changeRequests/${localId}/comments`, { comment_type: 'GLOBAL_COMMENT', content: text, resolved: false })
  return { branch, urls, commentId: pick(res, 'comment_biz_id', 'commentBizId') || '' }
}

function lensSectionHtml(r) {
  const { m, repo, graph, manifest, renderOut, diffSet, strayFiles, graphSource, base, tip, targetBranch, sourceBranch } = r
  // 内联 SVG：report 单文件可传播（评审者可整份存档），不依赖 render/ 目录
  const svgs = []
  for (const a of manifest.assets || []) {
    if (!String(a.mediaType || '').includes('svg')) continue
    let body = ''
    try {
      body = readFileSync(join(renderOut, a.path), 'utf8').replace(/^<\?xml[^>]*\?>\s*/, '')
    } catch {
      body = `<p class="dim">读取 ${escHtml(a.path)} 失败</p>`
    }
    svgs.push({ asset: a, body })
  }
  const fileRows = [...diffSet].slice(0, 200).map((p) => `<tr><td class="mono">${escHtml(p)}</td></tr>`).join('')
  const nodeRows = (graph.nodes || []).map((n) => `<tr><td class="mono">${escHtml(n.label)}</td><td>${escHtml(n.delta)}</td><td>${(n.files || []).length}</td><td>${escHtml(n.summary || '')}</td></tr>`).join('')
  const stats = graph.stats || {}
  return `<section id="mr-${escHtml(String(r.repo.id))}-${escHtml(String(mrLocalId(m)))}">
<h1>!${escHtml(mrLocalId(m))} ${escHtml(pick(m, 'title', 'name') || '')}</h1>
<p class="dim">codeup lens 生成于 ${escHtml(graph.generatedAt || '')} · 图文档来源 ${escHtml(graphSource)} · 渲染器 ${escHtml(manifest.renderer?.name || '')} ${escHtml(manifest.renderer?.version || '')}</p>
<dl class="meta">
<dt>仓库</dt><dd>${escHtml(pick(repo, 'pathWithNamespace', 'path_with_namespace') || '')}</dd>
<dt>分支</dt><dd>${escHtml(sourceBranch || '-')} → ${escHtml(targetBranch || '-')}</dd>
<dt>基线</dt><dd class="mono">${escHtml(String(base).slice(0, 10))}</dd>
<dt>变更头</dt><dd class="mono">${escHtml(String(tip).slice(0, 10))}</dd>
<dt>规模</dt><dd>${stats.filesChanged ?? diffSet.size} 文件 · <span class="pass">+${stats.additions ?? 0}</span> / <span class="fail">-${stats.deletions ?? 0}</span></dd>
</dl>
<h2>图（${svgs.length} 张）</h2>
${svgs.map(({ asset, body }) => `<div class="fig"><div class="cap">${escHtml(LENS_LABEL[asset.lens] || asset.lens || asset.id)}</div>${body || `<p class="dim">${escHtml(asset.id)} 无内容</p>`}</div>`).join('\n') || '<p class="dim">无图</p>'}
<h2>自检：图是否落在真实 diff</h2>
<p class="${strayFiles.length ? 'fail' : 'pass'}">${strayFiles.length ? `✗ ${strayFiles.length} 个节点文件不在 diff 内：${escHtml(strayFiles.slice(0, 5).join('；'))}` : `✓ ${(graph.nodes || []).reduce((s, n) => s + (n.files || []).length, 0)} 个节点文件引用全部存在于 ${diffSet.size} 个 diff 文件之内`}</p>
<h2>节点（${(graph.nodes || []).length}）</h2>
<table><thead><tr><th>目录</th><th>delta</th><th>文件</th><th>摘要</th></tr></thead><tbody>${nodeRows || '<tr><td colspan="4" class="dim">无</td></tr>'}</tbody></table>
<h2>变更文件（${diffSet.size}${diffSet.size > 200 ? '，显示前 200' : ''}）</h2>
<table><tbody>${fileRows}</tbody></table>
${graphSource === 'diff' ? '<p class="dim">结构图由 codeup lens 从真实 diff 聚合（架构单元级，边未推断）；数据流 / 数据模型需要 --graph 传入图文档。</p>' : ''}
</section>`
}

function renderLensPage(results) {
  const nav = results.length > 1
    ? `<nav class="nav">${results.map((r) => `<a href="#mr-${escHtml(String(r.repo.id))}-${escHtml(String(mrLocalId(r.m)))}">!${escHtml(mrLocalId(r.m))} · ${escHtml(String(r.m.targetProjectPathWithNamespace || pick(r.repo, 'pathWithNamespace', 'path_with_namespace') || r.repo.id).split('/').pop())}</a>`).join('')}</nav>`
    : ''
  const title = results.length > 1
    ? `变更审查 · ${results.length} 个 MR`
    : `!${escHtml(mrLocalId(results[0].m))} ${escHtml(pick(results[0].m, 'title', 'name') || '')}`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>
:root{color-scheme:light dark}
body{font:14px/1.55 -apple-system,system-ui,"PingFang SC",sans-serif;margin:0;padding:28px 32px}
body>h1,body>p,body>nav,section>h1,section>h2,section>p,section>dl,section>table,section>ul{max-width:1100px}
h1{font-size:19px;margin:0 0 4px}h2{font-size:15px;margin:28px 0 10px;padding-bottom:6px;border-bottom:1px solid #8883}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #8882}
th{font-weight:600;opacity:.65}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.meta{display:grid;grid-template-columns:110px 1fr;gap:2px 12px;font-size:13px;margin:12px 0}.meta dt{opacity:.6}.meta dd{margin:0}
.fig{margin:14px -32px;overflow-x:hidden;border:1px solid #8883;border-radius:8px;padding:8px;background:#fff}
.fig svg{display:block;max-width:100%;height:auto}
.cap{font:600 13px/1.6 ui-sans-serif,system-ui,sans-serif;color:#333;padding:2px 4px 6px}
.pass{color:#0a7d33}.fail{color:#c00}.dim{opacity:.6;font-size:12px}
.nav{display:flex;gap:16px;flex-wrap:wrap;margin:0 0 18px;font-size:13px}.nav a{color:#06c;text-decoration:none;border-bottom:1px dotted #06c}
section + section{margin-top:40px;padding-top:24px;border-top:2px solid #8884}
</style></head><body>
${nav}
${results.map(lensSectionHtml).join('\n')}
</body></html>`
}

// ---------- 参数与入口 ----------

function parseArgs(argv) {
  const flags = {}
  const positionals = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json' || a === '--all' || a === '--diff' || a === '--png' || a === '--publish') {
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
                  [--description D] [--source B] [--target B]
  codeup comment <id> --text '...' [--repo R]      MR 评论（T1，resolved 默认 false）；--file F --line N
                  [--resolved true|false]           两者同给=行内评论，--resolved true 标已解决
  codeup approve <id> [--repo R] [--note '...']    评审通过（T2，面板有二次确认）
  codeup merge <id> [--repo R] [--type ff-only|    合并（T2，面板有二次确认；缺省按仓库
                no-fast-forward|squash|rebase]     能力自动选合并方式）
  codeup transition <编号> --status <id|名>         工作项流转（T1）
  codeup claim <编号> [--status <id|名>] [--space S]   认领工作项：指派给自己 + 流转「处理中」（T1）
  codeup claim [--space S] [--json]                    待认领：未指派需求/缺陷前 10 条
  codeup open mr <id> [--repo R]                   浏览器打开 MR
  codeup lens <id>[@repo]… [--dir D] [--graph G|ID=G,…] 变更图 → SVG → 本地 HTML 报告（多 MR 汇总 index.html）
                [--out DIR] [--png] [--publish]    缺 --graph 时按 diff 目录聚合（架构视图）
                                                   --publish 提交到 pr-lens/<id> 分支并发评论
  codeup auth                                      把 $YUNXIAO_ACCESS_TOKEN 落盘 ~/.orca-codeup/token（0600）
                                                   供插件面板后台执行（只跑一次；终端用法不变）

环境变量：YUNXIAO_ACCESS_TOKEN（必填）· CODEUP_ORG · CODEUP_SPACE · CODEUP_API_BASE · CODEUP_LENS_ROOTS · CODEUP_PR_LENS_BIN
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
      case 'lens': return await cmdLens(positionals, flags)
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
