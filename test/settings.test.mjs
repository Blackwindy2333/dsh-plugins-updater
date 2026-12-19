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
    assert.deepEqual(await store.load(), { channel: 'stable', gitStartup: false, gitProxy: '' })
    assert.deepEqual(store.getSnapshot(), { channel: 'stable', gitStartup: false, gitProxy: '' })
  })
})

test('setChannel writes atomically in the updater-owned directory and reloads', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await store.load()
    await store.setChannel('beta')
    assert.deepEqual(store.getSnapshot(), { channel: 'beta', gitStartup: false, gitProxy: '' })
    const file = join(home, 'plugins-updater', 'settings.json')
    assert.equal(store.file, file)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { channel: 'beta', gitStartup: false, gitProxy: '' })
    const second = createSettingsStore({ home })
    assert.deepEqual(await second.load(), { channel: 'beta', gitStartup: false, gitProxy: '' })
  })
})

test('invalid channels are rejected without changing the persisted value', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await assert.rejects(() => store.setChannel('nightly'), /不支持的更新通道/)
    assert.deepEqual(store.getSnapshot(), { channel: 'stable', gitStartup: false, gitProxy: '' })
  })
})

test('malformed preference files and unknown channels fall back to stable', async () => {
  await withHome(async (home) => {
    const dir = join(home, 'plugins-updater')
    const file = join(dir, 'settings.json')
    const first = createSettingsStore({ home })
    await first.setChannel('beta')

    await writeFile(file, '{not json', 'utf8')
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'stable', gitStartup: false, gitProxy: '' })
    await writeFile(file, JSON.stringify({ channel: 'nightly', other: true }), 'utf8')
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'stable', gitStartup: false, gitProxy: '' })
  })
})

test('Git preferences stay opt-in, validate proxies and reload with partial updates', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await store.load()
    assert.deepEqual(await store.setPreferences({ gitStartup: true, gitProxy: ' socks5h://user:secret@proxy.example:1080 ' }), {
      channel: 'stable', gitStartup: true, gitProxy: 'socks5h://user:secret@proxy.example:1080',
    })
    await store.setPreferences({ gitStartup: false })
    assert.equal(store.getSnapshot().gitProxy, 'socks5h://user:secret@proxy.example:1080')
    await store.setChannel('beta')
    assert.equal(store.getSnapshot().gitStartup, false)
    const second = createSettingsStore({ home })
    assert.deepEqual(await second.load(), {
      channel: 'beta', gitStartup: false, gitProxy: 'socks5h://user:secret@proxy.example:1080',
    })
    await second.setPreferences({ gitProxy: '' })
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'beta', gitStartup: false, gitProxy: '' })
  })
})

test('invalid Git preferences are rejected without mutating values or writing the file', async () => {
  await withHome(async (home) => {
    const store = createSettingsStore({ home })
    await store.setPreferences({ gitProxy: 'http://proxy.example:8080', gitStartup: true })
    const before = await readFile(store.file, 'utf8')
    await assert.rejects(() => store.setPreferences({ gitProxy: 'http://proxy.example/path' }), /不能包含路径/)
    await assert.rejects(() => store.setPreferences({ gitStartup: 'yes' }), /必须是布尔值/)
    assert.deepEqual(store.getSnapshot(), { channel: 'stable', gitStartup: true, gitProxy: 'http://proxy.example:8080' })
    assert.equal(await readFile(store.file, 'utf8'), before)
  })
})

test('malformed persisted Git proxy is cleared and non-boolean startup is false', async () => {
  await withHome(async (home) => {
    const dir = join(home, 'plugins-updater')
    const file = join(dir, 'settings.json')
    const setup = createSettingsStore({ home })
    await setup.setChannel('stable')
    await writeFile(file, JSON.stringify({ channel: 'beta', gitStartup: 'true', gitProxy: 'file:///etc/passwd' }), 'utf8')
    assert.deepEqual(await createSettingsStore({ home }).load(), { channel: 'beta', gitStartup: false, gitProxy: '' })
  })
})
