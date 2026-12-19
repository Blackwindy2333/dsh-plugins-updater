import test from 'node:test'
import assert from 'node:assert/strict'
import { checkBundles } from '../lib/host/checker.js'
import { deferred, waitFor } from './helpers/harness.mjs'

function bundle(name, extra = {}) {
  return { name, installed: true, availability: 'available', update: 'registry', ...extra }
}

test('checkBundles only queries registry-backed installed bundles and reports progress', async () => {
  const calls = []
  const progress = []
  const manager = {
    async listVersions(name, options) {
      calls.push({ name, options })
      return {
        status: 'listed', installed: '1.0.0', omitted: 0, registry: 'https://registry.example',
        versions: [{ version: '2.0.0', bundle: true }, { version: '1.0.0', bundle: true }],
      }
    },
  }
  const bundles = [
    bundle('alpha'),
    bundle('git-plugin', { update: 'git' }),
    bundle('manual', { update: null }),
    bundle('uninstalled', { installed: false }),
    bundle('missing', { availability: 'missing' }),
  ]
  const result = await checkBundles({
    pluginManager: manager, bundles, channel: 'stable', concurrency: 2,
    onProgress: (completed, total) => progress.push([completed, total]),
  })
  assert.deepEqual(calls, [{ name: 'alpha', options: {} }])
  assert.equal(calls[0].options && Object.keys(calls[0].options).length, 0, 'no custom registry is passed')
  assert.equal(result.alpha.status, 'update-available')
  assert.equal(result.alpha.targetVersion, '2.0.0')
  assert.equal(result['git-plugin'].status, 'manual')
  assert.match(result['git-plugin'].message, /Git/)
  assert.equal(result.manual.status, 'manual')
  assert.equal(result.uninstalled.status, 'manual')
  assert.equal(result.missing.status, 'manual')
  assert.equal(progress.length, 5)
  assert.deepEqual(progress.at(-1), [5, 5])
})

test('checkBundles honors the concurrency limit', async () => {
  const pending = []
  let active = 0
  let peak = 0
  const manager = {
    listVersions(name) {
      active += 1
      peak = Math.max(peak, active)
      const gate = deferred()
      pending.push(gate)
      return gate.promise.finally(() => { active -= 1 })
    },
  }
  const bundles = ['a', 'b', 'c', 'd', 'e'].map((name) => bundle(name))
  const task = checkBundles({ pluginManager: manager, bundles, channel: 'stable', concurrency: 2 })
  await waitFor(() => pending.length === 2, 'two worker requests')
  assert.equal(peak, 2)
  pending[0].resolve({ status: 'listed', versions: [], omitted: 0, installed: '1.0.0' })
  pending[1].resolve({ status: 'listed', versions: [], omitted: 0, installed: '1.0.0' })
  await waitFor(() => pending.length === 4, 'next pair of requests')
  pending[2].resolve({ status: 'listed', versions: [], omitted: 0, installed: '1.0.0' })
  pending[3].resolve({ status: 'listed', versions: [], omitted: 0, installed: '1.0.0' })
  await waitFor(() => pending.length === 5, 'last request')
  pending[4].resolve({ status: 'listed', versions: [], omitted: 0, installed: '1.0.0' })
  const result = await task
  assert.equal(peak, 2)
  assert.equal(Object.keys(result).length, 5)
})

test('checkBundles contains thrown version-list failures per bundle', async () => {
  const manager = {
    async listVersions(name) {
      if (name === 'broken') throw new Error('registry offline')
      return { status: 'listed', versions: [], omitted: 0, installed: '1.0.0' }
    },
  }
  const result = await checkBundles({
    pluginManager: manager, bundles: [bundle('broken'), bundle('fine')], channel: 'beta',
  })
  assert.equal(result.broken.status, 'error')
  assert.match(result.broken.message, /registry offline/)
  assert.equal(result.broken.channel, 'beta')
  assert.equal(result.fine.status, 'up-to-date')
})
