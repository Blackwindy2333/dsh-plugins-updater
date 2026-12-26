/**
 * Pure rules shared by the updater host and its tests.
 *
 * Nothing in this module performs I/O or calls a plugin-manager mutator.
 */

export const SELF_NAME = 'dsh-pluginupdate-helper'
export const CHANNELS = Object.freeze(['stable', 'beta'])
export const DEFAULT_CHANNEL = 'stable'

/** @param {unknown} value */
export function isChannel(value) {
  return value === 'stable' || value === 'beta'
}

/** @param {unknown} name */
export function isSelf(name) {
  return name === SELF_NAME
}

/**
 * Pick the newest eligible version for a channel from DSH's newest-first list.
 * Stable excludes prereleases; beta admits them. Both exclude deprecated,
 * non-bundle and DSH-incompatible releases.
 *
 * @param {readonly any[]} versions
 * @param {'stable'|'beta'} channel
 */
export function chooseCandidate(versions, channel) {
  for (const version of Array.isArray(versions) ? versions : []) {
    if (!version || version.bundle !== true) continue
    if (version.incompatible) continue
    if (version.deprecated) continue
    if (channel === 'stable' && version.prerelease) continue
    if (typeof version.version !== 'string' || version.version.length === 0) continue
    return version
  }
  return null
}

/**
 * Turn a native PluginVersionList into one row state.
 *
 * @param {string} name
 * @param {any} list
 * @param {'stable'|'beta'} channel
 */
export function evaluateVersionList(name, list, channel) {
  if (!list || typeof list !== 'object') {
    return { status: 'error', message: 'DSH 没有返回版本信息。' }
  }
  if (list.status === 'refused') {
    const detail = typeof list.reason === 'string' && list.reason.trim() ? `：${list.reason.trim()}` : ''
    if (list.problem === 'not-updatable') {
      return { status: 'manual', message: '非 DSH 注册表来源，DSH 不提供版本检查；请在官方插件详情页手动处理。' }
    }
    if (list.problem === 'not-found') {
      return { status: 'error', message: `DSH 默认源中找不到该组合包${detail}` }
    }
    if (list.problem === 'network') {
      return { status: 'error', message: `无法访问 DSH 默认更新源${detail}` }
    }
    return { status: 'error', message: `版本检查失败${detail}` }
  }
  if (list.status !== 'listed' || !Array.isArray(list.versions)) {
    return { status: 'error', message: 'DSH 返回了无法识别的版本结果。' }
  }
  const candidate = chooseCandidate(list.versions, channel)
  const omitted = Number.isInteger(list.omitted) && list.omitted > 0 ? list.omitted : 0
  if (candidate) {
    return {
      status: 'update-available',
      latestVersion: candidate.version,
      targetVersion: candidate.version,
      registry: list.registry ?? null,
      publishedAt: candidate.publishedAt ?? null,
      prerelease: candidate.prerelease === true,
      tags: Array.isArray(candidate.tags) ? candidate.tags : [],
      installed: list.installed,
      channel,
      omitted,
      self: isSelf(name),
      message: isSelf(name)
        ? `自身有新版本 ${candidate.version}，本插件只提示，不会自动更新；请在官方插件页手动更新。`
        : channel === 'beta'
          ? `测试版通道可更新到 ${candidate.version}`
          : `稳定版通道可更新到 ${candidate.version}`,
    }
  }
  if (omitted > 0) {
    return {
      status: 'unknown',
      installed: list.installed,
      channel,
      omitted,
      message: `当前通道在 DSH 返回的前 ${list.versions.length} 个新版本中没有合适版本，另有 ${omitted} 个未返回；请到官方插件详情页确认。`,
    }
  }
  return {
    status: 'up-to-date',
    installed: list.installed,
    channel,
    omitted: 0,
    message: channel === 'beta'
      ? '已是测试版通道可用的最新版本。'
      : '已是稳定版通道的最新版本。',
  }
}

/**
 * Decide whether a row can be offered a native update.
 * The self bundle is explicitly excluded from every mutating flow.
 *
 * @param {any} bundle
 * @param {any} check
 */
export function canUpdate(bundle, check) {
  return Boolean(
    bundle
    && bundle.installed === true
    && bundle.availability !== 'missing'
    && bundle.update === 'registry'
    && !isSelf(bundle.name)
    && check?.status === 'update-available'
    && typeof check.targetVersion === 'string'
    && typeof bundle.version === 'string',
  )
}

/** @param {any} bundle */
export function canRemove(bundle) {
  return Boolean(bundle && bundle.installed === true && bundle.removable === true && !isSelf(bundle.name) && bundle.availability !== 'missing')
}

/** @param {any} bundle */
export function canToggle(bundle) {
  // DSH can toggle any installed bundle that does not protect plugin
  // management: profile dependencies, bundled optional plugins and plugins
  // shipped with the installation all use the same native setBundleEnabled.
  return Boolean(
    bundle
    && (bundle.installed === true || bundle.official === true)
    && !isSelf(bundle.name)
    && bundle.availability !== 'missing'
    && !bundle.readOnlyReason,
  )
}

/**
 * Whether a bundle is shipped with DSH rather than installed as a profile
 * dependency. These entries are manageable but never registry update targets.
 *
 * @param {any} bundle
 */
export function isShippedBundle(bundle) {
  return Boolean(bundle && bundle.official === true && bundle.installed !== true)
}

/**
 * Merge native inventory + checks + live job into the row shape rendered by the client.
 * This is deliberately pure so every status reason can be unit-tested.
 *
 * @param {any[]} bundles
 * @param {Record<string, any>} checks
 * @param {any} job
 */
export function projectRows(bundles, checks, job) {
  return (Array.isArray(bundles) ? bundles : []).map((bundle) => {
    const observedCheck = checks?.[bundle.name]
    const shippedBuiltin = isShippedBundle(bundle)
    const check = observedCheck ?? (shippedBuiltin
      ? { status: 'shipped', message: '随 DSH 提供，不通过注册表检查版本或自动更新。' }
      : { status: 'unchecked', message: '尚未检查。' })
    const item = job?.items?.find((entry) => entry.name === bundle.name && entry.status !== 'queued') ?? null
    const self = isSelf(bundle.name)
    // Match the native Installed page: a profile dependency is always listed;
    // a shipped/optional official bundle is listed when it is shown by default,
    // selected in the profile, or has a running row. Catalog entries that are
    // only available to install are not listed.
    const officialAvailable = bundle.official === true && bundle.availability !== 'missing'
    const officialRunning = Array.isArray(bundle.rows) && bundle.rows.some((row) => row?.enabled === true)
    const listed = bundle.installed === true
      || (officialAvailable && (bundle.listedByDefault !== false || bundle.enabled === true || officialRunning))
    return {
      name: bundle.name,
      version: bundle.version ?? null,
      title: typeof bundle.meta?.title === 'string' ? bundle.meta.title : bundle.name,
      description: bundle.description ?? (typeof bundle.meta?.description === 'string' ? bundle.meta.description : ''),
      enabled: bundle.enabled === true,
      official: bundle.official === true,
      installed: bundle.installed === true,
      listed,
      shipped: shippedBuiltin,
      availability: bundle.availability,
      removable: canRemove(bundle),
      toggleable: canToggle(bundle),
      updateMode: bundle.update ?? null,
      self,
      source: self ? null : (bundle.source ?? null),
      readOnlyReason: bundle.readOnlyReason ?? null,
      error: bundle.error ? { code: bundle.error.code, diagnostic: bundle.error.diagnostic ?? null } : null,
      check: self && check.status === 'update-available'
        ? { ...check, message: check.message }
        : check,
      canUpdate: canUpdate(bundle, check),
      live: item ? {
        id: item.id,
        status: item.status,
        phase: item.phase ?? null,
        message: item.message ?? null,
        error: item.error ?? null,
      } : null,
    }
  })
}

/**
 * Return the ordered update targets from the current view. Self is filtered
 * here and again by the host preflight/executor.
 *
 * @param {any[]} rows
 */
export function updatableRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row && row.canUpdate === true && row.self !== true)
}

/**
 * Human-readable outcome for a native ChangeResult or PluginUpdateResult.
 *
 * @param {any} result
 */
export function describeMutationResult(result) {
  if (!result || typeof result !== 'object') {
    return { status: 'failed', message: 'DSH 没有返回操作结果，无法确认是否成功。', rawApplication: null }
  }
  const application = result.application ?? result.result?.application ?? null
  const error = result.error ?? result.result?.error
  const errorMessage = error?.diagnostic || error?.message || (typeof error === 'string' ? error : '')
  const details = []
  if (result.from || result.to) details.push(`${result.from ?? '?'} → ${result.to ?? '?'}`)
  if (result.step) details.push(`阶段：${result.step}`)
  if (result.result?.stage) details.push(`操作：${result.result.stage}`)
  if (result.restore) {
    details.push(result.restore.application === 'failed'
      ? '回滚旧版本失败，请立即在官方插件页检查'
      : '已尝试恢复旧版本')
  }
  if (application === 'applied') {
    return { status: 'succeeded', message: details.join(' · ') || 'DSH 已应用更改。', rawApplication: application }
  }
  if (application === 'restart-required') {
    return { status: 'restart-required', message: `更改需要重启 DSH 后生效${result.restartReason ? `（${result.restartReason}）` : ''}。`, rawApplication: application }
  }
  if (application === 'cancelled') {
    return { status: 'cancelled', message: '操作已取消，DSH 已恢复文件。', rawApplication: application }
  }
  if (application === 'overridden') {
    return { status: 'failed', message: '更改被其他配置覆盖，未生效。', rawApplication: application }
  }
  return {
    status: 'failed',
    message: [errorMessage || error?.code || 'DSH 报告操作失败', ...details].filter(Boolean).join(' · '),
    rawApplication: application,
    pendingBuilds: Array.isArray(result.pendingBuilds) ? [...result.pendingBuilds] : [],
  }
}

/**
 * Extract pending build script names from any native result/error shape.
 *
 * @param {any} value
 */
export function pendingBuildsOf(value) {
  const candidates = [
    value?.pendingBuilds,
    value?.result?.pendingBuilds,
    value?.error?.pendingBuilds,
    value?.cause?.pendingBuilds,
    value?.details?.pendingBuilds,
  ]
  for (const list of candidates) {
    if (Array.isArray(list) && list.length > 0 && list.every((item) => typeof item === 'string')) {
      return [...new Set(list)]
    }
  }
  return []
}

/** @param {unknown} error */
export function errorText(error) {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}
