import test from 'node:test'
import assert from 'node:assert/strict'
import { checkGitBundles, parseRemoteHead } from '../lib/host/git-checker.js'

const OLD = '1'.repeat(40)
const NEW = '2'.repeat(40)
const PROXY = 'http://alice:topsecret@proxy.example:8080'

function gitBundle(name, overrides = {}) {
  return {
    name,
    version: '1.0.0',
    installed: true,
    availability: 'profile',
    enabled: true,
    update: 'git',
    source: `git+https://github.com/acme/${name}.git#${OLD}`,
    ...overrides,
  }
}

test('Git check reports a newer remote HEAD with commit ids and read-only guidance', async () => {
  const calls = []
  const result = await checkGitBundles({
    bundles: [gitBundle('alpha'), { name: 'registry-only', installed: true, update: 'registry', source: 'npm' }],
    proxy: PROXY,
    runner: async (input) => {
      calls.push(input)
      return `${NEW}\tHEAD\n`
    },
  })
  assert.deepEqual(Object.keys(result), ['alpha'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].remote, 'https://github.com/acme/alpha.git')
  assert.equal(calls[0].proxy, PROXY)
  const check = result.alpha
  assert.equal(check.status, 'git-update-available')
  assert.equal(check.source, 'git')
  assert.equal(check.currentCommit, OLD)
  assert.equal(check.targetCommit, NEW)
  assert.equal(check.targetVersion, NEW.slice(0, 8))
  assert.match(check.message, /只读检测/)
  assert.match(check.message, /手动更新/)
  assert.match(check.message, /proxy\.example/)
  assert.equal(check.message.includes('topsecret'), false)
  assert.equal(check.message.includes('alice'), false)
})

test('Git check distinguishes up-to-date, missing remote HEAD and malformed installed source', async () => {
  const calls = []
  const result = await checkGitBundles({
    bundles: [
      gitBundle('same'),
      gitBundle('no-head'),
      gitBundle('unpinned', { source: 'github:acme/unpinned#main' }),
    ],
    runner: async (input) => {
      calls.push(input)
      if (input.remote.includes('/no-head')) return ''
      return `${OLD}\tHEAD\n`
    },
  })
  assert.equal(result.same.status, 'up-to-date')
  assert.match(result.same.message, /一致/)
  assert.equal(result['no-head'].status, 'unknown')
  assert.equal(result.unpinned.status, 'manual')
  assert.match(result.unpinned.message, /不猜测仓库/)
  assert.equal(calls.length, 2)
})

test('SSH remotes ignore HTTP proxy settings and say so explicitly', async () => {
  const calls = []
  const result = await checkGitBundles({
    bundles: [gitBundle('ssh', { source: `git+ssh://git@git.example/acme/ssh.git#${OLD}` })],
    proxy: PROXY,
    runner: async (input) => {
      calls.push(input)
      return `${NEW}\tHEAD\n`
    },
  })
  assert.equal(calls[0].proxy, '')
  assert.equal(result.ssh.status, 'git-update-available')
  assert.match(result.ssh.message, /SSH 远程不受它控制/)
  assert.equal(result.ssh.message.includes('topsecret'), false)
})

test('Git failures are redacted and never expose proxy credentials or raw stderr', async () => {
  const result = await checkGitBundles({
    bundles: [gitBundle('alpha')],
    proxy: PROXY,
    runner: async () => {
      const error = new Error(`fatal: unable to access ${PROXY}`)
      error.name = 'GitLsRemoteError'
      error.code = 128
      throw error
    },
  })
  assert.equal(result.alpha.status, 'error')
  assert.match(result.alpha.message, /退出码 128/)
  assert.equal(result.alpha.message.includes('topsecret'), false)

  const timeout = await checkGitBundles({
    bundles: [gitBundle('timeout')],
    proxy: PROXY,
    timeoutMs: 1000,
    runner: async () => { const error = new Error('spawn secret'); error.timedOut = true; throw error },
  })
  assert.equal(timeout.timeout.status, 'error')
  assert.match(timeout.timeout.message, /超时/)
  assert.equal(timeout.timeout.message.includes('spawn secret'), false)

  const missing = await checkGitBundles({
    bundles: [gitBundle('missing')],
    runner: async () => { const error = new Error('not found'); error.code = 'ENOENT'; throw error },
  })
  assert.match(missing.missing.message, /找不到 Git/)
})

test('parseRemoteHead accepts SHA-1 or SHA-256 HEAD output only', () => {
  assert.equal(parseRemoteHead(`${NEW}\tHEAD\n`), NEW)
  assert.equal(parseRemoteHead(`${'c'.repeat(64)}\tHEAD\n`), 'c'.repeat(64))
  assert.equal(parseRemoteHead(`${NEW}\trefs/heads/main\n`), null)
  assert.equal(parseRemoteHead(''), null)
})

test('Git checks honor the concurrency limit and report progress', async () => {
  let active = 0
  let peak = 0
  const progress = []
  const bundles = Array.from({ length: 5 }, (_, index) => gitBundle(`b${index}`))
  const results = await checkGitBundles({
    bundles,
    concurrency: 2,
    onProgress: (done, total) => progress.push([done, total]),
    runner: async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 8))
      active -= 1
      return `${NEW}\tHEAD\n`
    },
  })
  assert.equal(Object.keys(results).length, 5)
  assert.equal(peak, 2)
  assert.equal(progress.length, 5)
  assert.equal(progress.at(-1)[0], 5)
})
