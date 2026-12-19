import test from 'node:test'
import assert from 'node:assert/strict'
import { bundle, createHarness, deferred, waitFor } from './helpers/harness.mjs'
import { PluginsUpdater } from './helpers/load-host.mjs'
import { remoteMethods } from './helpers/protocol-stub.mjs'

const OLD = '1111111111111111111111111111111111111111'
const NEW = '2222222222222222222222222222222222222222'
const PROXY = 'http://alice:topsecret@proxy.example:8080'

test('every client-facing updater method is registered on the host remote boundary', () => {
  const expected = [
    'snapshot', 'refresh', 'inspectSpecs', 'checkAll', 'checkGit', 'setChannel', 'setPreferences', 'update', 'updateAll',
    'installBundle', 'removeBundle', 'setEnabled', 'approveBuilds', 'skipItem', 'cancel', 'dismissNotice',
  ]
  for (const method of expected) assert.equal(remoteMethods.has(method), true, `${method} must have @Remote metadata`)
  assert.deepEqual([...remoteMethods].sort(), [...expected].sort())
})

function gitBundle(name, overrides = {}) {
  return bundle(name, {
    update: 'git',
    source: `git+https://github.com/acme/${name}.git#${OLD}`,
    ...overrides,
  })
}

async function registryChecked(harness) {
  await waitFor(() => {
    const snap = harness.service.pusnapshot()
    return snap.check.status === 'done' || snap.check.status === 'error'
  }, 'registry check')
}

test('Git checks are opt-in, read-only, redacted, merged by source, and never offered a native update', async () => {
  const calls = []
  const h = await createHarness(PluginsUpdater, {
    startup: true,
    bundles: [bundle('alpha'), gitBundle('gitpkg')],
    gitRunner: async (input) => {
      calls.push(input)
      return `${NEW}\tHEAD\n`
    },
  })
  await registryChecked(h)
  try {
    let snap = await h.service.snapshot()
    assert.equal(snap.git.startup, false)
    assert.equal(snap.git.proxyConfigured, false)
    assert.equal(snap.gitCheck.status, 'idle')
    assert.equal(calls.length, 0, 'default startup must not run git')

    await assert.rejects(() => h.service.setPreferences({ gitProxy: 'http://proxy.example/path' }), /不能包含路径/)
    assert.equal((await h.service.snapshot()).git.proxyConfigured, false)

    snap = await h.service.setPreferences({ gitStartup: true, gitProxy: ` ${PROXY} ` })
    assert.equal(snap.git.startup, true)
    assert.equal(snap.git.proxyConfigured, true)
    assert.equal(snap.git.proxyLabel, 'http://***@proxy.example:8080')
    assert.equal(JSON.stringify(snap).includes('topsecret'), false)
    assert.equal(JSON.stringify(snap).includes('alice'), false)
    assert.equal(calls.length, 0, 'saving settings does not start a check')

    snap = await h.service.checkGit()
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], { remote: 'https://github.com/acme/gitpkg.git', proxy: PROXY, timeoutMs: 15000 })
    assert.equal(snap.gitCheck.status, 'done')
    assert.equal(snap.gitCheck.total, 1)
    assert.equal(snap.gitUpdatesCount, 1)
    assert.equal(snap.updatesCount, 1)
    let gitRow = snap.rows.find((row) => row.name === 'gitpkg')
    assert.equal(gitRow.check.status, 'git-update-available')
    assert.equal(gitRow.check.source, 'git')
    assert.equal(gitRow.check.targetVersion, NEW.slice(0, 8))
    assert.equal(gitRow.canUpdate, false)
    assert.equal(gitRow.updateMode, 'git')
    assert.equal(JSON.stringify(snap).includes('topsecret'), false)
    assert.deepEqual(snap.notice.names, ['alpha'])
    assert.deepEqual(snap.notice.gitNames, ['gitpkg'])
    assert.equal(snap.notice.foundCount, 2)
    assert.equal(snap.notice.visible, true)

    await assert.rejects(() => h.service.update({ name: 'gitpkg', targetVersion: gitRow.check.targetVersion }), /不可更新/)
    assert.equal(h.manager.calls.filter((call) => call.method === 'updateBundle').length, 0)
    await h.service.updateAll()
    await waitFor(() => h.service.pusnapshot().job?.status === 'completed', 'native update-all')
    assert.deepEqual(h.manager.calls.filter((call) => call.method === 'updateBundle').map((call) => call.name), ['alpha'])

    snap = await h.service.setPreferences({ gitStartup: false })
    gitRow = snap.rows.find((row) => row.name === 'gitpkg')
    assert.equal(gitRow.check.status, 'git-update-available', 'changing startup alone keeps a matching result')
    assert.equal(snap.gitUpdatesCount, 1)

    snap = await h.service.setPreferences({ gitProxy: 'http://other-proxy.example:3128' })
    assert.equal(snap.gitCheck.status, 'idle')
    assert.equal(snap.gitUpdatesCount, 0)
    gitRow = snap.rows.find((row) => row.name === 'gitpkg')
    assert.notEqual(gitRow.check.status, 'git-update-available', 'a result from another proxy is invalidated')
    assert.equal(snap.git.proxyLabel, 'http://other-proxy.example:3128')
    assert.equal(JSON.stringify(snap).includes('topsecret'), false)
    assert.equal(JSON.stringify(snap).includes('alice'), false)
  } finally {
    await h.cleanup()
  }
})

test('enabled startups run the read-only Git check after registry checks and include Git rows in the notice', async () => {
  const calls = []
  const h = await createHarness(PluginsUpdater, {
    startup: true,
    bundles: [gitBundle('gitpkg')],
    gitRunner: async (input) => {
      calls.push(input)
      return `${NEW}\tHEAD\n`
    },
    settings: { channel: 'stable', gitStartup: true, gitProxy: PROXY },
  })
  try {
    await waitFor(() => {
      const snap = h.service.pusnapshot()
      return snap.gitCheck.status === 'done' && snap.check.status === 'done'
    }, 'startup registry and git checks')
    const snap = await h.service.snapshot()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].proxy, PROXY)
    assert.equal(snap.git.startup, true)
    assert.equal(snap.git.proxyConfigured, true)
    assert.equal(snap.gitUpdatesCount, 1)
    assert.equal(snap.updatesCount, 0)
    assert.deepEqual(snap.notice.names, [])
    assert.deepEqual(snap.notice.gitNames, ['gitpkg'])
    assert.equal(snap.notice.selfVersion, null)
    assert.equal(snap.notice.foundCount, 1)
    assert.equal(snap.notice.visible, true)
    assert.equal(snap.rows.find((row) => row.name === 'gitpkg').check.targetVersion, NEW.slice(0, 8))
  } finally {
    await h.cleanup()
  }
})

test('preference changes are rejected during an active Git check and a changed proxy is never shown raw', async () => {
  const started = deferred()
  const finish = deferred()
  let calls = 0
  const h = await createHarness(PluginsUpdater, {
    startup: true,
    bundles: [gitBundle('gitpkg')],
    gitRunner: async () => {
      calls += 1
      started.resolve()
      await finish.promise
      return `${NEW}\tHEAD\n`
    },
  })
  await registryChecked(h)
  try {
    const running = h.service.checkGit()
    await started.promise
    let snap = h.service.pusnapshot()
    assert.equal(snap.gitCheck.status, 'checking')
    assert.equal(snap.gitCheck.checking, true)
    assert.equal(snap.gitCheck.total, 1)
    await assert.rejects(() => h.service.setPreferences({ gitProxy: PROXY }), /Git 更新检测进行中/)
    await assert.rejects(() => h.service.setPreferences({ gitStartup: true }), /Git 更新检测进行中/)
    assert.equal(h.service.pusnapshot().git.startup, false)
    finish.resolve()
    snap = await running
    assert.equal(snap.gitCheck.status, 'done')
    assert.equal(calls, 1)
    assert.equal(JSON.stringify(snap).includes('topsecret'), false)
  } finally {
    finish.resolve()
    await h.cleanup()
  }
})
