import { randomUUID } from 'node:crypto'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  SELF_NAME,
  canRemove,
  canToggle,
  canUpdate,
  describeMutationResult,
  errorText,
  evaluateVersionList,
  isChannel,
  isSelf,
  pendingBuildsOf,
  projectRows,
  updatableRows,
} from './shared/logic.js'
import { checkBundles } from './host/checker.js'
import { checkGitBundles, runGitRemote } from './host/git-checker.js'
import { createSettingsStore } from './host/settings.js'
import { redactProxy } from './shared/git.js'

const MAX_SPECS = 30
const MAX_SPEC_LENGTH = 512
const STARTUP_MARKER = Symbol.for('dsh-pluginupdate-helper.startup-checked')
const UPDATE_STEP_LABELS = {
  checking: '正在核对目标版本',
  removing: '正在移除旧版本',
  installing: '正在安装新版本',
  restoring: '正在恢复旧版本',
}
const INSTALL_PHASE_LABELS = {
  installing: '正在安装',
  cancelling: '正在取消并恢复文件',
  applying: '正在应用更改',
}

/**
 * Host-side coordinator for the updater.
 *
 * The native PluginManager remains the only authority for inventory, version
 * resolution, and every mutation. This service adds durable channel choice,
 * a serial job queue, build-script confirmation, and polling snapshots.
 */
export class PluginsUpdater extends TypertRemoteService {
  static inject = ['pluginManager']

  puctx
  pupluginManager
  pusettings
  pubundles = []
  puchecks = {}
  puinventory = { status: 'loading', error: null, loadedAt: null }
  puchannel = 'stable'
  pugitStartup = false
  puproxy = ''
  pugitRunner = runGitRemote
  pugitChecks = {}
  pugitCheck = { status: 'idle', completed: 0, total: 0, error: null, checkedAt: null }
  pugitGeneration = 0
  pucheck = { status: 'idle', completed: 0, total: 0, error: null, checkedAt: null }
  pucheckGeneration = 0
  pustartup = { status: 'pending', error: null, startedAt: null, finishedAt: null }
  punotice = { visible: false, dismissed: false, names: [], gitNames: [], selfVersion: null, selfName: SELF_NAME, foundCount: 0, at: null }
  pujob = null
  puapproval = null
  puactiveRequestId = null
  pustarting = false
  purefreshGeneration = 0
  purefreshChain = Promise.resolve()
  purevision = 0
  pudisposed = false
  puready
  pureadySettled = false

  constructor(ctx) {
    super(ctx, 'pluginsUpdater')
    this.puctx = ctx
    this.pupluginManager = ctx.get('pluginManager') ?? ctx.pluginManager
    this.pusettings = createSettingsStore()
    this.pugitRunner = ctx.get?.('pluginsUpdaterGitRunner') ?? runGitRemote

    ctx.on('plugin-manager/changed', () => {
      if (!this.pudisposed) void this.purefreshInventory().catch(() => {})
    })
    ctx.on('plugin-manager/update-state', (progress) => this.puonUpdateState(progress))
    ctx.on('plugin-manager/install-state', (progress) => this.puonInstallState(progress))
    ctx.effect(() => () => {
      this.pudisposed = true
      if (this.pujob?.status === 'running') this.pujob.cancelRequested = true
      this.puresolveApproval(null)
    })

    this.puready = this.puinitialize()
  }

  // ── snapshot / read methods ────────────────────────────────────────────

  async snapshot() {
    await this.puready
    return this.pusnapshot()
  }

  async refresh() {
    await this.puready
    await this.purefreshInventory()
    return this.pusnapshot()
  }

  async inspectSpecs(payload) {
    await this.puready
    const specs = this.pureadSpecs(payload)
    const results = []
    for (const spec of specs) results.push(await this.puinspectOne(spec))
    return { results, acceptedCount: results.filter((row) => row.installable).length }
  }

  // ── explicit checks / preferences ─────────────────────────────────────

  async checkAll() {
    await this.puready
    this.puassertIdle('正在执行安装或更新批次，请等待批次结束后再检查版本。')
    await this.purunChecks({ toast: true })
    return this.pusnapshot()
  }

  /**
   * Read-only Git detection. It never performs a Git install or update; a
   * detected commit is only an actionable link to the official detail page.
   */
  async checkGit() {
    await this.puready
    this.puassertIdle('正在执行安装或更新批次，请等待批次结束后再检查 Git 更新。')
    await this.purunGitChecks({ toast: true })
    return this.pusnapshot()
  }

  async setChannel(payload) {
    await this.puready
    const channel = payload?.channel
    if (!isChannel(channel)) throw new Error('更新通道只能是稳定版（stable）或测试版（beta）。')
    this.puassertIdle('批次执行期间不能切换更新通道。')
    await this.pusettings.setChannel(channel)
    this.puchannel = channel
    this.puchecks = {}
    this.putouch()
    await this.purunChecks({ toast: true })
    return this.pusnapshot()
  }

  async setPreferences(payload) {
    await this.puready
    this.puassertIdle('批次执行期间不能修改更新设置。')
    if (this.pugitCheck.status === 'checking') throw new Error('Git 更新检测进行中，请稍后再修改 Git 设置。')
    const patch = {}
    if (payload && Object.hasOwn(payload, 'gitStartup')) patch.gitStartup = payload.gitStartup
    if (payload && Object.hasOwn(payload, 'gitProxy')) patch.gitProxy = payload.gitProxy
    if (Object.keys(patch).length === 0) throw new Error('没有可保存的更新设置。')
    const previousProxy = this.puproxy
    const stored = await this.pusettings.setPreferences(patch)
    this.pugitStartup = stored.gitStartup
    this.puproxy = stored.gitProxy
    if (this.puproxy !== previousProxy) {
      // Results obtained through a different proxy must not be presented as
      // if they were checked with the newly saved one.
      this.pugitGeneration += 1
      this.pugitChecks = {}
      this.pugitCheck = { status: 'idle', completed: 0, total: 0, error: null, checkedAt: null }
    }
    this.putouch()
    return this.pusnapshot()
  }

  // ── job starters ───────────────────────────────────────────────────────

  async update(payload) {
    await this.puready
    this.puassertIdle('已有批次正在执行，请等待其结束后再更新。')
    const name = typeof payload?.name === 'string' ? payload.name : ''
    const targetVersion = typeof payload?.targetVersion === 'string' ? payload.targetVersion : ''
    if (!name || !targetVersion) throw new Error('缺少要更新的组合包名称或目标版本。')
    if (isSelf(name)) throw new Error('本插件不会通过自身或 DSH 原生更新流程改写自身；请在官方插件页手动更新。')
    const row = this.purows().find((entry) => entry.name === name)
    if (!row || !row.canUpdate) throw new Error('该组合包当前不可更新；请重新检查版本。')
    if (row.check.targetVersion !== targetVersion) throw new Error('目标版本已经变化，请重新检查后再更新。')
    if (this.pujob?.status === 'running' || this.pustarting) throw new Error('已有批次正在启动。')
    this.pustarting = true
    try {
      const started = this.pustartJob('update', [{
        kind: 'update',
        name,
        title: row.title,
        targetVersion,
        expectedFrom: row.version,
        registry: row.check.registry ?? null,
      }])
      return this.pusnapshot()
    } finally {
      this.pustarting = false
    }
  }

  async updateAll() {
    await this.puready
    this.puassertIdle('已有批次正在执行，请等待其结束后再更新。')
    if (this.pustarting) throw new Error('已有批次正在启动。')
    const rows = updatableRows(this.purows())
    if (rows.length === 0) throw new Error('当前没有可自动更新的组合包。')
    this.pustarting = true
    try {
      this.pustartJob('update', rows.map((row) => ({
        kind: 'update',
        name: row.name,
        title: row.title,
        targetVersion: row.check.targetVersion,
        expectedFrom: row.version,
        registry: row.check.registry ?? null,
      })))
      return this.pusnapshot()
    } finally {
      this.pustarting = false
    }
  }

  async installBundle(payload) {
    await this.puready
    this.puassertIdle('已有批次正在执行，请等待其结束后再安装。')
    const specs = this.pureadSpecs(payload)
    if (this.pustarting) throw new Error('已有批次正在启动。')
    this.pustarting = true
    try {
      const items = []
      for (const spec of specs) {
        const inspection = await this.puinspectOne(spec)
        if (!inspection.installable) {
          items.push({
            kind: 'install',
            name: inspection.name || spec,
            title: inspection.name || spec,
            spec,
            status: 'skipped',
            phase: null,
            message: `安装前预检未通过：${inspection.reason || inspection.problem || 'DSH 未接受该规格'}`,
            error: null,
            beforeVersion: null,
            afterVersion: null,
            pendingBuilds: [],
            approvedBuilds: [],
          })
        } else {
          items.push({
            kind: 'install',
            name: inspection.name || spec,
            title: inspection.name || spec,
            spec,
            expectedVersion: inspection.version ?? null,
            expectedName: inspection.name ?? null,
            inspectionKind: inspection.kind ?? null,
            registry: inspection.registry ?? null,
            beforeVersion: null,
            afterVersion: null,
          })
        }
      }
      if (!items.some((item) => item.status !== 'skipped')) {
        throw new Error(items.map((item) => item.message).filter(Boolean).join('；') || '没有可安装的组合包。')
      }
      this.pustartJob('install', items)
      return this.pusnapshot()
    } finally {
      this.pustarting = false
    }
  }

  async removeBundle(payload) {
    await this.puready
    this.puassertIdle('已有批次正在执行，请等待其结束后再删除。')
    const names = this.pureadNames(payload)
    if (this.pustarting) throw new Error('已有批次正在启动。')
    this.pustarting = true
    try {
      const fresh = await this.pufreshByName(names)
      const items = []
      for (const name of names) {
        const bundle = fresh.get(name)
        if (!bundle || !canRemove(bundle)) {
          throw new Error(`组合包 ${name} 不可删除${bundle?.readOnlyReason ? `（${bundle.readOnlyReason}）` : '，可能由 DSH 安装提供、受保护或已经不存在'}。`)
        }
        items.push({ kind: 'remove', name, title: this.putitleOf(bundle), beforeVersion: bundle.version ?? null, afterVersion: null })
      }
      this.pustartJob('remove', items)
      return this.pusnapshot()
    } finally {
      this.pustarting = false
    }
  }

  async setEnabled(payload) {
    await this.puready
    this.puassertIdle('已有批次正在执行，请等待其结束后再启用或关闭。')
    const names = this.pureadNames(payload)
    const enabled = payload?.enabled
    if (typeof enabled !== 'boolean') throw new Error('缺少 enabled 布尔值。')
    if (this.pustarting) throw new Error('已有批次正在启动。')
    this.pustarting = true
    try {
      const fresh = await this.pufreshByName(names)
      const items = []
      for (const name of names) {
        const bundle = fresh.get(name)
        if (!bundle || !canToggle(bundle)) {
          throw new Error(`组合包 ${name} 不可${enabled ? '启用' : '关闭'}${bundle?.readOnlyReason ? `（${bundle.readOnlyReason}）` : '，可能受 DSH 管理保护、已经不存在或文件不可用'}。`)
        }
        if (bundle.enabled === enabled) {
          items.push({
            kind: enabled ? 'enable' : 'disable',
            name,
            title: this.putitleOf(bundle),
            status: 'skipped',
            phase: null,
            message: `组合包已经处于${enabled ? '启用' : '关闭'}状态。`,
            error: null,
            beforeVersion: bundle.version ?? null,
            afterVersion: bundle.version ?? null,
            pendingBuilds: [],
            approvedBuilds: [],
          })
        } else {
          items.push({ kind: enabled ? 'enable' : 'disable', name, title: this.putitleOf(bundle), enabled, beforeVersion: bundle.version ?? null, afterVersion: bundle.version ?? null })
        }
      }
      if (!items.some((item) => item.status !== 'skipped')) {
        // No job was started, so the returned snapshot must not carry the
        // transient "starting" guard as its busy state.
        this.pustarting = false
        return this.pusnapshot()
      }
      this.pustartJob(enabled ? 'enable' : 'disable', items)
      return this.pusnapshot()
    } finally {
      this.pustarting = false
    }
  }

  async approveBuilds(payload) {
    const approval = this.puapproval
    if (!approval) throw new Error('当前没有等待确认的构建脚本。')
    if (payload?.itemId !== approval.itemId) throw new Error('等待确认的项目已经变化，请查看弹窗中的最新状态。')
    if (!Array.isArray(payload.builds) || payload.builds.some((entry) => typeof entry !== 'string')) {
      throw new Error('批准的构建脚本名称列表无效。')
    }
    const requested = [...new Set(payload.builds)]
    if (requested.length !== approval.builds.length || requested.some((entry) => !approval.builds.includes(entry))) {
      throw new Error('只允许确认 DSH 当前列出的全部待处理构建脚本。')
    }
    this.puresolveApproval(requested)
    return { ok: true }
  }

  async skipItem(payload) {
    const approval = this.puapproval
    if (!approval) throw new Error('当前没有等待确认的项目。')
    if (payload?.itemId !== undefined && payload.itemId !== approval.itemId) throw new Error('等待确认的项目已经变化。')
    this.puresolveApproval(false)
    return { ok: true }
  }

  async cancel() {
    const job = this.pujob
    if (!job || job.status !== 'running') return this.pusnapshot()
    job.cancelRequested = true
    for (const item of job.items) {
      if (item.status === 'queued') {
        item.status = 'cancelled'
        item.message = '已取消，未执行。'
      }
    }
    if (this.puapproval) {
      this.puresolveApproval(null)
    }
    const requestId = job.activeRequestId
    if (requestId && typeof this.pupluginManager.cancelInstall === 'function') {
      const operationId = job.activeItemId
      try {
        const cancellation = await this.pupluginManager.cancelInstall(requestId)
        if (cancellation?.status === 'too-late') {
          const item = job.items.find((entry) => entry.id === operationId)
          if (item) item.message = '取消请求到达太晚：当前安装已经进入无法中断的阶段，等待其结束。'
        }
      } catch (error) {
        const item = job.items.find((entry) => entry.id === operationId)
        if (item) item.message = `已停止调度后续项目；取消当前安装时 DSH 报告：${errorText(error)}`
      }
    }
    this.putouch()
    return this.pusnapshot()
  }

  async dismissNotice() {
    this.punotice = { ...this.punotice, visible: false, dismissed: true }
    this.putouch()
    return { ok: true }
  }

  // ── initialization and snapshots ──────────────────────────────────────

  async puinitialize() {
    try {
      const stored = await this.pusettings.load()
      this.puchannel = stored.channel
      this.pugitStartup = stored.gitStartup
      this.puproxy = stored.gitProxy
      await this.purefreshInventory()
      const marker = globalThis[STARTUP_MARKER] ?? (globalThis[STARTUP_MARKER] = { started: false })
      if (!marker.started) {
        marker.started = true
        this.pustartup = { status: 'checking', error: null, startedAt: Date.now(), finishedAt: null }
        this.putouch()
        // Readiness must not wait for the registry. The tab and corner notice
        // render as soon as settings and inventory are available while the
        // startup check streams progress through later snapshots.
        void this.purunStartupCheck()
      } else {
        this.pustartup = { ...this.pustartup, status: 'done', finishedAt: Date.now() }
      }
    } catch (error) {
      this.pustartup = { ...this.pustartup, status: 'error', error: errorText(error), finishedAt: Date.now() }
    } finally {
      this.pureadySettled = true
      this.putouch()
    }
  }

  async purunStartupCheck() {
    try {
      await this.purunChecks({ toast: true })
      if (this.pugitStartup) await this.purunGitChecks({ toast: true })
    } catch (error) {
      this.pusettleStartup('error', errorText(error))
    }
  }

  pusettleStartup(status, error = null) {
    if (this.pustartup.status !== 'checking') return
    this.pustartup = { ...this.pustartup, status, error, finishedAt: Date.now() }
  }

  pupublicJob() {
    if (!this.pujob) return null
    const job = this.pujob
    const items = job.items.map((item) => ({ ...item, pendingBuilds: [...(item.pendingBuilds ?? [])], approvedBuilds: [...(item.approvedBuilds ?? [])] }))
    const count = (status) => items.filter((item) => item.status === status).length
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      title: job.title,
      cancelRequested: job.cancelRequested,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      activeItemId: job.activeItemId,
      items,
      summary: {
        total: items.length,
        succeeded: count('succeeded'),
        failed: count('failed'),
        restartRequired: count('restart-required'),
        skipped: count('skipped'),
        cancelled: count('cancelled'),
      },
    }
  }

  pusnapshot() {
    const rows = this.purows()
    const updates = rows.filter((row) => row.canUpdate)
    const selfUpdate = rows.find((row) => row.self && row.check?.status === 'update-available') ?? null
    const notice = this.punoticeView(rows)
    return {
      revision: this.purevision,
      self: SELF_NAME,
      channel: this.puchannel,
      git: {
        startup: this.pugitStartup,
        proxyConfigured: Boolean(this.puproxy),
        proxyLabel: this.puproxy ? redactProxy(this.puproxy) : '',
      },
      gitCheck: { ...this.pugitCheck, checking: this.pugitCheck.status === 'checking' },
      inventory: {
        status: this.puinventory.status,
        error: this.puinventory.error,
        loadedAt: this.puinventory.loadedAt,
      },
      check: { ...this.pucheck, checking: this.pucheck.status === 'checking' },
      startup: { ...this.pustartup },
      notice: { ...notice, visible: notice.visible && this.pujob?.status !== 'running' },
      updatesCount: updates.length,
      gitUpdatesCount: rows.filter((row) => row.check?.status === 'git-update-available').length,
      selfUpdate: selfUpdate ? { current: selfUpdate.version, target: selfUpdate.check.targetVersion, message: selfUpdate.check.message } : null,
      rows,
      specs: {
        maxCount: MAX_SPECS,
        maxLength: MAX_SPEC_LENGTH,
      },
      job: this.pupublicJob(),
      pendingApproval: this.puapproval ? { itemId: this.puapproval.itemId, builds: [...this.puapproval.builds] } : null,
      busy: Boolean(this.pustarting || this.pujob?.status === 'running'),
      ready: this.pureadySettled,
    }
  }

  purows() {
    const freshRegistryChecks = {}
    for (const [name, check] of Object.entries(this.puchecks)) {
      const bundle = this.pubundles.find((entry) => entry.name === name)
      if (!bundle || bundle.installed !== true || bundle.update !== 'registry') continue
      const versioned = check?.status === 'update-available' || check?.status === 'up-to-date' || check?.status === 'unknown'
      if (versioned && (check.channel !== this.puchannel || check.installed !== (bundle.version ?? null))) continue
      freshRegistryChecks[name] = check
    }
    const freshGitChecks = {}
    for (const [name, check] of Object.entries(this.pugitChecks)) {
      const bundle = this.pubundles.find((entry) => entry.name === name)
      if (bundle && bundle.update === 'git' && check.installedVersion === (bundle.version ?? null) && check.installedSource === bundle.source) {
        freshGitChecks[name] = check
      }
    }
    return projectRows(this.pubundles, { ...freshRegistryChecks, ...freshGitChecks }, this.pujob)
  }

  punoticeView(rows) {
    // A notice may outlive the checked version if the user updates a bundle
    // from the official page. Derive its contents from the current rows so a
    // refresh cannot leave a ghost target or a non-zero update count.
    const names = [...(this.punotice.names ?? [])].filter((name) => rows.some((row) => row.name === name && row.canUpdate))
    const gitNames = [...(this.punotice.gitNames ?? [])].filter((name) => rows.some((row) => row.name === name && row.check?.status === 'git-update-available'))
    const selfVersion = rows.find((row) => row.self && row.check?.status === 'update-available')?.check.targetVersion ?? null
    const foundCount = names.length + gitNames.length + (selfVersion ? 1 : 0)
    return {
      visible: this.punotice.visible && foundCount > 0,
      names,
      gitNames,
      selfVersion,
      selfName: SELF_NAME,
      foundCount,
      at: this.punotice.at,
    }
  }

  putouch() {
    this.purevision += 1
  }

  puassertIdle(message) {
    if (this.pujob?.status === 'running') throw new Error(message)
  }

  // ── inventory ──────────────────────────────────────────────────────────

  purefreshInventory() {
    const generation = ++this.purefreshGeneration
    const task = this.purefreshChain.then(async () => {
      try {
        const listed = await this.pupluginManager.listBundles({})
        if (this.pudisposed || generation !== this.purefreshGeneration) return
        this.pubundles = Array.isArray(listed) ? listed : []
        this.puinventory = { status: 'ready', error: null, loadedAt: Date.now() }
      } catch (error) {
        if (generation !== this.purefreshGeneration) return
        this.puinventory = { ...this.puinventory, status: 'error', error: errorText(error) }
      }
      this.putouch()
    })
    this.purefreshChain = task.catch(() => {})
    return task
  }

  async pufreshByName(names) {
    const listed = await this.pupluginManager.listBundles({ names })
    return new Map((Array.isArray(listed) ? listed : []).map((bundle) => [bundle.name, bundle]))
  }

  putitleOf(bundle) {
    return typeof bundle.meta?.title === 'string' ? bundle.meta.title : bundle.name
  }

  // ── checks ─────────────────────────────────────────────────────────────

  async purunChecks({ toast }) {
    const generation = ++this.pucheckGeneration
    // listBundles also returns registry catalog entries that are not installed.
    // They must not enter the progress denominator or leave phantom checks in
    // the snapshot; version checks only apply to installed bundles.
    const installed = this.pubundles.filter((bundle) => bundle.installed === true)
    const names = installed.map((bundle) => bundle.name)
    if (this.puinventory.status !== 'ready') {
      this.pucheck = { status: 'error', completed: 0, total: 0, error: '插件清单不可用，无法检查更新。', checkedAt: null }
      this.pusettleStartup('error', this.pucheck.error)
      this.putouch()
      return
    }
    this.puchecks = {}
    this.pucheck = { status: 'checking', completed: 0, total: names.length, error: null, checkedAt: null }
    this.putouch()
    try {
      const results = await checkBundles({
        pluginManager: this.pupluginManager,
        bundles: installed,
        channel: this.puchannel,
        concurrency: 4,
        onProgress: (completed, total) => {
          if (generation !== this.pucheckGeneration) return
          this.pucheck = { ...this.pucheck, completed, total }
          this.putouch()
        },
      })
      if (generation !== this.pucheckGeneration || this.pudisposed) return
      this.puchecks = results
      this.pucheck = { status: 'done', completed: names.length, total: names.length, error: null, checkedAt: Date.now() }
      this.pusettleStartup('done')
      if (toast) this.pushowNotice()
    } catch (error) {
      if (generation !== this.pucheckGeneration) return
      this.pucheck = { status: 'error', completed: this.pucheck.completed, total: names.length, error: errorText(error), checkedAt: null }
      this.pusettleStartup('error', this.pucheck.error)
    }
    this.putouch()
  }

  async purunGitChecks({ toast = false } = {}) {
    const generation = ++this.pugitGeneration
    const bundles = this.pubundles.filter((bundle) => bundle.installed === true && bundle.update === 'git')
    if (this.puinventory.status !== 'ready') {
      this.pugitCheck = { status: 'error', completed: 0, total: 0, error: '插件清单不可用，无法检查 Git 更新。', checkedAt: null }
      this.putouch()
      return
    }
    this.pugitChecks = {}
    this.pugitCheck = { status: 'checking', completed: 0, total: bundles.length, error: null, checkedAt: null }
    this.putouch()
    try {
      const results = await checkGitBundles({
        bundles,
        proxy: this.puproxy,
        concurrency: 2,
        runner: this.pugitRunner,
        onProgress: (completed, total) => {
          if (generation !== this.pugitGeneration || this.pudisposed) return
          this.pugitCheck = { ...this.pugitCheck, completed, total }
          this.putouch()
        },
      })
      if (generation !== this.pugitGeneration || this.pudisposed) return
      this.pugitChecks = results
      this.pugitCheck = { status: 'done', completed: bundles.length, total: bundles.length, error: null, checkedAt: Date.now() }
      if (toast) this.pushowNotice()
    } catch (error) {
      if (generation !== this.pugitGeneration || this.pudisposed) return
      this.pugitCheck = {
        status: 'error',
        completed: this.pugitCheck.completed,
        total: bundles.length,
        error: errorText(error),
        checkedAt: null,
      }
    }
    this.putouch()
  }

  pushowNotice() {
    const rows = this.purows()
    const updates = rows.filter((row) => row.canUpdate)
    const gitUpdates = rows.filter((row) => row.check?.status === 'git-update-available')
    const selfRow = rows.find((row) => row.self && row.check?.status === 'update-available') ?? null
    const foundCount = updates.length + gitUpdates.length + (selfRow ? 1 : 0)
    this.punotice = {
      visible: foundCount > 0,
      dismissed: foundCount === 0,
      names: updates.map((row) => row.name),
      gitNames: gitUpdates.map((row) => row.name),
      selfVersion: selfRow?.check?.targetVersion ?? null,
      selfName: SELF_NAME,
      foundCount,
      at: Date.now(),
    }
  }

  // ── installation specs ────────────────────────────────────────────────

  pureadSpecs(payload) {
    const raw = payload?.specs
    if (!Array.isArray(raw) || raw.length === 0) throw new Error('请输入至少一个组合包规格。')
    if (raw.length > MAX_SPECS) throw new Error(`一次最多安装 ${MAX_SPECS} 个组合包。`)
    const specs = []
    for (const value of raw) {
      if (typeof value !== 'string') throw new Error('组合包规格必须是字符串。')
      const spec = value.trim()
      if (!spec) throw new Error('组合包规格不能为空。')
      if (spec.length > MAX_SPEC_LENGTH) throw new Error(`单条组合包规格不能超过 ${MAX_SPEC_LENGTH} 个字符。`)
      if (spec.startsWith('-')) throw new Error('组合包规格不能以选项前缀 "-" 开头。')
      if (!specs.includes(spec)) specs.push(spec)
    }
    return specs
  }

  pureadNames(payload) {
    const raw = payload?.names
    if (!Array.isArray(raw) || raw.length === 0) throw new Error('请选择至少一个组合包。')
    if (raw.length > 200) throw new Error('一次最多处理 200 个组合包。')
    const names = []
    for (const value of raw) {
      if (typeof value !== 'string' || !value.trim() || value.length > 300) throw new Error('组合包名称列表无效。')
      if (!names.includes(value)) names.push(value)
    }
    return names
  }

  async puinspectOne(spec) {
    try {
      const inspection = await this.pupluginManager.inspect(spec, {})
      if (inspection?.status === 'accepted') {
        return {
          spec,
          status: 'accepted',
          kind: inspection.kind ?? null,
          name: inspection.name ?? null,
          version: inspection.version ?? null,
          description: inspection.description ?? '',
          bundle: inspection.bundle ?? null,
          registry: inspection.registry ?? null,
          problem: null,
          reason: null,
          installable: inspection.bundle !== false,
        }
      }
      return {
        spec,
        status: 'refused',
        kind: null,
        name: null,
        version: null,
        description: '',
        bundle: null,
        registry: null,
        problem: inspection?.problem ?? 'unknown',
        reason: inspection?.reason ?? 'DSH 拒绝了该组合包规格。',
        installable: false,
      }
    } catch (error) {
      return {
        spec,
        status: 'refused',
        kind: null,
        name: null,
        version: null,
        description: '',
        bundle: null,
        registry: null,
        problem: 'unknown',
        reason: errorText(error),
        installable: false,
      }
    }
  }

  // ── job queue ──────────────────────────────────────────────────────────

  pustartJob(kind, rawItems) {
    const job = {
      id: randomUUID(),
      kind,
      status: 'running',
      title: JOB_TITLES[kind],
      cancelRequested: false,
      startedAt: Date.now(),
      finishedAt: null,
      activeItemId: null,
      activeRequestId: null,
      items: rawItems.map((raw) => ({
        id: randomUUID(),
        kind: raw.kind,
        name: raw.name,
        title: raw.title ?? raw.name,
        spec: raw.spec ?? null,
        targetVersion: raw.targetVersion ?? null,
        expectedFrom: raw.expectedFrom ?? null,
        expectedVersion: raw.expectedVersion ?? null,
        expectedName: raw.expectedName ?? null,
        inspectionKind: raw.inspectionKind ?? null,
        registry: raw.registry ?? null,
        enabled: raw.enabled,
        beforeVersion: raw.beforeVersion ?? null,
        afterVersion: raw.afterVersion ?? null,
        status: raw.status ?? 'queued',
        phase: raw.phase ?? null,
        message: raw.message ?? null,
        error: raw.error ?? null,
        pendingBuilds: [...(raw.pendingBuilds ?? [])],
        approvedBuilds: [...(raw.approvedBuilds ?? [])],
        startedAt: null,
        finishedAt: raw.status === 'skipped' ? Date.now() : null,
      })),
    }
    this.pujob = job
    this.puapproval = null
    // A running batch takes over the corner surface. Never resurface the
    // startup list afterwards with names that the batch already handled.
    this.punotice = { ...this.punotice, visible: false, dismissed: true }
    this.putouch()
    void this.puexecuteJob(job).catch((error) => {
      // A defect in the coordinator must never leave the UI insisting a job is
      // still running. Mark the whole unscheduled remainder as failed.
      const current = this.pujob === job ? job : null
      if (!current) return
      current.status = 'completed-with-errors'
      current.finishedAt = Date.now()
      current.activeItemId = null
      for (const item of current.items) {
        if (item.status === 'queued' || item.status === 'running' || item.status === 'waiting-approval' || item.status === 'validating') {
          item.status = 'failed'
          item.error = { code: 'coordinator-error', message: errorText(error) }
          item.message = `更新器内部错误：${errorText(error)}`
          item.finishedAt = Date.now()
        }
      }
      this.puapproval = null
      this.putouch()
    })
  }

  async puexecuteJob(job) {
    let stopQueue = null
    for (const item of job.items) {
      if (this.pudisposed) {
        // The plugin was disabled, removed, or reloaded. Stop scheduling
        // immediately; an already-started native operation is left to the
        // native manager, but this old instance must not touch the profile
        // again with the remaining queue.
        for (const rest of job.items) {
          if (rest.status === 'queued' || rest.status === 'validating') {
            rest.status = 'cancelled'
            rest.message = '更新器已卸载或重新加载，未执行。'
            rest.finishedAt = Date.now()
          }
        }
        break
      }
      if (item.status === 'skipped') continue
      if (stopQueue) {
        if (item.status === 'queued') {
          item.status = 'skipped'
          item.message = stopQueue
          item.finishedAt = Date.now()
        }
        continue
      }
      if (job.cancelRequested) {
        if (item.status === 'queued') {
          item.status = 'cancelled'
          item.message = '已取消，未执行。'
          item.finishedAt = Date.now()
        }
        continue
      }
      if (item.status !== 'queued') continue
      job.activeItemId = item.id
      item.status = 'validating'
      item.startedAt = Date.now()
      this.putouch()
      let outcome
      try {
        outcome = await this.purunItem(job, item)
      } catch (error) {
        outcome = this.pufailed(item, errorText(error))
      }
      item.finishedAt = Date.now()
      if (outcome?.stopQueue) stopQueue = outcome.stopQueue
      if (outcome?.needsRestart) {
        stopQueue = '前一项更改需要重启 DSH 后生效，本项未执行。'
      }
      job.activeItemId = null
      job.activeRequestId = null
      this.puactiveRequestId = null
      this.putouch()
    }
    if (!this.pudisposed) await this.purefreshInventory().catch(() => {})
    if (this.pudisposed) {
      job.status = 'cancelled'
      job.finishedAt = Date.now()
      job.activeItemId = null
      this.puapproval = null
      return
    }
    job.status = job.cancelRequested
      ? 'cancelled'
      : job.items.some((item) => item.status === 'failed' || item.status === 'restart-required')
        ? 'completed-with-errors'
        : 'completed'
    job.finishedAt = Date.now()
    job.activeItemId = null
    this.puapproval = null
    this.putouch()
  }

  async purunItem(job, item) {
    if (item.kind === 'update') return this.purunUpdate(job, item)
    if (item.kind === 'install') return this.purunInstall(job, item)
    if (item.kind === 'remove') return this.purunRemove(job, item)
    if (item.kind === 'enable' || item.kind === 'disable') return this.purunToggle(job, item)
    return this.pufailed(item, '未知的任务类型。')
  }

  async purunUpdate(job, item) {
    let bundle
    try {
      bundle = (await this.pufreshByName([item.name])).get(item.name)
    } catch (error) {
      return this.pufailed(item, `无法重新验证已安装版本：${errorText(error)}`)
    }
    if (!bundle || bundle.installed !== true || bundle.availability === 'missing') {
      return this.puskip(item, '组合包已不存在或不可用，未执行更新。')
    }
    if (isSelf(item.name)) return this.puskip(item, '更新器不允许改写自身，请在官方插件页手动更新。')
    if (bundle.update !== 'registry') return this.puskip(item, '组合包已不再使用 DSH 注册表来源，未执行自动更新。')
    if (bundle.version !== item.expectedFrom) {
      return this.puskip(item, `已安装版本从 ${item.expectedFrom ?? '未知'} 变为 ${bundle.version ?? '未知'}，请重新检查后再更新。`)
    }
    if (bundle.meta?.disabled || (this.pubundles.find((entry) => entry.name === item.name)?.meta?.disabled)) {
      return this.puskip(item, '组合包处于禁用或不可用状态，未执行更新。')
    }
    if (job.cancelRequested) return this.pucancelQueued(item)

    item.status = 'running'
    item.phase = 'checking'
    item.message = UPDATE_STEP_LABELS.checking
    this.putouch()

    // Re-resolve through DSH so a delisted, deprecated or changed target is not installed.
    try {
      const list = await this.pupluginManager.listVersions(item.name, {})
      const check = evaluateVersionList(item.name, list, this.puchannel)
      if (check.status !== 'update-available' || check.targetVersion !== item.targetVersion) {
        return this.puskip(item, `目标版本已经变化${check.targetVersion ? `（当前为 ${check.targetVersion}）` : ''}，请重新检查更新。`)
      }
    } catch (error) {
      return this.pufailed(item, `更新前无法确认目标版本：${errorText(error)}`)
    }
    if (job.cancelRequested) return this.pucancelQueued(item)

    const requestId = randomUUID()
    job.activeRequestId = requestId
    item.phase = 'checking'
    await this.purunWithApproval(job, item, async (approvedBuilds) => {
      return this.pupluginManager.updateBundle(item.name, item.targetVersion, {
        ...(item.registry ? { registry: item.registry } : {}),
        requestId,
        ...(approvedBuilds && approvedBuilds.length > 0 ? { approvedBuilds } : {}),
      })
    })
    if (item.status === 'cancelled' || item.status === 'skipped' || item.status === 'failed') return { stopQueue: item.restoreFailed ? item.message : null }
    if (item.status === 'waiting-approval') return {}
    const result = item._result
    delete item._result
    return this.puapplyNativeResult(job, item, result, { updated: true })
  }

  async purunInstall(job, item) {
    if (job.cancelRequested) return this.pucancelQueued(item)
    item.status = 'running'
    item.phase = 'installing'
    item.message = INSTALL_PHASE_LABELS.installing
    this.putouch()
    const requestId = randomUUID()
    job.activeRequestId = requestId
    const options = {
      requestId,
      saveExact: true,
      ...(item.registry ? { registry: item.registry } : {}),
    }
    if (item.expectedName && item.expectedVersion) {
      options.expected = { name: item.expectedName, version: item.expectedVersion }
    }
    await this.purunWithApproval(job, item, async (approvedBuilds) => {
      return this.pupluginManager.installBundle(item.spec, {
        ...options,
        ...(approvedBuilds && approvedBuilds.length > 0 ? { approvedBuilds } : {}),
      })
    })
    if (item.status === 'cancelled' || item.status === 'skipped' || item.status === 'failed') return {}
    if (item.status === 'waiting-approval') return {}
    const result = item._result
    delete item._result
    return this.puapplyNativeResult(job, item, result, { installed: true })
  }

  async purunRemove(job, item) {
    if (job.cancelRequested) return this.pucancelQueued(item)
    let bundle
    try {
      bundle = (await this.pufreshByName([item.name])).get(item.name)
    } catch (error) {
      return this.pufailed(item, `删除前无法验证组合包：${errorText(error)}`)
    }
    if (!bundle || !canRemove(bundle)) return this.puskip(item, '组合包已经不存在，或受 DSH 保护不可删除。')
    item.status = 'running'
    item.phase = 'removing'
    item.message = '正在删除组合包'
    this.putouch()
    const result = await this.pupluginManager.removeBundle(item.name)
    return this.puapplyNativeResult(job, item, result, { removed: true })
  }

  async purunToggle(job, item) {
    if (job.cancelRequested) return this.pucancelQueued(item)
    const enabled = item.kind === 'enable'
    let bundle
    try {
      bundle = (await this.pufreshByName([item.name])).get(item.name)
    } catch (error) {
      return this.pufailed(item, `操作前无法验证组合包：${errorText(error)}`)
    }
    if (!bundle || !canToggle(bundle)) return this.puskip(item, '组合包已经不存在、受 DSH 管理保护或文件不可用，无法切换状态。')
    item.status = 'running'
    item.phase = enabled ? 'enabling' : 'disabling'
    item.message = enabled ? '正在启用组合包' : '正在关闭组合包'
    this.putouch()
    const result = await this.pupluginManager.setBundleEnabled(item.name, enabled)
    return this.puapplyNativeResult(job, item, result, { toggled: enabled })
  }

  async purunWithApproval(job, item, operation) {
    let approvedThisRound = []
    const approvedHistory = []
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let result
      let thrown = null
      try {
        result = await operation(approvedThisRound)
      } catch (error) {
        thrown = error
      }
      const pending = pendingBuildsOf(thrown ?? result)
      if (pending.length > 0) {
        const approved = await this.purequestApproval(job, item, pending)
        if (!approved) {
          if (item.status !== 'cancelled') {
            item.status = job.cancelRequested ? 'cancelled' : 'skipped'
            item.message = job.cancelRequested ? '已取消，尚未批准构建脚本。' : '已跳过：未批准构建脚本。'
          }
          item.phase = null
          return
        }
        // DSH persists each approval immediately and rejects names that are no
        // longer undecided on the next call. Retry with only this round's
        // approved names; the accumulated list is for display only.
        approvedThisRound = [...new Set(approved)]
        approvedHistory.push(...approvedThisRound)
        item.approvedBuilds = [...new Set(approvedHistory)]
        item.status = 'running'
        item.phase = item.kind === 'update' ? 'installing' : 'installing'
        item.message = `已批准 ${item.approvedBuilds.length} 个构建脚本，正在重试`
        this.putouch()
        continue
      }
      if (thrown) {
        this.pufailed(item, errorText(thrown))
        return
      }
      item._result = result
      return
    }
    this.pufailed(item, '构建脚本确认后操作仍未完成，已停止重试。')
  }

  purequestApproval(job, item, pending) {
    return new Promise((resolve) => {
      if (this.pudisposed || job.cancelRequested) {
        resolve(null)
        return
      }
      item.status = 'waiting-approval'
      item.phase = 'approval'
      item.pendingBuilds = [...pending]
      item.message = `DSH 请求批准 ${pending.length} 个依赖的构建脚本；批准后会保存许可并重试当前项目。`
      this.puapproval = { itemId: item.id, builds: [...pending], resolve }
      this.putouch()
    })
  }

  puresolveApproval(value) {
    const approval = this.puapproval
    if (!approval) return
    this.puapproval = null
    const item = this.pujob?.items.find((entry) => entry.id === approval.itemId)
    if (item && value && Array.isArray(value)) {
      item.status = 'running'
      item.pendingBuilds = [...approval.builds]
    } else if (item && value === false) {
      item.status = 'skipped'
      item.message = '已跳过：未批准构建脚本。'
    } else if (item && value === null) {
      item.status = this.pujob?.cancelRequested ? 'cancelled' : 'skipped'
      item.message = '已取消，尚未批准构建脚本。'
    }
    this.putouch()
    approval.resolve(value)
  }

  puapplyNativeResult(job, item, result, flags) {
    const described = describeMutationResult(result)
    const raw = result?.result ?? result
    const restoreFailed = result?.restore && result.restore.application !== 'applied' && result.restore.application !== 'restart-required'
    item.phase = null
    item.message = described.message
    if (flags.updated && described.status !== 'failed' && described.status !== 'cancelled') {
      item.afterVersion = item.targetVersion
    }
    if (flags.installed && described.status === 'failed' && typeof raw?.version === 'string') {
      item.afterVersion = raw.version
    }
    if (flags.installed && (described.status === 'succeeded' || described.status === 'restart-required')) {
      item.afterVersion = raw?.version ?? raw?.bundle?.version ?? item.expectedVersion ?? null
    }
    if (flags.removed && (described.status === 'succeeded' || described.status === 'restart-required')) {
      item.afterVersion = null
    }
    if (flags.toggled !== undefined && (described.status === 'succeeded' || described.status === 'restart-required')) {
      item.enabled = flags.toggled
    }
    if (described.status === 'failed') {
      item.error = { code: raw?.error?.code ?? 'native-failure', message: described.message, pendingBuilds: described.pendingBuilds ?? [] }
    }
    if (described.status === 'succeeded') {
      item.status = 'succeeded'
      if (!item.message || item.message === 'DSH 已应用更改。') {
        item.message = flags.updated
          ? `已更新至 ${item.targetVersion}；DSH 已应用更改。`
          : flags.installed
            ? `已安装${item.afterVersion ? ` ${item.afterVersion}` : ''}；DSH 已应用更改。`
            : flags.removed
              ? '已删除组合包；DSH 已应用更改。'
              : flags.toggled !== undefined
                ? `已${flags.toggled ? '启用' : '关闭'}组合包；DSH 已应用更改。`
                : item.message
      }
    } else if (described.status === 'restart-required') {
      item.status = 'restart-required'
      item.message = `操作已完成，但需要重启 DSH 后生效${raw?.restartReason ? `（${raw.restartReason}）` : ''}。`
    } else if (described.status === 'cancelled') {
      item.status = 'cancelled'
    } else {
      item.status = 'failed'
      if (restoreFailed) {
        item.restoreFailed = true
        item.message = `${described.message} · 回滚旧版本也未成功，请立即到官方插件页手动修复。`
      } else if (result?.restore) {
        item.message = `${described.message} · 已尝试恢复旧版本；请确认当前版本。`
      }
    }
    if (item.status !== 'queued') {
      const current = this.puchecks[item.name]
      if (current) delete this.puchecks[item.name]
    }
    this.putouch()
    return {
      stopQueue: restoreFailed ? '前一项失败且回滚未成功，为避免进一步损坏已停止后续项目。' : null,
      needsRestart: described.status === 'restart-required',
    }
  }

  pufailed(item, message) {
    item.status = 'failed'
    item.phase = null
    item.message = message
    item.error = { code: 'updater-error', message }
    this.putouch()
    return { stopQueue: null }
  }

  puskip(item, message) {
    item.status = 'skipped'
    item.phase = null
    item.message = message
    this.putouch()
    return { stopQueue: null }
  }

  pucancelQueued(item) {
    item.status = 'cancelled'
    item.phase = null
    item.message = '已取消，未执行。'
    this.putouch()
    return { stopQueue: null }
  }

  puonUpdateState(progress) {
    const job = this.pujob
    if (!job || progress?.requestId !== job.activeRequestId) return
    const item = job.items.find((entry) => entry.id === job.activeItemId)
    if (!item || item.status !== 'running') return
    if (progress.step === 'checking' && item.status !== 'running') return
    item.phase = progress.step
    item.message = UPDATE_STEP_LABELS[progress.step] ?? item.message
    this.putouch()
  }

  puonInstallState(progress) {
    const job = this.pujob
    if (!job || progress?.requestId !== job.activeRequestId) return
    const item = job.items.find((entry) => entry.id === job.activeItemId)
    if (!item || (item.status !== 'running' && item.status !== 'waiting-approval')) return
    if (progress.phase === 'installing' && progress.attempt) {
      item.phase = 'installing'
      item.message = `正在安装（源 ${progress.attempt.index}/${progress.attempt.total}${progress.attempt.registry ? `，${progress.attempt.registry}` : ''}）`
    } else {
      item.phase = progress.phase
      item.message = INSTALL_PHASE_LABELS[progress.phase] ?? item.message
    }
    this.putouch()
  }
}

const JOB_TITLES = {
  update: '更新组合包',
  install: '批量安装组合包',
  remove: '批量删除组合包',
  enable: '批量启用组合包',
  disable: '批量关闭组合包',
}

// The TypeScript build of native plugins injects @Remote metadata at compile
// time. This package is plain ESM, so invoke the same public decorator against
// the already-defined methods. This keeps DSH's own Typert service and schema
// path in charge of IPC rather than introducing a private API endpoint.
for (const method of [
  'snapshot', 'refresh', 'inspectSpecs', 'checkAll', 'checkGit', 'setChannel', 'setPreferences', 'update', 'updateAll',
  'installBundle', 'removeBundle', 'setEnabled', 'approveBuilds', 'skipItem', 'cancel', 'dismissNotice',
]) {
  let initializer
  const decorator = Remote(method)
  decorator(PluginsUpdater.prototype[method], {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    access: { has: (object) => method in object, get: (object) => object[method] },
    addInitializer(fn) { initializer = fn },
  })
  if (initializer) initializer.call(Object.create(PluginsUpdater.prototype))
}

export default PluginsUpdater
