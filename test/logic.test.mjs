import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SELF_NAME,
  canRemove,
  canToggle,
  canUpdate,
  chooseCandidate,
  describeMutationResult,
  evaluateVersionList,
  isShippedBundle,
  pendingBuildsOf,
  projectRows,
  updatableRows,
} from '../lib/shared/logic.js'

function bundle(name, extra = {}) {
  return {
    name, version: '1.0.0', installed: true, availability: 'available',
    enabled: true, official: false, removable: true, readOnlyReason: null,
    update: 'registry', source: 'npm', meta: { title: name, description: 'desc' }, ...extra,
  }
}

const listed = (versions, extra = {}) => ({
  status: 'listed', installed: '1.0.0', registry: 'https://registry.npmjs.org', omitted: 0, versions, ...extra,
})

test('chooseCandidate honors channel, deprecation, incompatibility and bundle flags', () => {
  const versions = [
    { version: '3.0.0', bundle: true, prerelease: true },
    { version: '2.1.0', bundle: true, incompatible: true },
    { version: '2.0.0', bundle: true, deprecated: true },
    { version: '1.9.0', bundle: false },
    { version: '', bundle: true },
    { version: '1.5.0', bundle: true, prerelease: true },
    { version: '1.2.0', bundle: true },
  ]
  assert.equal(chooseCandidate(versions, 'stable').version, '1.2.0')
  // The native list is newest-first, so beta takes the newest eligible release.
  assert.equal(chooseCandidate(versions, 'beta').version, '3.0.0')
  assert.equal(chooseCandidate([], 'stable'), null)
  assert.equal(chooseCandidate(null, 'stable'), null)
})

test('evaluateVersionList reports available updates through the chosen channel', () => {
  const stable = evaluateVersionList('alpha', listed([
    { version: '2.0.0-beta.1', bundle: true, prerelease: true },
    { version: '1.1.0', bundle: true, tags: ['latest'], publishedAt: '2026-01-01' },
  ]), 'stable')
  assert.equal(stable.status, 'update-available')
  assert.equal(stable.targetVersion, '1.1.0')
  assert.equal(stable.latestVersion, '1.1.0')
  assert.match(stable.message, /稳定版/)

  const beta = evaluateVersionList('alpha', listed([
    { version: '2.0.0-beta.1', bundle: true, prerelease: true },
  ]), 'beta')
  assert.equal(beta.targetVersion, '2.0.0-beta.1')
  assert.equal(beta.prerelease, true)
  assert.match(beta.message, /测试版/)
})

test('self updates are announced but never executable', () => {
  const check = evaluateVersionList(SELF_NAME, listed([{ version: '9.0.0', bundle: true }]), 'stable')
  assert.equal(check.status, 'update-available')
  assert.equal(check.self, true)
  assert.match(check.message, /只提示/)
  assert.equal(canUpdate(bundle(SELF_NAME), check), false)
  assert.equal(canRemove(bundle(SELF_NAME)), false)
  assert.equal(canToggle(bundle(SELF_NAME)), false)
  assert.deepEqual(updatableRows([{ ...bundle(SELF_NAME), canUpdate: true, self: true }]), [])
})

test('evaluateVersionList handles refusal, truncation, malformed payloads and up-to-date', () => {
  assert.equal(evaluateVersionList('a', { status: 'refused', problem: 'not-updatable' }, 'stable').status, 'manual')
  const missing = evaluateVersionList('a', { status: 'refused', problem: 'not-found', reason: 'gone' }, 'stable')
  assert.equal(missing.status, 'error')
  assert.match(missing.message, /gone/)
  assert.match(evaluateVersionList('a', { status: 'refused', problem: 'network' }, 'beta').message, /无法访问/)
  assert.equal(evaluateVersionList('a', null, 'stable').status, 'error')
  assert.equal(evaluateVersionList('a', { status: 'mystery' }, 'stable').status, 'error')

  const omitted = evaluateVersionList('a', listed([{ version: '2.0.0', bundle: true, prerelease: true }], { omitted: 4 }), 'stable')
  assert.equal(omitted.status, 'unknown')
  assert.match(omitted.message, /另有 4 个/)

  // DSH lists newer versions than installed; an empty newer-version list means current.
  const current = evaluateVersionList('a', listed([], { installed: '1.0.0' }), 'stable')
  assert.equal(current.status, 'up-to-date')
  assert.match(current.message, /最新版本/)
})

test('capability predicates require native provenance and installed files', () => {
  const active = bundle('a')
  const check = { status: 'update-available', targetVersion: '1.1.0' }
  assert.equal(canUpdate(active, check), true)
  assert.equal(canUpdate(active, { status: 'update-available' }), false)
  assert.equal(canUpdate({ ...active, update: 'git' }, check), false)
  assert.equal(canUpdate({ ...active, installed: false }, check), false)
  assert.equal(canUpdate({ ...active, availability: 'missing' }, check), false)
  assert.equal(canRemove({ ...active, removable: false }), false)
  assert.equal(canRemove({ ...active, availability: 'missing' }), false)
  assert.equal(canToggle({ ...active, readOnlyReason: 'protected' }), false)
  assert.equal(canToggle({ ...active, installed: false }), false)
  const shippedOfficial = {
    ...active, installed: false, official: true, availability: 'installation', removable: false,
  }
  assert.equal(canToggle(shippedOfficial), true, 'shipped official bundles are toggleable through the native manager')
  assert.equal(canToggle({ ...shippedOfficial, availability: 'missing' }), false)
  assert.equal(canToggle({ ...shippedOfficial, readOnlyReason: 'management-required' }), false)
})

test('projectRows lists manageable shipped official bundles using native Installed page semantics', () => {
  const shipped = {
    ...bundle('shipped', {
      installed: false, official: true, availability: 'installation', removable: false,
      enabled: false, update: undefined, listedByDefault: undefined,
    }),
  }
  const hidden = bundle('hidden', {
    installed: false, official: true, availability: 'installation', removable: false,
    enabled: false, update: undefined, listedByDefault: false, rows: [],
  })
  const running = bundle('running', {
    installed: false, official: true, availability: 'installation', removable: false,
    enabled: false, update: undefined, listedByDefault: false, rows: [{ enabled: true }],
  })
  const catalog = bundle('catalog', {
    installed: false, official: true, availability: 'missing', removable: false,
    enabled: false, update: undefined, listedByDefault: true,
  })
  const brokenDependency = bundle('broken-dependency', { availability: 'missing', update: undefined })
  const rows = projectRows([shipped, hidden, running, catalog, brokenDependency], {}, null)
  assert.deepEqual(rows.map((row) => [row.name, row.listed]), [
    ['shipped', true],
    ['hidden', false],
    ['running', true],
    ['catalog', false],
    ['broken-dependency', true],
  ])
  assert.equal(rows[0].installed, false)
  assert.equal(rows[0].shipped, true)
  assert.equal(rows[4].shipped, false)
  assert.equal(isShippedBundle(shipped), true)
  assert.equal(isShippedBundle(bundle('official-dependency', { official: true })), false)
  assert.equal(isShippedBundle(bundle('ordinary-dependency')), false)
  assert.equal(rows[0].toggleable, true)
  assert.equal(rows[0].removable, false)
  assert.equal(rows[0].canUpdate, false)
  assert.equal(rows[0].check.status, 'shipped', 'shipped built-ins should explain why they are not registry-checked')
  assert.match(rows[0].check.message, /随 DSH 提供/)
  assert.equal(rows[1].toggleable, true, 'DSH may still target a hidden official bundle directly; the list controls visibility')
  assert.equal(rows[2].toggleable, true)
  assert.equal(rows[3].toggleable, false)
})

test('projectRows merges check state and the live job into stable row data', () => {
  const rows = projectRows([bundle('a'), bundle(SELF_NAME, { update: 'link', removable: false })], {
    a: { status: 'update-available', targetVersion: '1.1.0', message: 'new' },
  }, {
    items: [
      { id: 'old', name: 'a', status: 'succeeded', message: 'already done' },
      { id: 'live', name: 'b', status: 'running', phase: 'installing', message: 'installing now' },
    ],
  })
  assert.equal(rows[0].canUpdate, true)
  assert.equal(rows[0].live.id, 'old')
  assert.equal(rows[1].check.status, 'unchecked')
  assert.equal(rows[1].self, true)
  assert.equal(rows[1].canUpdate, false)
  assert.deepEqual(updatableRows(rows).map((row) => row.name), ['a'])

  const rowsB = projectRows([bundle('b')], {}, { items: [{ id: 'live', name: 'b', status: 'running', phase: 'installing', message: 'installing now' }] })
  assert.deepEqual(rowsB[0].live, { id: 'live', status: 'running', phase: 'installing', message: 'installing now', error: null })
})

test('describeMutationResult maps native outcomes and rollback details', () => {
  assert.deepEqual(describeMutationResult({ application: 'applied', from: '1.0.0', to: '1.1.0' }).status, 'succeeded')
  assert.match(describeMutationResult({ application: 'applied', from: '1.0.0', to: '1.1.0' }).message, /1\.0\.0 → 1\.1\.0/)
  assert.equal(describeMutationResult({ application: 'restart-required', restartReason: 'main entry' }).status, 'restart-required')
  assert.match(describeMutationResult({ application: 'restart-required', restartReason: 'main entry' }).message, /main entry/)
  assert.equal(describeMutationResult({ application: 'cancelled' }).status, 'cancelled')
  assert.equal(describeMutationResult({ application: 'overridden' }).status, 'failed')
  assert.equal(describeMutationResult({ result: { application: 'applied' } }).rawApplication, 'applied')

  const failure = describeMutationResult({
    application: 'failed', result: { error: { code: 'E_NATIVE', diagnostic: 'boom' } }, pendingBuilds: ['a', 'b'],
    restore: { application: 'failed' },
  })
  assert.equal(failure.status, 'failed')
  assert.match(failure.message, /boom/)
  assert.match(failure.message, /回滚旧版本失败/)
  assert.deepEqual(failure.pendingBuilds, ['a', 'b'])
  assert.equal(describeMutationResult(null).status, 'failed')
})

test('pendingBuildsOf reads every supported native error shape', () => {
  assert.deepEqual(pendingBuildsOf({ pendingBuilds: ['a', 'a', 'b'] }), ['a', 'b'])
  assert.deepEqual(pendingBuildsOf({ error: { pendingBuilds: ['x'] } }), ['x'])
  assert.deepEqual(pendingBuildsOf({ cause: { pendingBuilds: ['c'] } }), ['c'])
  assert.deepEqual(pendingBuildsOf({ details: { pendingBuilds: ['d'] } }), ['d'])
  assert.deepEqual(pendingBuildsOf({ pendingBuilds: [] }), [])
  assert.deepEqual(pendingBuildsOf({ pendingBuilds: ['ok', 42] }), [])
  assert.deepEqual(pendingBuildsOf(null), [])
})
