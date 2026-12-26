import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const STARTUP_MARKER = Symbol.for('dsh-pluginupdate-helper.startup-checked')

export function bundle(name, overrides = {}) {
  return {
    name,
    version: '1.0.0',
    installed: true,
    availability: 'available',
    enabled: true,
    official: false,
    removable: true,
    readOnlyReason: null,
    update: 'registry',
    source: 'npm',
    meta: { title: name, description: `${name} bundle` },
    ...overrides,
  }
}

export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export async function waitFor(predicate, label = 'condition', timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

export class FakeManager {
  constructor(bundles = []) {
    this.bundles = new Map(bundles.map((entry) => [entry.name, structuredClone(entry)]))
    this.calls = []
    this.emit = () => {}
    this.updateHook = null
    this.installHook = null
    this.cancelInstall = async (requestId) => {
      this.calls.push({ method: 'cancelInstall', requestId })
      return { status: 'accepted' }
    }
  }

  listed(payload = {}) {
    const names = Array.isArray(payload?.names) ? new Set(payload.names) : null
    return [...this.bundles.values()]
      .filter((entry) => !names || names.has(entry.name))
      .map((entry) => structuredClone(entry))
  }

  async listBundles(payload = {}) {
    this.calls.push({ method: 'listBundles', payload })
    return this.listed(payload)
  }

  async listVersions(name, options = {}) {
    this.calls.push({ method: 'listVersions', name, options })
    const entry = this.bundles.get(name)
    const installed = entry?.version ?? null
    return {
      status: 'listed',
      installed,
      registry: 'https://registry.npmjs.org',
      omitted: 0,
      versions: entry?.versions ?? [
        { version: '1.1.0', bundle: true, prerelease: false },
        { version: '1.0.0', bundle: true, prerelease: false },
      ],
    }
  }

  async updateBundle(name, targetVersion, options) {
    this.calls.push({ method: 'updateBundle', name, targetVersion, options })
    if (this.updateHook) return this.updateHook(name, targetVersion, options)
    const entry = this.bundles.get(name)
    if (entry) entry.version = targetVersion
    return { application: 'applied', from: '1.0.0', to: targetVersion }
  }

  async inspect(spec, options) {
    this.calls.push({ method: 'inspect', spec, options })
    if (typeof this.inspectHook === 'function') return this.inspectHook(spec, options)
    if (spec === 'broken') return { status: 'refused', problem: 'invalid-spec', reason: 'bad spec' }
    if (spec === 'not-a-bundle') return { status: 'accepted', kind: 'npm', name: 'tool', version: '1.0.0', bundle: false }
    return {
      status: 'accepted', kind: 'npm', name: spec.split('@')[0], version: '2.0.0',
      bundle: true, description: 'install fixture', registry: 'https://registry.npmjs.org',
    }
  }

  async installBundle(spec, options) {
    this.calls.push({ method: 'installBundle', spec, options })
    if (this.installHook) return this.installHook(spec, options)
    return { application: 'applied', version: '2.0.0' }
  }

  async removeBundle(name) {
    this.calls.push({ method: 'removeBundle', name })
    this.bundles.delete(name)
    return { application: 'applied' }
  }

  async setBundleEnabled(name, enabled) {
    this.calls.push({ method: 'setBundleEnabled', name, enabled })
    const entry = this.bundles.get(name)
    if (entry) entry.enabled = enabled
    return { application: 'applied' }
  }
}

export function createContext(manager) {
  const listeners = new Map()
  const effects = []
  return {
    services: new Map([['pluginManager', manager]]),
    get(name) { return this.services.get(name) },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(listener)
      return () => listeners.get(event)?.delete(listener)
    },
    effect(callback) { effects.push(callback) },
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload)
    },
    dispose() {
      for (const callback of effects) callback()?.()
    },
  }
}

export async function createHarness(PluginsUpdater, input = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-updater-test-'))
  process.env.DSH_HOME = home
  const manager = input.manager ?? new FakeManager(input.bundles ?? [])
  const ctx = createContext(manager)
  if (typeof input.gitRunner === 'function') ctx.services.set('pluginsUpdaterGitRunner', input.gitRunner)
  if (input.settings) {
    await mkdir(join(home, 'plugins-updater'), { recursive: true })
    await writeFile(join(home, 'plugins-updater', 'settings.json'), JSON.stringify(input.settings), 'utf8')
  }
  manager.emit = (event, payload) => ctx.emit(event, payload)
  if (input.startup !== true) {
    globalThis[STARTUP_MARKER] = { started: true }
  } else {
    delete globalThis[STARTUP_MARKER]
  }
  const service = new PluginsUpdater(ctx)
  await service.puready
  return {
    service, manager, ctx, home,
    async cleanup() {
      ctx.dispose()
      await rm(home, { recursive: true, force: true })
    },
  }
}
