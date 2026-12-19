import { evaluateVersionList, errorText } from '../shared/logic.js'

/**
 * Check installed bundles through the native manager's version listing only.
 * No direct registry request, Git command, or mutator exists in this module.
 *
 * @param {{
 *   pluginManager: any,
 *   bundles: any[],
 *   channel: 'stable'|'beta',
 *   concurrency?: number,
 *   onProgress?: (completed:number, total:number)=>void,
 * }} input
 */
export async function checkBundles(input) {
  const { pluginManager, bundles, channel, onProgress } = input
  const concurrency = Math.max(1, Math.trunc(input.concurrency ?? 4))
  const rows = (Array.isArray(bundles) ? bundles : []).filter((bundle) => bundle)
  const results = {}
  let cursor = 0
  let completed = 0
  async function worker() {
    while (cursor < rows.length) {
      const index = cursor++
      const bundle = rows[index]
      const base = { checkedAt: Date.now(), channel }
      if (bundle.installed !== true || bundle.availability === 'missing') {
        results[bundle.name] = { ...base, status: 'manual', message: '组合包文件不可用，无法检查更新。' }
      } else if (bundle.update !== 'registry') {
        results[bundle.name] = {
          ...base,
          status: 'manual',
          message: bundle.update === 'git'
            ? 'Git 来源的更新由 DSH 官方插件页管理；本插件仅使用原生注册表检查，不执行 Git 更新。'
            : '此组合包不是 DSH 注册表来源，无法检查版本；请在官方插件详情页手动处理。',
        }
      } else {
        try {
          const list = await pluginManager.listVersions(bundle.name, {})
          results[bundle.name] = { ...base, ...evaluateVersionList(bundle.name, list, channel) }
        } catch (error) {
          results[bundle.name] = { ...base, status: 'error', message: `版本检查失败：${errorText(error)}` }
        }
      }
      completed += 1
      if (typeof onProgress === 'function') onProgress(completed, rows.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => worker()))
  return results
}
