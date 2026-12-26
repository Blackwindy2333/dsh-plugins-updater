import test from 'node:test'
import assert from 'node:assert/strict'
import { STARTUP_MARKER, bundle, createContext, createHarness, deferred, FakeManager, waitFor } from './helpers/harness.mjs'
import { PluginsUpdater } from './helpers/load-host.mjs'

const callsOf = (manager, method) => manager.calls.filter((entry) => entry.method === method)
const jobItem = (snapshot, name) => snapshot.job.items.find((item) => item.name === name)

async function startedHarness(bundles, input = {}) {
  const harness = await createHarness(PluginsUpdater, { startup: true, bundles, ...input })
  await waitFor(() => harness.service.pusnapshot().check.status === 'done' || harness.service.pusnapshot().check.status === 'error', 'startup check')
  return harness
}

test('startup checks run once per process, cover self, and keep self non-mutating', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('dsh-pluginupdate-helper', { update: 'registry', removable: false })])
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    const first = await h.service.snapshot()
    assert.equal(first.check.status, 'done')
    assert.equal(first.startup.status, 'done')
    assert.equal(first.rows.find((row) => row.name === 'alpha').canUpdate, true)
    assert.equal(first.rows.find((row) => row.name === 'dsh-pluginupdate-helper').self, true)
    assert.equal(first.rows.find((row) => row.name === 'dsh-pluginupdate-helper').canUpdate, false)
    assert.equal(first.rows.find((row) => row.name === 'dsh-pluginupdate-helper').check.status, 'update-available')
    assert.equal(first.updatesCount, 1)
    assert.deepEqual(first.notice.names, ['alpha'])
    assert.equal(first.notice.foundCount, 2)
    assert.equal(first.notice.selfVersion, '1.1.0')
    assert.equal(first.notice.visible, true)
    assert.equal(first.check.completed, first.check.total)
    assert.equal(callsOf(manager, 'listVersions').length, 2)
    await assert.rejects(() => h.service.update({ name: 'dsh-pluginupdate-helper', targetVersion: '1.1.0' }), /不会通过自身/)
    assert.equal((await h.service.dismissNotice()).ok, true)
    assert.equal((await h.service.snapshot()).notice.visible, false)

    const countBefore = callsOf(manager, 'listVersions').length
    const second = new PluginsUpdater(createContext(manager))
    await second.puready
    assert.equal(second.pusnapshot().startup.status, 'done')
    assert.equal(callsOf(manager, 'listVersions').length, countBefore, 'a second service instance in the same host does not re-check')
  } finally {
    await h.cleanup()
  }
})

test('version-check progress counts only installed bundles, not registry catalog entries', async () => {
  const manager = new FakeManager([
    bundle('alpha'),
    bundle('catalog-one', { installed: false }),
    bundle('catalog-two', { installed: false }),
  ])
  const gate = deferred()
  const started = deferred()
  const baseListVersions = manager.listVersions.bind(manager)
  manager.listVersions = async (name, options) => {
    if (name === 'alpha') {
      started.resolve()
      await gate.promise
    }
    return baseListVersions(name, options)
  }
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    const pending = h.service.checkAll()
    await started.promise
    const during = h.service.pusnapshot()
    assert.equal(during.check.status, 'checking')
    assert.equal(during.check.total, 1, 'the catalog is not part of the progress denominator')
    assert.equal(during.check.completed, 0)
    gate.resolve()
    await pending
    const done = h.service.pusnapshot()
    assert.equal(done.check.status, 'done')
    assert.equal(done.check.completed, 1)
    assert.equal(done.check.total, 1)
    assert.deepEqual(callsOf(manager, 'listVersions').map((call) => call.name), ['alpha'])
  } finally {
    await h.cleanup()
  }
})

test('disposing while waiting for build approval stops the rest of the batch', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta')])
  manager.updateHook = (name) => name === 'alpha'
    ? { application: 'failed', pendingBuilds: ['native-build'] }
    : { application: 'applied', to: '1.1.0' }
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    await h.service.updateAll()
    await waitFor(() => h.service.pusnapshot().pendingApproval, 'waiting for approval before disposal')
    h.ctx.dispose()
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'disposed job finish')
    const snapshot = h.service.pusnapshot()
    assert.equal(snapshot.job.status, 'cancelled')
    assert.equal(jobItem(snapshot, 'alpha').status, 'cancelled')
    assert.equal(jobItem(snapshot, 'beta').status, 'cancelled')
    assert.match(jobItem(snapshot, 'beta').message, /更新器已卸载或重新加载/)
    assert.deepEqual(callsOf(manager, 'updateBundle').map((call) => call.name), ['alpha'],
      'the old disposed instance must not schedule beta')
  } finally {
    await h.cleanup()
  }
})

test('updateAll updates sequential items with real-time phases and stops after restart-required', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta'), bundle('gamma')])
  let alphaStarted
  let betaStarted
  const alphaCall = deferred()
  const betaCall = deferred()
  manager.updateHook = (name, targetVersion, options) => {
    if (name === 'alpha') { alphaStarted = { targetVersion, options }; return alphaCall.promise }
    if (name === 'beta') { betaStarted = { targetVersion, options }; return betaCall.promise }
    return { application: 'applied', to: targetVersion }
  }
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    await h.service.updateAll()
    await waitFor(() => alphaStarted, 'alpha update call')
    assert.equal(alphaStarted.targetVersion, '1.1.0')
    assert.equal(typeof alphaStarted.options.requestId, 'string')
    assert.equal('approvedBuilds' in alphaStarted.options, false)
    assert.deepEqual(callsOf(manager, 'updateBundle').map((call) => call.name), ['alpha'])

    manager.emit('plugin-manager/update-state', { requestId: 'wrong', step: 'removing' })
    assert.equal(jobItem(h.service.pusnapshot(), 'alpha').phase, 'checking')
    manager.emit('plugin-manager/update-state', { requestId: alphaStarted.options.requestId, step: 'removing' })
    assert.equal(jobItem(h.service.pusnapshot(), 'alpha').phase, 'removing')
    assert.match(jobItem(h.service.pusnapshot(), 'alpha').message, /移除旧版本/)
    assert.equal(jobItem(h.service.pusnapshot(), 'beta').status, 'queued')

    manager.bundles.get('alpha').version = '1.1.0'
    alphaCall.resolve({ application: 'applied', from: '1.0.0', to: '1.1.0' })
    await waitFor(() => betaStarted, 'beta update call')
    const middle = await h.service.snapshot()
    assert.equal(jobItem(middle, 'alpha').status, 'succeeded')
    assert.equal(jobItem(middle, 'alpha').afterVersion, '1.1.0')
    assert.equal(jobItem(middle, 'beta').status, 'running')
    assert.equal(jobItem(middle, 'gamma').status, 'queued')
    assert.equal(middle.rows.find((row) => row.name === 'alpha').check.status, 'unchecked')
    assert.equal(middle.updatesCount, 2, 'inventory is refreshed after the whole job, not after each item')

    manager.bundles.get('beta').version = '1.1.0'
    betaCall.resolve({ application: 'restart-required', restartReason: 'main entry' })
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'job finish')
    const end = await h.service.snapshot()
    assert.equal(end.job.status, 'completed-with-errors')
    assert.equal(jobItem(end, 'alpha').status, 'succeeded')
    assert.equal(jobItem(end, 'beta').status, 'restart-required')
    assert.match(jobItem(end, 'beta').message, /main entry/)
    assert.equal(jobItem(end, 'gamma').status, 'skipped')
    assert.match(jobItem(end, 'gamma').message, /需要重启/)
    assert.deepEqual(callsOf(manager, 'updateBundle').map((call) => call.name), ['alpha', 'beta'])
    assert.equal(end.busy, false)
  } finally {
    await h.cleanup()
  }
})

test('update request validation and busy guards reject stale or self targets', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta')])
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    await assert.rejects(() => h.service.update({ name: 'alpha', targetVersion: '9.9.9' }), /目标版本已经变化/)
    await assert.rejects(() => h.service.update({ name: 'missing', targetVersion: '1.1.0' }), /当前不可更新/)
    await assert.rejects(() => h.service.update({ name: '', targetVersion: '1.1.0' }), /缺少要更新/)
    const gate = deferred()
    const started = deferred()
    manager.updateHook = (name) => {
      if (name === 'alpha') { started.resolve(); return gate.promise }
      return { application: 'applied', to: '1.1.0' }
    }
    await h.service.update({ name: 'alpha', targetVersion: '1.1.0' })
    await started.promise
    assert.equal((await h.service.snapshot()).busy, true)
    await assert.rejects(() => h.service.update({ name: 'beta', targetVersion: '1.1.0' }), /已有批次正在执行/)
    await assert.rejects(() => h.service.updateAll(), /已有批次正在执行/)
    await assert.rejects(() => h.service.installBundle({ specs: ['x'] }), /已有批次正在执行/)
    await assert.rejects(() => h.service.checkAll(), /正在执行安装或更新批次/)
    await assert.rejects(() => h.service.setChannel({ channel: 'beta' }), /批次执行期间不能切换/)
    gate.resolve({ application: 'applied' })
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'first update finish')
  } finally {
    await h.cleanup()
  }
})

test('install preflight accepts only bundles and aggregates refusals', async () => {
  const manager = new FakeManager()
  manager.inspectHook = (spec) => {
    if (spec === 'tool') return { status: 'accepted', kind: 'npm', name: 'tool', version: '1.0.0', bundle: false }
    if (spec === 'broken') return { status: 'refused', problem: 'invalid-spec', reason: 'bad spec' }
    if (spec === 'throws') throw new Error('registry unreachable')
    return { status: 'accepted', kind: 'npm', name: 'good', version: '2.0.0', bundle: true, registry: 'https://registry.example' }
  }
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    const report = await h.service.inspectSpecs({ specs: [' good ', 'good', 'tool', 'broken', 'throws'] })
    assert.deepEqual(report.results.map((row) => row.spec), ['good', 'tool', 'broken', 'throws'])
    assert.deepEqual(report.results.map((row) => row.installable), [true, false, false, false])
    assert.equal(report.acceptedCount, 1)
    assert.equal(report.results[0].version, '2.0.0')
    assert.equal(report.results[2].reason, 'bad spec')
    assert.match(report.results[3].reason, /registry unreachable/)

    await assert.rejects(() => h.service.inspectSpecs({ specs: [] }), /至少一个/)
    await assert.rejects(() => h.service.inspectSpecs({ specs: ['ok', '--registry=https://evil'] }), /选项前缀/)
    await assert.rejects(() => h.service.inspectSpecs({ specs: Array.from({ length: 31 }, (_, i) => `p${i}`) }), /最多安装 30/)
    await assert.rejects(() => h.service.inspectSpecs({ specs: [42] }), /必须是字符串/)
    await assert.rejects(() => h.service.inspectSpecs({ specs: ['x'.repeat(513)] }), /不能超过 512/)
    await assert.rejects(() => h.service.installBundle({ specs: ['tool', 'broken'] }), /安装前预检未通过/)
    assert.equal(h.service.pusnapshot().job, null)

    // A refused preflight entry stays in the batch as skipped, so the summary
    // must not pretend that every item succeeded.
    await h.service.installBundle({ specs: ['tool', 'good'] })
    await waitFor(() => h.service.pusnapshot().job && h.service.pusnapshot().job.status !== 'running', 'mixed preflight finish')
    const mixed = await h.service.snapshot()
    assert.equal(mixed.job.status, 'completed')
    assert.equal(jobItem(mixed, 'tool').status, 'skipped')
    assert.match(jobItem(mixed, 'tool').message, /安装前预检未通过/)
    assert.equal(jobItem(mixed, 'good').status, 'succeeded')
    assert.deepEqual(mixed.job.summary, {
      total: 2, succeeded: 1, failed: 0, restartRequired: 0, skipped: 1, cancelled: 0,
    })
  } finally {
    await h.cleanup()
  }
})

test('batch install streams native progress, requests exact build approval, and retries with approval', async () => {
  const manager = new FakeManager()
  const firstStarted = deferred()
  const firstResult = deferred()
  const installs = []
  manager.installHook = (spec, options) => {
    installs.push({ spec, options })
    if (installs.length === 1) { firstStarted.resolve(); return firstResult.promise }
    return { application: 'applied', version: '2.0.0' }
  }
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    await h.service.installBundle({ specs: ['good', 'other'] })
    await firstStarted.promise
    assert.deepEqual(installs.map((call) => call.spec), ['good'])
    assert.deepEqual(installs[0].options.expected, { name: 'good', version: '2.0.0' })
    assert.equal(installs[0].options.saveExact, true)
    assert.equal(installs[0].options.registry, 'https://registry.npmjs.org')
    const running = await h.service.snapshot()
    assert.equal(jobItem(running, 'good').status, 'running')
    assert.equal(jobItem(running, 'good').phase, 'installing')
    assert.equal(jobItem(running, 'other').status, 'queued')
    manager.emit('plugin-manager/install-state', {
      requestId: installs[0].options.requestId, phase: 'installing', attempt: { index: 1, total: 2, registry: 'https://registry.example' },
    })
    assert.match(jobItem(h.service.pusnapshot(), 'good').message, /源 1\/2，https:\/\/registry\.example/)
    manager.emit('plugin-manager/install-state', { requestId: installs[0].options.requestId, phase: 'applying' })
    assert.equal(jobItem(h.service.pusnapshot(), 'good').phase, 'applying')

    const required = resolvedWait()
    firstResult.resolve({ application: 'failed', pendingBuilds: ['esbuild', 'sharp'] })
    await required.until(() => h.service.pusnapshot().pendingApproval, 'pending approval')
    const waiting = await h.service.snapshot()
    const approval = waiting.pendingApproval
    assert.deepEqual(approval.builds, ['esbuild', 'sharp'])
    assert.equal(jobItem(waiting, 'good').status, 'waiting-approval')
    assert.deepEqual(jobItem(waiting, 'good').pendingBuilds, ['esbuild', 'sharp'])
    assert.equal(installs.length, 1)

    await assert.rejects(() => h.service.approveBuilds({ itemId: 'wrong', builds: ['esbuild', 'sharp'] }), /已经变化/)
    await assert.rejects(() => h.service.approveBuilds({ itemId: approval.itemId, builds: ['esbuild'] }), /全部待处理/)
    await assert.rejects(() => h.service.approveBuilds({ itemId: approval.itemId, builds: ['esbuild', 'other'] }), /全部待处理/)
    assert.equal((await h.service.approveBuilds({ itemId: approval.itemId, builds: ['sharp', 'esbuild', 'sharp'] })).ok, true)

    await waitFor(() => installs.length === 2 && installs[1].options.approvedBuilds, 'approved retry')
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'second item and finish')
    assert.equal(installs.length, 3)
    assert.deepEqual([...installs[1].options.approvedBuilds].sort(), ['esbuild', 'sharp'])
    assert.equal(installs[1].options.requestId, installs[0].options.requestId, 'one request id names the whole item across approval retries')
    const done = await h.service.snapshot()
    assert.equal(done.job.status, 'completed')
    assert.equal(jobItem(done, 'good').status, 'succeeded')
    assert.equal(jobItem(done, 'other').status, 'succeeded')
    assert.equal(jobItem(done, 'good').afterVersion, '2.0.0')
    assert.equal(done.pendingApproval, null)
    // One inspect was done by installBundle for each spec during construction.
    assert.equal(callsOf(manager, 'inspect').length, 2)
  } finally {
    await h.cleanup()
  }
})

// A tiny helper so assertions can wait for a changing predicate without
// bringing in another dependency.
function resolvedWait() {
  const until = async (predicate, label) => waitFor(predicate, label)
  return { until }
}

test('build approval retries pass only new names each round and skipping never calls native install', async () => {
  const manager = new FakeManager()
  const installs = []
  const alreadyApproved = new Set()
  manager.installHook = (spec, options) => {
    installs.push(options)
    // Match native approveBuilds(): a name is accepted only while undecided.
    if ((options.approvedBuilds ?? []).some((name) => alreadyApproved.has(name))) {
      throw new Error('stale-approval')
    }
    for (const name of options.approvedBuilds ?? []) alreadyApproved.add(name)
    if (installs.length === 1) return { application: 'failed', pendingBuilds: ['a'] }
    if (installs.length === 2) return { application: 'failed', pendingBuilds: ['b'] }
    return { application: 'applied', version: '2.0.0' }
  }
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    await h.service.installBundle({ specs: ['good'] })
    await waitFor(() => h.service.pusnapshot().pendingApproval?.builds[0] === 'a', 'approval a')
    let approval = h.service.pusnapshot().pendingApproval
    await h.service.approveBuilds({ itemId: approval.itemId, builds: ['a'] })
    await waitFor(() => h.service.pusnapshot().pendingApproval?.builds[0] === 'b' && installs.length === 2, 'approval b')
    approval = h.service.pusnapshot().pendingApproval
    await h.service.approveBuilds({ itemId: approval.itemId, builds: ['b'] })
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'accumulated approval finish')
    assert.deepEqual(installs.map((options) => options.approvedBuilds ?? []), [[], ['a'], ['b']])
    assert.equal(h.service.pusnapshot().job.items[0].status, 'succeeded')
    assert.deepEqual(jobItem(h.service.pusnapshot(), 'good').approvedBuilds, ['a', 'b'], 'the display still lists both approvals')

    const secondManager = new FakeManager()
    secondManager.installHook = () => ({ application: 'failed', pendingBuilds: ['native-build'] })
    const h2 = await createHarness(PluginsUpdater, { manager: secondManager })
    try {
      await h2.service.installBundle({ specs: ['good'] })
      await waitFor(() => h2.service.pusnapshot().pendingApproval, 'second approval')
      const skip = h2.service.pusnapshot().pendingApproval
      await assert.rejects(() => h2.service.skipItem({ itemId: 'wrong' }), /已经变化/)
      assert.equal((await h2.service.skipItem({ itemId: skip.itemId })).ok, true)
      await waitFor(() => h2.service.pusnapshot().job.status !== 'running', 'skip finish')
      assert.equal(callsOf(secondManager, 'installBundle').length, 1)
      assert.equal(h2.service.pusnapshot().job.items[0].status, 'skipped')
      assert.match(h2.service.pusnapshot().job.items[0].message, /未批准构建脚本/)
    } finally {
      await h2.cleanup()
    }
  } finally {
    await h.cleanup()
  }
})

test('batch disable/enable and remove use native APIs, skip no-ops, and reject protected items', async () => {
  const manager = new FakeManager([
    bundle('a'), bundle('b', { enabled: false }), bundle('c', { readOnlyReason: 'DSH managed', removable: false }),
    bundle('dsh-pluginupdate-helper', { update: 'link', removable: false }),
  ])
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    await h.service.setEnabled({ names: ['a', 'b'], enabled: false })
    await waitFor(() => h.service.pusnapshot().job && h.service.pusnapshot().job.status !== 'running', 'disable batch')
    let snap = await h.service.snapshot()
    assert.equal(snap.job.kind, 'disable')
    assert.equal(jobItem(snap, 'a').status, 'succeeded')
    assert.equal(jobItem(snap, 'b').status, 'skipped')
    assert.match(jobItem(snap, 'b').message, /已经处于关闭状态/)
    assert.deepEqual(callsOf(manager, 'setBundleEnabled'), [{ method: 'setBundleEnabled', name: 'a', enabled: false }])
    assert.equal(snap.rows.find((row) => row.name === 'a').enabled, false)
    assert.equal(snap.rows.find((row) => row.name === 'b').enabled, false)
    assert.equal(snap.rows.find((row) => row.name === 'c').toggleable, false)
    assert.equal(snap.rows.find((row) => row.name === 'dsh-pluginupdate-helper').toggleable, false)

    await h.service.setEnabled({ names: ['a'], enabled: true })
    await waitFor(() => h.service.pusnapshot().job.kind === 'enable' && h.service.pusnapshot().job.status !== 'running', 'enable')
    assert.equal(h.service.pusnapshot().rows.find((row) => row.name === 'a').enabled, true)
    await assert.rejects(() => h.service.setEnabled({ names: ['c'], enabled: false }), /不可关闭/)
    await assert.rejects(() => h.service.setEnabled({ names: ['dsh-pluginupdate-helper'], enabled: false }), /不可关闭/)
    await assert.rejects(() => h.service.setEnabled({ names: ['a'], enabled: 'no' }), /enabled 布尔值/)
    await assert.rejects(() => h.service.setEnabled({ names: [], enabled: true }), /至少一个/)
    await assert.rejects(() => h.service.removeBundle({ names: ['c'] }), /不可删除/)
    await assert.rejects(() => h.service.removeBundle({ names: ['dsh-pluginupdate-helper'] }), /不可删除/)

    const beforeBatch = callsOf(manager, 'setBundleEnabled').length
    const noop = await h.service.setEnabled({ names: ['a'], enabled: true })
    assert.equal(noop.job.kind, 'enable')
    assert.equal(noop.busy, false)
    assert.equal(callsOf(manager, 'setBundleEnabled').length, beforeBatch)

    await h.service.removeBundle({ names: ['b'] })
    await waitFor(() => h.service.pusnapshot().job.kind === 'remove' && h.service.pusnapshot().job.status !== 'running', 'remove batch')
    snap = await h.service.snapshot()
    assert.equal(snap.job.status, 'completed')
    assert.equal(snap.rows.some((row) => row.name === 'b'), false)
    assert.equal(callsOf(manager, 'removeBundle').length, 1)
  } finally {
    await h.cleanup()
  }
})

test('shipped official bundles are listed and batch-toggleable but stay non-removable and non-updatable', async () => {
  const manager = new FakeManager([
    bundle('shipped', {
      installed: false, official: true, availability: 'installation', removable: false,
      enabled: false, update: undefined, listedByDefault: undefined,
    }),
    bundle('dependency'),
  ])
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    let snap = await h.service.snapshot()
    const shipped = snap.rows.find((row) => row.name === 'shipped')
    assert.equal(shipped.listed, true)
    assert.equal(shipped.installed, false)
    assert.equal(shipped.toggleable, true)
    assert.equal(shipped.removable, false)
    assert.equal(shipped.canUpdate, false)

    await h.service.setEnabled({ names: ['shipped'], enabled: true })
    await waitFor(() => h.service.pusnapshot().job && h.service.pusnapshot().job.status !== 'running', 'built-in enable')
    snap = await h.service.snapshot()
    assert.equal(jobItem(snap, 'shipped').status, 'succeeded')
    assert.equal(snap.rows.find((row) => row.name === 'shipped').enabled, true)
    assert.deepEqual(callsOf(manager, 'setBundleEnabled'), [{ method: 'setBundleEnabled', name: 'shipped', enabled: true }])
    await assert.rejects(() => h.service.removeBundle({ names: ['shipped'] }), /不可删除/)
  } finally {
    await h.cleanup()
  }
})

test('cancel stops queued work and reports native too-late responses', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta')])
  let started
  let cancelledWith
  const gate = deferred()
  manager.updateHook = (name) => {
    if (name === 'alpha') {
      return new Promise((resolve) => { started = resolve; gate.promise.then(resolve) })
    }
    return { application: 'applied', to: '1.1.0' }
  }
  manager.cancelInstall = async (requestId) => {
    cancelledWith = requestId
    return { status: 'too-late' }
  }
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    await h.service.updateAll()
    await waitFor(() => started, 'first update running')
    const requestId = callsOf(manager, 'updateBundle')[0].options.requestId
    await h.service.cancel()
    await waitFor(() => cancelledWith, 'native cancel call')
    const stopping = await h.service.snapshot()
    assert.equal(stopping.job.cancelRequested, true)
    assert.equal(stopping.job.items[0].status, 'running')
    assert.match(stopping.job.items[0].message, /取消请求到达太晚/)
    assert.equal(stopping.job.items[1].status, 'cancelled')
    assert.equal(cancelledWith, requestId)
    assert.deepEqual(callsOf(manager, 'updateBundle').map((call) => call.name), ['alpha'])
    gate.resolve()
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'cancelled job finish')
    assert.equal(h.service.pusnapshot().job.status, 'cancelled')
    // Cancelling a finished job is a harmless snapshot read.
    assert.equal((await h.service.cancel()).job.status, 'cancelled')
  } finally {
    await h.cleanup()
  }
})

test('a failed rollback stops the remaining queue and reports the danger explicitly', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta')])
  manager.updateHook = () => ({
    application: 'failed', restore: { application: 'failed' }, error: { diagnostic: 'native exploded' },
  })
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    await h.service.updateAll()
    await waitFor(() => h.service.pusnapshot().job.status !== 'running', 'failed update finish')
    const snap = await h.service.snapshot()
    assert.equal(snap.job.status, 'completed-with-errors')
    assert.equal(snap.job.items[0].status, 'failed')
    assert.match(snap.job.items[0].message, /native exploded/)
    assert.match(snap.job.items[0].message, /回滚旧版本也未成功/)
    assert.equal(snap.job.items[0].restoreFailed, true)
    assert.equal(snap.job.items[1].status, 'skipped')
    assert.match(snap.job.items[1].message, /回滚未成功/)
    assert.deepEqual(callsOf(manager, 'updateBundle').map((call) => call.name), ['alpha'])
  } finally {
    await h.cleanup()
  }
})

test('checkAll and channel changes update snapshots and persist preference', async () => {
  const manager = new FakeManager([bundle('alpha')])
  manager.listVersions = async (name, options) => {
    manager.calls.push({ method: 'listVersions', name, options })
    return {
      status: 'listed', installed: '1.0.0', omitted: 0, registry: 'https://registry.example',
      versions: [{ version: '1.5.0-beta.1', bundle: true, prerelease: true }],
    }
  }
  const h = await createHarness(PluginsUpdater, { manager, startup: true })
  try {
    await waitFor(() => h.service.pusnapshot().check.status === 'done', 'stable startup check')
    assert.equal(h.service.pusnapshot().rows[0].check.status, 'up-to-date')
    assert.equal(h.service.pusnapshot().notice.foundCount, 0)
    const beta = await h.service.setChannel({ channel: 'beta' })
    assert.equal(beta.channel, 'beta')
    assert.equal(beta.rows[0].check.status, 'update-available')
    assert.equal(beta.rows[0].check.targetVersion, '1.5.0-beta.1')
    assert.equal(beta.notice.visible, true)
    assert.deepEqual(beta.notice.names, ['alpha'])
    assert.equal(JSON.parse(await (await import('node:fs/promises')).readFile(h.home + '/plugins-updater/settings.json', 'utf8')).channel, 'beta')
    await assert.rejects(() => h.service.setChannel({ channel: 'nightly' }), /只能是稳定版/)
    const explicit = await h.service.checkAll()
    assert.equal(explicit.check.status, 'done')
    assert.equal(explicit.rows[0].check.targetVersion, '1.5.0-beta.1')
  } finally {
    await h.cleanup()
  }
})

test('checked versions and notice entries expire after an external update or source change', async () => {
  const manager = new FakeManager([bundle('alpha'), bundle('beta')])
  const h = await startedHarness([...manager.bundles.values()], { manager })
  try {
    let snap = await h.service.snapshot()
    assert.equal(snap.updatesCount, 2)
    assert.deepEqual(snap.notice.names, ['alpha', 'beta'])

    // The user updated alpha from the official page. The registry check still
    // remembers 1.0.0, so it must no longer look actionable after a refresh.
    manager.bundles.get('alpha').version = '1.1.0'
    snap = await h.service.refresh()
    assert.equal(snap.rows.find((row) => row.name === 'alpha').check.status, 'unchecked')
    assert.equal(snap.rows.find((row) => row.name === 'alpha').canUpdate, false)
    assert.equal(snap.updatesCount, 1)
    assert.deepEqual(snap.notice.names, ['beta'])
    assert.equal(snap.notice.foundCount, 1)
    await assert.rejects(() => h.service.update({ name: 'alpha', targetVersion: '1.1.0' }), /当前不可更新/)

    // Moving the last target to a Git source makes its registry check stale.
    manager.bundles.get('beta').update = 'git'
    snap = await h.service.refresh()
    assert.equal(snap.updatesCount, 0)
    assert.equal(snap.notice.visible, false)
    assert.equal(snap.notice.foundCount, 0)
    assert.deepEqual(snap.notice.names, [])
    await assert.rejects(() => h.service.updateAll(), /当前没有可自动更新的组合包/)
  } finally {
    await h.cleanup()
  }
})

test('changed events refresh inventory and failed refreshes surface in the snapshot', async () => {
  const manager = new FakeManager([bundle('alpha')])
  const h = await createHarness(PluginsUpdater, { manager })
  try {
    assert.equal((await h.service.snapshot()).rows.length, 1)
    manager.bundles.set('beta', bundle('beta'))
    h.ctx.emit('plugin-manager/changed')
    await waitFor(() => h.service.pusnapshot().rows.length === 2, 'event-driven refresh')
    manager.listBundles = async () => { throw new Error('inventory unavailable') }
    const failed = await h.service.refresh()
    assert.equal(failed.inventory.status, 'error')
    assert.match(failed.inventory.error, /inventory unavailable/)
    await assert.rejects(() => h.service.update({ name: 'alpha', targetVersion: '1.1.0' }), /当前不可更新/)
  } finally {
    await h.cleanup()
  }
})
