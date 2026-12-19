import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEFAULT_CHANNEL, isChannel } from '../shared/logic.js'

/**
 * The updater's own tiny preference document. It deliberately lives outside
 * the DSH profile so channel changes never edit DSH configuration directly.
 *
 * @param {{ home?: string, file?: string }} [options]
 */
export function createSettingsStore(options = {}) {
  const file = options.file ?? join(options.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins-updater', 'settings.json')
  let value = { channel: DEFAULT_CHANNEL }
  let loaded = false

  async function load() {
    if (loaded) return value
    loaded = true
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'))
      value = { ...value, channel: isChannel(parsed.channel) ? parsed.channel : DEFAULT_CHANNEL }
    } catch (error) {
      if (error?.code !== 'ENOENT') value = { ...value }
    }
    return value
  }

  async function setChannel(channel) {
    if (!isChannel(channel)) throw new Error('不支持的更新通道。')
    await load()
    value = { ...value, channel }
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, file)
    return value
  }

  return { file, load, setChannel, getSnapshot: () => ({ ...value }) }
}
