import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url))

// 本地桩：记下建 MR 的请求体，回一条假 MR，测试不碰真实云效。
async function startStub() {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ localId: 1, title: 'stub' }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) }
}

// 异步起 CLI：桩和它在同一进程，同步等会让桩没法应答。
async function createMr(base, extra) {
  const dir = mkdtempSync(join(tmpdir(), 'create-mr-'))
  execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
  await execFileAsync('node', [CLI, 'create-mr', '--repo', '1', ...extra], {
    cwd: dir,
    env: { ...process.env, CODEUP_API_BASE: base, CODEUP_ORG: 'org', YUNXIAO_ACCESS_TOKEN: 'test' }
  })
}

async function lastCreateBody(extra) {
  const stub = await startStub()
  try {
    await createMr(stub.base, extra)
    return stub.seen.filter((r) => r.method === 'POST' && r.url.endsWith('/changeRequests')).at(-1).body
  } finally {
    await stub.close()
  }
}

test('create-mr --description 原样进请求体', async () => {
  const body = await lastCreateBody(['--description', '第一行\n\n- 第二行'])
  assert.equal(body.description, '第一行\n\n- 第二行')
})

test('create-mr 不带 --description 时不发该字段', async () => {
  const body = await lastCreateBody([])
  assert.ok(!('description' in body))
})
