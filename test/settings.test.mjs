import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSettingsStore } from '../lib/host/settings.js'

async function withHome(run) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-updater-settings-'))
  try { await run(home) } finally { await rm(home, { recursive: true, force: true }) }
}

test('settings default to stable when no file exists', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    assert.deepEqual(await store.load(), { channel: 'stable' })
    assert.deepEqual(store.getSnapshot(), { channel: 'stable' })
  })
})

test('setChannel writes atomically in the updater-owned directory and reloads', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await store.load()
    await store.setChannel('beta')
    assert.deepEqual(store.getSnapshot(), { channel: 'beta' })
    const file = join(home, 'plugins-updater', 'settings.json')
    assert.equal(store.file, file)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { channel: 'beta' })
    const second = createSettingsStore({ home })
    assert.deepEqual(await second.load(), { channel: 'beta' })
  })
})

test('invalid channels are rejected without changing the persisted value', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await assert.rejects(() => store.setChannel('nightly'), /不支持的更新通道/)
    assert.deepEqual(store.getSnapshot(), { channel: 'stable' })
  })
})

test('malformed preference files and unknown channels fall back to stable', async () => {
  await withHome(async (home) => {
    const dir = join(home, 'plugins-updater')
    const file = join(dir, 'settings.json')
    const first = createSettingsStore({ home })
    await first.setChannel('beta')

    await writeFile(file, '{not json', 'utf8')
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'stable' })
    await writeFile(file, JSON.stringify({ channel: 'nightly', other: true }), 'utf8')
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'stable' })
  })
})
