import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_CHANNEL, isChannel } from '../shared/logic.js'
import { validateGitProxy } from '../shared/git.js'

/**
 * The updater's own tiny preference document. It deliberately lives outside
 * the DSH profile so channel changes never edit DSH configuration directly.
 *
 * @param {{ home?: string, file?: string }} [options]
 */
export function createSettingsStore(options = {}) {
  const file = options.file ?? join(options.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins-updater', 'settings.json')
  let value = { channel: DEFAULT_CHANNEL, gitStartup: false, gitProxy: '' }
  let loaded = false

  async function load() {
    if (loaded) return value
    loaded = true
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      const proxy = validateGitProxy(parsed.gitProxy)
      value = {
        channel: isChannel(parsed.channel) ? parsed.channel : DEFAULT_CHANNEL,
        gitStartup: parsed.gitStartup === true,
        gitProxy: proxy.ok ? proxy.proxy : '',
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') value = { ...value }
    }
    return value
  }

  async function persist() {
    await load()
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, file)
    return value
  }

  async function setChannel(channel) {
    if (!isChannel(channel)) throw new Error('不支持的更新通道。')
    await load()
    value = { ...value, channel }
    return persist()
  }

  /**
   * Apply a partial updater-preferences patch. The proxy is write-only: an
   * empty string clears it, an absent key keeps the current value.
   *
   * @param {{ gitStartup?: boolean, gitProxy?: string }} patch
   */
  async function setPreferences(patch = {}) {
    await load()
    const next = { ...value }
    if (patch.gitStartup !== undefined) {
      if (typeof patch.gitStartup !== 'boolean') throw new Error('启动时 Git 更新检测开关必须是布尔值。')
      next.gitStartup = patch.gitStartup
    }
    if (patch.gitProxy !== undefined) {
      const checked = validateGitProxy(patch.gitProxy)
      if (!checked.ok) throw new Error(checked.error)
      next.gitProxy = checked.proxy
    }
    value = next
    return persist()
  }

  return { file, load, setChannel, setPreferences, getSnapshot: () => ({ ...value }) }
}
