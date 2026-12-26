/**
 * dsh-pluginupdate-helper — browser half.
 *
 * Plain ESM loaded by DSH's module loader: no build step and no bundler are
 * needed. All authoritative state lives in the host coordinator; this file is
 * a small polling store plus two React surfaces (the Plugins tab and the
 * corner notifier).
 */
window.__ModuleLoader__.load({
  id: 'dsh-pluginupdate-helper',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const PLUGIN_ID = 'dsh-pluginupdate-helper'
    const ANY_VALUE_SCHEMA = { parse: (value) => value }
    const METHODS = [
      'snapshot', 'refresh', 'inspectSpecs', 'checkAll', 'checkGit', 'setChannel', 'setPreferences', 'update', 'updateAll',
      'installBundle', 'removeBundle', 'setEnabled', 'approveBuilds', 'skipItem', 'cancel', 'dismissNotice',
    ]
    // Host methods without a business parameter must not receive a synthetic
    // payload: DSH's gateway checks the wire fields against the host signature.
    const PAYLOAD_METHODS = new Set([
      'inspectSpecs', 'setChannel', 'setPreferences', 'update', 'installBundle', 'removeBundle',
      'setEnabled', 'approveBuilds', 'skipItem',
    ])

    const C = {
      primary: 'var(--dsw-alias-label-primary, #1f2937)',
      secondary: 'var(--dsw-alias-label-secondary, #4b5563)',
      tertiary: 'var(--dsw-alias-label-tertiary, #6b7280)',
      border: 'var(--dsw-alias-border-l3, var(--dsw-alias-border-l2, #e5e7eb))',
      borderSoft: 'var(--dsw-alias-border-l2, #eef0f3)',
      card: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, #ffffff))',
      layer2: 'var(--dsw-alias-bg-layer-2, #f7f8fa)',
      layer3: 'var(--dsw-alias-bg-layer-3, #f1f3f5)',
      brand: 'var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, #2563eb))',
      brandFill: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #2563eb))',
      brandHover: 'var(--dsw-alias-button-primary-hover, #1d4ed8)',
      onBrand: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
      danger: 'var(--dsw-alias-state-error-primary, #dc2626)',
      success: 'var(--dsw-alias-state-success-primary, #16a34a)',
      warn: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #b45309))',
      warnBg: 'var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.12))',
      radius: 'var(--dsw-radius-md, 8px)',
      radiusLg: 'var(--dsw-radius-lg, 12px)',
      mono: 'var(--ds-font-family-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace))',
    }

    const JOB_STATUS = {
      queued: ['排队中', 'neutral'],
      validating: ['校验中', 'info'],
      running: ['进行中', 'info'],
      'waiting-approval': ['等待审批', 'warn'],
      succeeded: ['已完成', 'success'],
      failed: ['失败', 'error'],
      skipped: ['已跳过', 'neutral'],
      cancelled: ['已取消', 'neutral'],
      'restart-required': ['需重启', 'warn'],
    }
    const CHECK_STATUS = {
      'update-available': ['可更新', 'brand'],
      'git-update-available': ['可更新（Git）', 'brand'],
      'up-to-date': ['已是最新', 'success'],
      shipped: ['内置', 'neutral'],
      unknown: ['未能判定', 'warn'],
      manual: ['需手动', 'neutral'],
      error: ['检查失败', 'error'],
      unchecked: ['未检查', 'neutral'],
      checking: ['检查中', 'info'],
    }
    const INSPECT_PROBLEMS = {
      'invalid-spec': '规格无效',
      'already-installed': '已经安装',
      'not-found': '找不到该包',
      'not-a-package': '不是 npm 包',
      'not-a-bundle': '不是 DSH 组合包',
      network: '网络不可用',
      unknown: '无法预检',
    }

    function errorMessage(error) {
      if (!error) return '操作失败。'
      if (typeof error === 'string') return error
      return error.message || error.diagnostic || error.code || JSON.stringify(error)
    }

    function toneColor(tone) {
      if (tone === 'success') return C.success
      if (tone === 'error') return C.danger
      if (tone === 'warn') return C.warn
      if (tone === 'brand' || tone === 'info') return C.brand
      return C.secondary
    }

    function Badge({ tone = 'neutral', children, title }) {
      const color = toneColor(tone)
      return h('span', {
        title,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px',
          borderRadius: 999, border: `1px solid color-mix(in srgb, ${color} 28%, transparent)`,
          background: `color-mix(in srgb, ${color} 10%, transparent)`, color, fontSize: 11.5,
          lineHeight: '18px', whiteSpace: 'nowrap', fontWeight: 500,
        },
      }, children)
    }

    function Button({ variant = 'secondary', size = 'md', style, children, ...rest }) {
      const palette = variant === 'primary'
        ? { color: C.onBrand, background: C.brandFill, borderColor: 'transparent' }
        : variant === 'danger'
          ? { color: C.danger, background: `color-mix(in srgb, ${C.danger} 8%, transparent)`, borderColor: `color-mix(in srgb, ${C.danger} 28%, transparent)` }
          : variant === 'ghost'
            ? { color: C.secondary, background: 'transparent', borderColor: 'transparent' }
            : variant === 'link'
              ? { color: C.brand, background: 'transparent', borderColor: 'transparent', paddingInline: 0 }
              : { color: C.primary, background: C.layer2, borderColor: C.border }
      return h('button', {
        type: 'button',
        ...rest,
        style: {
          appearance: 'none', font: 'inherit', fontSize: size === 'sm' ? 12.5 : 13,
          lineHeight: '20px', padding: size === 'sm' ? '4px 9px' : '6px 12px',
          borderRadius: C.radius, border: '1px solid', cursor: rest.disabled ? 'not-allowed' : 'pointer',
          opacity: rest.disabled ? 0.48 : 1, whiteSpace: 'nowrap', fontWeight: 500,
          ...palette, ...style,
        },
      }, children)
    }

    function Card({ style, children, ...rest }) {
      return h('div', {
        ...rest,
        style: {
          border: `1px solid ${C.borderSoft}`, borderRadius: C.radiusLg,
          background: C.card, padding: 16, ...style,
        },
      }, children)
    }

    function Notice({ tone = 'neutral', children, style, dismiss }) {
      const color = toneColor(tone)
      return h('div', {
        role: tone === 'error' ? 'alert' : 'status',
        style: {
          display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12,
          border: `1px solid color-mix(in srgb, ${color} 30%, transparent)`,
          background: `color-mix(in srgb, ${color} 8%, transparent)`, color: C.primary,
          borderRadius: C.radius, padding: '9px 12px', fontSize: 12.5, lineHeight: '19px', ...style,
        },
      },
      h('div', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, children),
      dismiss ? h(Button, { variant: 'ghost', size: 'sm', onClick: dismiss, 'aria-label': '关闭提示', style: { padding: '0 4px', color } }, '✕') : null)
    }

    // ── shared client store ──────────────────────────────────────────────

    function createStore(call) {
      let state = { snapshot: null, loading: true, error: null, callError: null, pending: false, toastJobId: null }
      const listeners = new Set()
      let timer = null
      let polling = false
      let disposed = false
      const getState = () => state
      const set = (patch) => {
        state = { ...state, ...patch }
        for (const listener of [...listeners]) {
          try { listener(state) } catch (error) { console.warn(`[${PLUGIN_ID}] listener failed`, error) }
        }
      }

      async function refresh() {
        if (polling || disposed) return
        polling = true
        try {
          const reply = await call('snapshot', {})
          if (reply.ok && reply.value && typeof reply.value.revision === 'number') {
            // The host bumps `revision` on every visible state change. Avoid
            // re-rendering the whole plugin page several times a second while
            // idle, but still notice an initial load, errors, and live jobs.
            const previous = state.snapshot
            if (!previous || previous.revision !== reply.value.revision || state.loading || state.error) {
              set({ snapshot: reply.value, loading: false, error: null })
            }
          } else if (!state.snapshot) {
            set({ loading: false, error: reply.error || '无法读取更新器状态。' })
          }
        } catch (error) {
          if (!state.snapshot) set({ loading: false, error: errorMessage(error) })
        } finally {
          polling = false
        }
      }

      function subscribe(listener) {
        listeners.add(listener)
        if (listeners.size === 1) {
          void refresh()
          timer = setInterval(() => { void refresh() }, 650)
        }
        try { listener(state) } catch { /* a render snapshot is best-effort */ }
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0 && timer !== null) {
            clearInterval(timer)
            timer = null
          }
        }
      }

      async function invoke(method, payload) {
        set({ pending: true, callError: null })
        let reply
        try {
          reply = await call(method, payload ?? {})
        } catch (error) {
          reply = { ok: false, error: errorMessage(error) }
        }
        if (reply.ok) {
          const value = reply.value
          if (value && typeof value === 'object' && typeof value.revision === 'number' && Array.isArray(value.rows)) {
            set({ snapshot: value, loading: false, pending: false, callError: null, error: null })
          } else {
            set({ pending: false, callError: null })
          }
          return reply
        }
        set({ pending: false, callError: reply.error || '操作失败。' })
        return reply
      }

      return {
        getState, subscribe, invoke, refresh,
        clearError: () => set({ callError: null }),
        trackToastJob: (id) => set({ toastJobId: id }),
        releaseToastJob: () => set({ toastJobId: null }),
        dispose: () => {
          disposed = true
          if (timer !== null) clearInterval(timer)
          timer = null
          listeners.clear()
        },
      }
    }

    function useStore(store) {
      const [state, setState] = React.useState(() => store.getState())
      React.useEffect(() => store.subscribe(setState), [store])
      return state
    }

    // ── job rendering shared by the tab and the corner notifier ──────────

    function statusOf(status) {
      return JOB_STATUS[status] ?? [status || '未知', 'neutral']
    }

    function jobProgress(job) {
      const finished = job.items.filter((item) => !['queued', 'validating', 'running', 'waiting-approval'].includes(item.status)).length
      return `${finished}/${job.items.length}`
    }

    function jobSummaryText(job) {
      const s = job.summary
      if (!s) return job.status === 'completed' ? '全部成功' : '有项目未完成'
      if (job.status === 'completed' && s.total > 0 && s.succeeded === s.total) return '全部成功'
      const parts = []
      if (s.succeeded) parts.push(`成功 ${s.succeeded}`)
      if (s.failed) parts.push(`失败 ${s.failed}`)
      if (s.restartRequired) parts.push(`需重启 ${s.restartRequired}`)
      if (s.skipped) parts.push(`跳过 ${s.skipped}`)
      if (s.cancelled) parts.push(`已取消 ${s.cancelled}`)
      return parts.join(' · ') || '没有执行项目'
    }

    function JobItems({ job, pendingApproval, store, compact = false }) {
      const st = useStore(store)
      const busy = st.pending || job.status !== 'running'
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: compact ? 7 : 9 } },
        ...job.items.map((item) => {
          const [label, tone] = statusOf(item.status)
          const approval = pendingApproval && pendingApproval.itemId === item.id
          const amount = item.kind === 'update'
            ? `${item.expectedFrom ?? '?'} → ${item.targetVersion ?? '?'}`
            : item.kind === 'install'
              ? (item.spec || item.name)
              : item.kind === 'enable' || item.kind === 'disable'
                ? (item.kind === 'enable' ? '启用' : '关闭')
                : (item.beforeVersion ? `已安装 ${item.beforeVersion}` : '')
          return h('div', {
            key: item.id,
            'data-updater-job-item': item.name,
            'data-status': item.status,
            style: {
              border: `1px solid ${item.status === 'failed' || item.status === 'restart-required' ? `color-mix(in srgb, ${C.warn} 30%, transparent)` : C.borderSoft}`,
              borderRadius: C.radius, padding: compact ? '7px 9px' : '9px 11px',
              background: item.status === 'waiting-approval' ? C.warnBg : C.card, minWidth: 0,
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 } },
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 13, fontWeight: 600, color: C.primary, overflowWrap: 'anywhere' } }, item.title || item.name),
              h('div', { style: { fontSize: 11.5, color: C.tertiary, fontFamily: C.mono, overflowWrap: 'anywhere' } }, amount)),
            h(Badge, { tone: item.status === 'running' || item.status === 'validating' ? 'info' : tone }, label)),
          item.message ? h('div', { style: { marginTop: 5, fontSize: 12, lineHeight: '18px', color: item.status === 'failed' ? C.danger : C.secondary, overflowWrap: 'anywhere' } }, item.message) : null,
          approval ? h('div', { style: { marginTop: 7, borderTop: `1px solid ${C.borderSoft}`, paddingTop: 7 } },
            h('div', { style: { fontSize: 12, lineHeight: '18px', color: C.primary, fontWeight: 600 } }, '需要确认构建脚本'),
            h('div', { style: { margin: '4px 0', fontSize: 11.5, lineHeight: '17px', color: C.secondary } }, '这些依赖请求在安装时运行脚本。构建脚本能以你的用户权限执行代码，请只批准你信任的来源。'),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 7 } },
              ...approval.builds.map((build) => h('code', { key: build, style: { fontFamily: C.mono, fontSize: 11.5, background: C.layer3, padding: '1px 5px', borderRadius: 4 } }, build))),
            h('div', { style: { display: 'flex', gap: 6 } },
              h(Button, { variant: 'primary', size: 'sm', disabled: busy, onClick: () => { void store.invoke('approveBuilds', { itemId: approval.itemId, builds: approval.builds }) } }, '批准并重试'),
              h(Button, { size: 'sm', disabled: busy, onClick: () => { void store.invoke('skipItem', { itemId: approval.itemId }) } }, '跳过此项'))) : null)
        }))
    }

    function JobPanel({ store, collapsed, onToggle }) {
      const st = useStore(store)
      const job = st.snapshot?.job
      if (!job) return null
      const running = job.status === 'running'
      const [label, tone] = statusOf(job.status)
      return h(Card, { 'data-updater-job': job.id, 'aria-busy': running || undefined, style: { padding: 0, overflow: 'hidden' } },
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '12px 14px', borderBottom: collapsed ? 'none' : `1px solid ${C.borderSoft}` } },
          h('div', { style: { flex: 1, minWidth: 190 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: 14, color: C.primary } }, job.title),
              h(Badge, { tone: running ? 'info' : tone }, running ? `进行中 · ${jobProgress(job)}` : label)),
            h('div', { style: { marginTop: 2, fontSize: 12, color: C.tertiary } }, running
              ? '关闭此标签页不会中止任务；重新打开可继续查看实时状态。'
              : job.status === 'cancelled'
                ? `已停止调度后续项目；当前已开始的原生操作会显示各自最终结果。${jobSummaryText(job)}。`
                : `任务已结束 · ${jobSummaryText(job)}。`)),
          running ? h(Button, { variant: 'danger', size: 'sm', disabled: st.pending, onClick: () => { void store.invoke('cancel', {}) } }, job.cancelRequested ? '正在取消…' : '取消批次') : null,
          h(Button, { variant: 'ghost', size: 'sm', onClick: onToggle }, collapsed ? '展开' : '收起')),
        collapsed ? null : h('div', { style: { padding: '10px 14px 14px', background: C.layer2 } },
          h(JobItems, { job, pendingApproval: st.snapshot?.pendingApproval, store })))
    }

    // ── Plugins tab ──────────────────────────────────────────────────────

    function parseSpecs(text) {
      return [...new Set(text.split(/[\n,，;；]+/).map((item) => item.trim()).filter(Boolean))]
    }

    function selectStyle(active) {
      return {
        font: 'inherit', fontSize: 12.5, lineHeight: '20px', padding: '4px 10px', borderRadius: C.radius,
        border: `1px solid ${active ? 'transparent' : C.border}`, cursor: 'pointer',
        background: active ? C.brandFill : C.layer2, color: active ? C.onBrand : C.secondary, fontWeight: active ? 600 : 400,
      }
    }

    function Modal({ title, children, onClose, footer, width = 640 }) {
      return h('div', {
        role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose?.() },
        style: {
          position: 'fixed', inset: 0, zIndex: 12000, background: 'rgba(0,0,0,0.34)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        },
      }, h('section', {
        role: 'dialog', 'aria-modal': 'true', 'aria-label': title,
        style: {
          background: C.card, color: C.primary, width: `min(${width}px, 100%)`, maxHeight: 'min(86vh, 760px)',
          display: 'flex', flexDirection: 'column', borderRadius: C.radiusLg,
          boxShadow: 'var(--dsw-elevation-prominent, 0 18px 50px rgba(0,0,0,0.24))', overflow: 'hidden',
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '14px 18px', borderBottom: `1px solid ${C.borderSoft}` } },
        h('h2', { style: { margin: 0, fontSize: 16, fontWeight: 600 } }, title),
        h(Button, { variant: 'ghost', size: 'sm', 'aria-label': '关闭对话框', onClick: onClose }, '✕')),
      h('div', { style: { padding: '16px 18px', overflowY: 'auto', minHeight: 0 } }, children),
      footer ? h('div', { style: { display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, padding: '12px 18px', borderTop: `1px solid ${C.borderSoft}`, background: C.layer2 } }, footer) : null))
    }

    function InstallDialog({ store, snapshot, onClose }) {
      const st = useStore(store)
      const [text, setText] = React.useState('')
      const [preview, setPreview] = React.useState(null)
      const [localError, setLocalError] = React.useState(null)
      const limits = snapshot?.specs ?? { maxCount: 30, maxLength: 512 }
      const specs = parseSpecs(text)
      const accepted = preview ? preview.filter((row) => row.installable) : []
      const busy = st.pending
      async function inspect() {
        setLocalError(null)
        if (specs.length === 0) { setLocalError('请输入至少一个组合包规格。'); return }
        if (specs.length > limits.maxCount) { setLocalError(`一次最多安装 ${limits.maxCount} 个组合包。`); return }
        const reply = await store.invoke('inspectSpecs', { specs })
        if (reply.ok) setPreview(reply.value.results)
      }
      async function installSelected() {
        if (accepted.length === 0) return
        const reply = await store.invoke('installBundle', { specs: accepted.map((row) => row.spec) })
        if (reply.ok) onClose()
      }
      return h(Modal, {
        title: '批量安装组合包', onClose: busy ? undefined : onClose, width: 700,
        footer: [
          h(Button, { key: 'close', disabled: busy, onClick: onClose }, '关闭'),
          h(Button, { key: 'preview', disabled: busy || specs.length === 0, onClick: () => { void inspect() } }, busy ? '处理中…' : '预检规格'),
          h(Button, { key: 'install', variant: 'primary', disabled: busy || accepted.length === 0, onClick: () => { void installSelected() } }, `安装可安装的 ${accepted.length} 项`),
        ],
      },
      h('p', { style: { margin: '0 0 8px', fontSize: 13, lineHeight: '20px', color: C.secondary } },
        '每行输入一条 npm 包规格，也可用逗号分隔。例如 ', h('code', { style: { fontFamily: C.mono, fontSize: 12 } }, 'dsh-plugin-foo'), ' 或 ', h('code', { style: { fontFamily: C.mono, fontSize: 12 } }, 'dsh-plugin-foo@1.2.3'), '。DSH 会先预检，再通过原生安装器逐个安装。'),
      h('textarea', {
        value: text, rows: 6, spellCheck: false, disabled: busy,
        'aria-label': '组合包规格', placeholder: '每行一条组合包规格',
        onChange: (event) => { setText(event.target.value); setPreview(null); setLocalError(null) },
        style: {
          boxSizing: 'border-box', width: '100%', resize: 'vertical', fontFamily: C.mono, fontSize: 12.5,
          lineHeight: '19px', color: C.primary, background: C.layer2, border: `1px solid ${C.border}`,
          borderRadius: C.radius, padding: '8px 10px', outline: 'none',
        },
      }),
      h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, margin: '5px 0 10px', fontSize: 11.5, color: C.tertiary } },
        h('span', null, `已解析 ${specs.length} 条`),
        h('span', null, `上限 ${limits.maxCount} 条，单条 ${limits.maxLength} 字符`)),
      localError ? h(Notice, { tone: 'error', style: { marginBottom: 8 } }, localError) : null,
      st.callError ? h(Notice, { tone: 'error', style: { marginBottom: 8 } }, st.callError) : null,
      preview ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7, marginTop: 10 } },
        h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.primary } }, `预检结果：${accepted.length} 项可安装，${preview.length - accepted.length} 项需要处理`),
        ...preview.map((row) => h('div', { key: row.spec, style: { border: `1px solid ${row.installable ? C.borderSoft : `color-mix(in srgb, ${C.danger} 25%, transparent)`}`, borderRadius: C.radius, padding: '9px 11px', background: row.installable ? C.layer2 : `color-mix(in srgb, ${C.danger} 5%, transparent)` } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7 } },
            h('code', { style: { fontFamily: C.mono, fontSize: 12.5, color: C.primary, overflowWrap: 'anywhere' } }, row.spec),
            h(Badge, { tone: row.installable ? 'success' : 'error' }, row.installable ? '可安装' : '不可安装'),
            row.name ? h('span', { style: { fontSize: 12, color: C.secondary } }, `${row.name}${row.version ? `@${row.version}` : ''}`) : null),
          row.description ? h('div', { style: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: C.secondary } }, row.description) : null,
          !row.installable ? h('div', { style: { marginTop: 4, fontSize: 12, lineHeight: '18px', color: C.danger } },
            `${INSPECT_PROBLEMS[row.problem] || '无法预检'}：${row.reason || 'DSH 没有接受这个规格。'}`) : (row.bundle === null
            ? h('div', { style: { marginTop: 4, fontSize: 11.5, lineHeight: '17px', color: C.tertiary } }, 'DSH 将在拉取内容后确认它是否真的是组合包。') : null)))) : null,
      preview && accepted.length > 0 ? h('div', { style: { marginTop: 10, fontSize: 11.5, lineHeight: '17px', color: C.tertiary } }, '确认后会按上方顺序依次安装可安装项。若 DSH 要求批准某个包的构建脚本，任务会暂停并等待你选择“批准并重试”或“跳过此项”。') : null)
    }

    function OverviewTab(props) {
      const { store, openPluginsPage } = props
      const st = useStore(store)
      const snap = st.snapshot
      const [filter, setFilter] = React.useState('all')
      const [showShipped, setShowShipped] = React.useState(true)
      const [query, setQuery] = React.useState('')
      const [selected, setSelected] = React.useState([])
      const [installOpen, setInstallOpen] = React.useState(false)
      const [confirm, setConfirm] = React.useState(null)
      const [jobCollapsed, setJobCollapsed] = React.useState(false)
      const [gitOpen, setGitOpen] = React.useState(false)
      const [proxyDraft, setProxyDraft] = React.useState('')
      const rowIsListed = (row) => row.listed === true || (row.listed === undefined && row.installed === true)
      const rowIsShipped = (row) => row.shipped === true || (row.shipped === undefined && row.official === true && row.installed === false)

      const openDetail = React.useCallback((name) => {
        if (typeof props.openPackage === 'function') { props.openPackage(name); return }
        try {
          const navigation = typeof props.ctx?.get === 'function' ? props.ctx.get('pluginNavigation') : null
          if (navigation && typeof navigation.openBundle === 'function') { navigation.openBundle(name); return }
        } catch { /* fall through to the plugin panel */ }
        openPluginsPage?.()
      }, [props.openPackage, props.ctx, openPluginsPage])

      React.useEffect(() => {
        if (!snap) return
        const selectable = new Set(snap.rows.filter((row) => rowIsListed(row) && (showShipped || !rowIsShipped(row)) && (row.toggleable || row.removable)).map((row) => row.name))
        setSelected((current) => {
          const next = current.filter((name) => selectable.has(name))
          return next.length === current.length ? current : next
        })
      }, [snap?.revision, showShipped])

      if (st.loading && !snap) {
        return h(Card, { 'aria-busy': 'true', style: { textAlign: 'center', padding: 28, color: C.secondary } }, '正在读取组合包与更新状态…')
      }
      if (!snap) {
        return h(Notice, { tone: 'error' }, `无法连接更新器 Host 服务：${st.error || '未知错误'}`,
          h('div', { style: { marginTop: 8 } }, h(Button, { size: 'sm', onClick: () => { void store.refresh() } }, '重试')))
      }

      const listed = snap.rows.filter(rowIsListed)
      const shippedCount = listed.filter(rowIsShipped).length
      const sourceRows = listed.filter((row) => showShipped || !rowIsShipped(row))
      const updates = sourceRows.filter((row) => row.canUpdate)
      const gitUpdates = sourceRows.filter((row) => row.check?.status === 'git-update-available')
      const busy = snap.busy || st.pending
      const checking = snap.check?.status === 'checking'
      const gitChecking = snap.gitCheck?.status === 'checking'
      const gitConfigBusy = busy || gitChecking
      const selectedRows = sourceRows.filter((row) => selected.includes(row.name))
      const toggleTargets = selectedRows.filter((row) => row.toggleable)
      const removeTargets = selectedRows.filter((row) => row.removable)
      const visible = sourceRows.filter((row) => {
        if (filter === 'updates' && !(row.canUpdate || row.check?.status === 'git-update-available' || (row.self && row.check?.status === 'update-available'))) return false
        if (filter === 'enabled' && !row.enabled) return false
        if (filter === 'disabled' && row.enabled) return false
        const term = query.trim().toLowerCase()
        if (term && !`${row.name} ${row.title} ${row.description || ''}`.toLowerCase().includes(term)) return false
        return true
      })
      const selectableVisible = visible.filter((row) => row.toggleable || row.removable)
      const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((row) => selected.includes(row.name))
      const toggleSelect = (name) => setSelected((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name])
      const toggleAllVisible = () => setSelected((current) => {
        const names = new Set(selectableVisible.map((row) => row.name))
        if (allVisibleSelected) return current.filter((name) => !names.has(name))
        return [...new Set([...current, ...names])]
      })
      const clearError = () => store.clearError()
      const doSetEnabled = async (names, enabled) => {
        const reply = await store.invoke('setEnabled', { names, enabled })
        if (reply.ok) setSelected([])
        return reply.ok
      }
      const doUpdate = async (row) => {
        if (busy) return
        setJobCollapsed(false)
        await store.invoke('update', { name: row.name, targetVersion: row.check.targetVersion })
      }
      const doChannel = async (channel) => {
        if (busy || checking || channel === snap.channel) return
        await store.invoke('setChannel', { channel })
      }
      const doSetPreferences = async (patch) => {
        const reply = await store.invoke('setPreferences', patch)
        if (reply.ok && Object.hasOwn(patch, 'gitProxy')) setProxyDraft('')
        return reply.ok
      }
      const doCheckGit = async () => {
        if (busy || checking || gitChecking) return
        await store.invoke('checkGit', {})
      }
      const askRemove = (names) => setConfirm({
        title: names.length === 1 ? `删除 ${names[0]}？` : `删除所选的 ${names.length} 个组合包？`,
        body: 'DSH 会从当前 profile 移除这些组合包。若另一个插件仍在引用它们，DSH 可能拒绝删除。',
        label: '确认删除',
        action: async () => {
          const reply = await store.invoke('removeBundle', { names })
          if (reply.ok) setSelected([])
          return reply.ok
        },
      })
      const confirmAction = async () => {
        if (!confirm) return
        const ok = await confirm.action()
        if (ok) setConfirm(null)
      }

      const grid = '24px minmax(120px, 1.6fr) minmax(66px, 0.55fr) minmax(66px, 0.55fr) 88px minmax(96px, 1.1fr) max-content'
      const cell = (content, style) => h('div', { style: { minWidth: 0, ...style } }, content)
      const rowAction = (row) => {
        const live = row.live
        const currentBusy = busy || (live && ['validating', 'running', 'waiting-approval'].includes(live.status))
        const selfCanUpdate = row.self && row.check?.status === 'update-available'
        const gitCanUpdate = row.check?.status === 'git-update-available'
        return h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5, justifyContent: 'flex-end' } },
          row.canUpdate ? h(Button, {
            variant: 'primary', size: 'sm', disabled: currentBusy,
            'aria-label': `更新 ${row.title} 到 ${row.check.targetVersion}`,
            title: `通过 DSH 原生安装器更新到 ${row.check.targetVersion}`,
            onClick: () => { void doUpdate(row) },
          }, '更新') : null,
          selfCanUpdate ? h(Button, {
            variant: 'primary', size: 'sm', onClick: () => openDetail(row.name),
            title: '更新器不会改写自身；在官方插件详情页手动更新',
          }, '手动更新') : null,
          gitCanUpdate ? h(Button, {
            variant: 'primary', size: 'sm', onClick: () => openDetail(row.name),
            title: 'Git 更新仅做只读检测；请到官方插件详情页手动更新',
          }, '去详情') : null,
          row.toggleable ? h(Button, {
            size: 'sm', disabled: currentBusy,
            onClick: () => { void doSetEnabled([row.name], !row.enabled) },
          }, row.enabled ? '关闭' : '启用') : null,
          row.removable ? h(Button, {
            variant: 'danger', size: 'sm', disabled: currentBusy,
            onClick: () => askRemove([row.name]),
          }, '删除') : null,
          !row.canUpdate && !selfCanUpdate && !gitCanUpdate && !row.toggleable && !row.removable
            ? h('span', { style: { fontSize: 11.5, color: C.tertiary, whiteSpace: 'nowrap' }, title: row.readOnlyReason || '由 DSH 安装提供或受保护' }, 'DSH 托管')
            : null)
      }
      const rowView = (row) => {
        const check = row.check ?? { status: 'unchecked', message: '' }
        const [checkText, checkTone] = CHECK_STATUS[check.status] ?? [check.status || '未知', 'neutral']
        const live = row.live
        const [liveLabel, liveTone] = live ? statusOf(live.status) : [null, null]
        const selectable = row.toggleable || row.removable
        const selfUpdate = row.self && check.status === 'update-available'
        const gitUpdate = check.status === 'git-update-available'
        const highlight = row.canUpdate || selfUpdate || gitUpdate
        return h('div', {
          key: row.name,
          'data-updater-row': row.name,
          'data-update-available': highlight ? 'true' : 'false',
          style: {
            display: 'grid', gridTemplateColumns: grid, alignItems: 'start', columnGap: 8, rowGap: 4,
            padding: '10px 12px', borderRadius: C.radius,
            background: highlight ? `color-mix(in srgb, ${C.brand} 5%, transparent)` : 'transparent',
            border: `1px solid ${highlight ? `color-mix(in srgb, ${C.brand} 18%, transparent)` : 'transparent'}`,
          },
        },
        cell(h('input', {
          type: 'checkbox', checked: selected.includes(row.name), disabled: !selectable || busy, style: { marginTop: 3 },
          'aria-label': `选择 ${row.title}`, title: selectable ? '加入批量操作' : '此项不可批量操作',
          onChange: () => toggleSelect(row.name),
        })),
        cell(h('div', null,
          h('button', {
            type: 'button', title: '打开插件详情', 'aria-label': `打开 ${row.title} 的插件详情`,
            onClick: () => openDetail(row.name),
            style: {
              font: 'inherit', fontSize: 13.5, lineHeight: '20px', fontWeight: 600, color: highlight ? C.brand : C.primary,
              background: 'transparent', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', maxWidth: '100%',
            },
          }, row.title, h('span', { style: { fontSize: 11.5, fontWeight: 400, color: C.tertiary } }, '详情 ↗')),
          h('div', { style: { marginTop: 2, display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' } },
            h('code', { style: { fontFamily: C.mono, fontSize: 11.5, color: C.tertiary, overflowWrap: 'anywhere' } }, row.name),
            row.self ? h(Badge, { tone: 'brand' }, '本插件') : null,
            row.official ? h(Badge, { tone: 'neutral' }, 'DSH') : null,
            !row.enabled ? h(Badge, { tone: 'neutral' }, '已关闭') : null))),
        cell(h('span', { style: { fontFamily: C.mono, fontSize: 12.5, lineHeight: '20px', color: C.primary, overflowWrap: 'anywhere' } }, row.version || '未知')),
        cell(h('span', { style: { fontFamily: C.mono, fontSize: 12.5, lineHeight: '20px', color: highlight ? C.brand : C.secondary, overflowWrap: 'anywhere' } },
          check.targetVersion || (check.status === 'unchecked' || check.status === 'checking' ? '—' : '—'))),
        cell(h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
          check.status !== 'unchecked' ? h(Badge, { tone: checkTone, title: check.message }, checkText) : null,
          live ? h(Badge, { tone: liveTone, title: live.message || '' }, liveLabel) : null,
          check.status === 'unchecked' && !live ? h('span', { style: { fontSize: 12, lineHeight: '20px', color: C.tertiary } }, '—') : null)),
        cell(h('div', { title: live?.message || check.message || '' },
          h('div', { style: { fontSize: 12, lineHeight: '20px', color: live && live.status === 'failed' ? C.danger : C.secondary, overflowWrap: 'anywhere' } },
            live?.message || check.message || '尚未检查版本。'))),
        cell(rowAction(row)))
      }

      return h('section', { 'data-updater-tab': 'overview', style: { display: 'flex', flexDirection: 'column', gap: 8, color: C.primary, fontSize: 13 } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
          h('div', { style: { minWidth: 220, flex: '1 1 320px' } },
            h('h2', { style: { margin: '0 0 4px', fontSize: 16, fontWeight: 600, lineHeight: '22px' }, title: '通过 DSH 原生的组合包清单、版本查询与安装器管理。' }, '组合包版本与更新'),
            h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
              h('span', { style: { fontSize: 12, color: C.tertiary } }, '更新通道'),
              h('div', { role: 'group', 'aria-label': '更新通道', style: { display: 'inline-flex', gap: 4 } },
                h('button', { type: 'button', style: selectStyle(snap.channel === 'stable'), disabled: busy || checking, onClick: () => { void doChannel('stable') }, title: '只看正式版本' }, '稳定版'),
                h('button', { type: 'button', style: selectStyle(snap.channel === 'beta'), disabled: busy || checking, onClick: () => { void doChannel('beta') }, title: '也考虑预发布版本' }, '测试版')))),
          h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end', flex: '1 1 auto' } },
            h(Button, { size: 'sm', disabled: busy || checking, onClick: () => { void store.invoke('refresh', {}) } }, '刷新列表'),
            h(Button, { size: 'sm', disabled: busy || checking, onClick: () => { void store.invoke('checkAll', {}) } }, checking ? `检查中 ${snap.check.completed}/${snap.check.total}` : '检查更新'),
            h(Button, {
              size: 'sm', disabled: busy || checking || gitChecking,
              title: '只读执行 git ls-remote 检查固定提交的 Git 来源组合包；不会安装或更新',
              onClick: () => { void doCheckGit() },
            }, gitChecking ? `Git 检查中 ${snap.gitCheck.completed}/${snap.gitCheck.total}` : '检查 Git 更新'),
            h(Button, { size: 'sm', disabled: snap.busy, onClick: () => setInstallOpen(true) }, '批量安装…'),
            h(Button, {
              variant: 'primary', size: 'sm', disabled: busy || checking || updates.length === 0,
              title: '依次通过 DSH 原生更新器更新所有可更新项（不含本插件自身）',
              onClick: () => { setJobCollapsed(false); void store.invoke('updateAll', {}) },
            }, updates.length > 0 ? `全部更新 (${updates.length})` : '全部更新'))),

        h('div', { 'data-updater-git-settings': 'true', style: { padding: '8px 11px', background: C.layer2, borderRadius: C.radius, border: `1px solid ${C.borderSoft}` } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { minWidth: 220, flex: '1 1 360px' } },
              h('strong', { style: { fontSize: 12.5, fontWeight: 600 } }, 'Git 更新检测'),
              h('div', { style: { marginTop: 2, fontSize: 11.5, lineHeight: '17px', color: C.tertiary } },
                '可选，默认关闭。只读运行 git ls-remote，不安装、不拉取、不修改组合包；检测到新提交后请到官方详情页手动更新。',
                snap.git?.proxyConfigured ? ` 当前代理：${snap.git.proxyLabel}` : '')),
            h(Button, { size: 'sm', onClick: () => setGitOpen(!gitOpen), 'aria-expanded': gitOpen }, gitOpen ? '收起 Git 设置' : 'Git 更新设置')),
          gitOpen ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 9, paddingTop: 9, borderTop: `1px solid ${C.borderSoft}` } },
            h('label', { style: { display: 'inline-flex', alignItems: 'flex-start', gap: 7, fontSize: 12.5, lineHeight: '18px', color: C.primary, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: snap.git?.startup === true, disabled: gitConfigBusy,
                style: { marginTop: 2 },
                onChange: (event) => { void doSetPreferences({ gitStartup: event.target.checked }) },
              }),
              h('span', null, '启动时检查 Git 更新',
                h('span', { style: { display: 'block', fontSize: 11.5, color: C.tertiary } }, '开启后会在每次 DSH 启动时、注册表检查之后执行只读检测；发现更新时显示在角落通知中。'))),
            h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
              h('input', {
                type: 'password', value: proxyDraft, autoComplete: 'off', spellCheck: false,
                name: 'plugins-updater-git-proxy', 'aria-label': 'Git 代理地址（只写）',
                placeholder: snap.git?.proxyConfigured ? '已保存代理；输入新地址即可替换' : 'Git 代理（可选），如 http://host:port 或 socks5://…',
                disabled: gitConfigBusy,
                onChange: (event) => setProxyDraft(event.target.value),
                style: { flex: '1 1 300px', minWidth: 220, font: 'inherit', fontSize: 12.5, color: C.primary, background: C.card, border: `1px solid ${C.border}`, borderRadius: C.radius, padding: '5px 9px', outline: 'none' },
              }),
              h(Button, {
                size: 'sm', disabled: gitConfigBusy || !proxyDraft.trim(),
                title: '保存只用于 Git HTTP(S) 检测的代理；已保存的代理不会回填到输入框',
                onClick: () => { void doSetPreferences({ gitProxy: proxyDraft }) },
              }, '保存代理'),
              snap.git?.proxyConfigured ? h(Button, {
                size: 'sm', disabled: gitConfigBusy,
                onClick: () => { void doSetPreferences({ gitProxy: '' }) },
              }, '清除已保存代理') : null),
            h('div', { style: { fontSize: 11.5, lineHeight: '17px', color: C.tertiary } },
              '代理只作用于 Git 的 HTTP(S) 远程，不影响 SSH 或 git://；凭证保存后不会回显。也可以设置系统环境变量。')) : null),

        snap.inventory?.status === 'error' ? h(Notice, { tone: 'error' }, `读取插件清单失败：${snap.inventory.error || '未知错误'}`) : null,
        snap.startup?.status === 'error' ? h(Notice, { tone: 'warn' }, `启动时版本检查未完成：${snap.startup.error || '未知错误'}`) : null,
        st.callError ? h(Notice, { tone: 'error', dismiss: clearError }, st.callError) : null,
        snap.selfUpdate ? h(Notice, { tone: 'info' },
          `本插件有新版本：${snap.selfUpdate.current || '当前版本'} → ${snap.selfUpdate.target}。更新器不会通过自身改写自己，请到官方插件详情页手动更新。`,
          h('div', { style: { marginTop: 6 } }, h(Button, { size: 'sm', onClick: () => openDetail(snap.self) }, '打开本插件详情'))) : null,
        snap.inventory?.status === 'loading' ? h(Notice, null, '正在加载组合包…') : null,

        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            [['all', '全部'], ['updates', '可更新'], ['enabled', '已启用'], ['disabled', '已关闭']].map(([value, label]) =>
              h('button', { key: value, type: 'button', style: selectStyle(filter === value), onClick: () => setFilter(value) },
                value === 'updates' ? `${label} ${updates.length + gitUpdates.length + (snap.selfUpdate ? 1 : 0)}` : value === 'all' ? `${label} ${sourceRows.length}` : label)),
            h('label', {
              title: '显示或隐藏随 DSH 安装提供的官方组合包；这些组合包不参与注册表更新',
              style: {
                display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 9px', border: `1px solid ${C.border}`,
                borderRadius: C.radius, background: showShipped ? C.layer2 : 'transparent', color: C.secondary,
                fontSize: 12.5, lineHeight: '20px', cursor: 'pointer', userSelect: 'none',
              },
            },
            h('input', { type: 'checkbox', checked: showShipped, onChange: (event) => setShowShipped(event.target.checked), 'aria-label': '显示 DSH 自带插件' }),
            `显示 DSH 自带 (${shippedCount})`)),
          h('input', {
            type: 'search', value: query, onChange: (event) => setQuery(event.target.value),
            placeholder: '搜索名称或描述', 'aria-label': '搜索组合包',
            style: { marginLeft: 'auto', font: 'inherit', fontSize: 12.5, color: C.primary, background: C.layer2, border: `1px solid ${C.border}`, borderRadius: C.radius, padding: '5px 9px', minWidth: 170, outline: 'none' },
          })),
        h('div', { style: { fontSize: 12.5, color: C.tertiary } },
          checking ? `正在通过 DSH 检查版本：${snap.check.completed}/${snap.check.total}…` : snap.check?.status === 'error' ? '最近一次检查失败。' : snap.check?.status === 'done' ? `已检查 ${snap.check.total} 个已安装组合包。` : '尚未完整检查。启动检查会自动运行，也可以点击“检查更新”。',
          snap.check?.checkedAt ? ` · ${new Date(snap.check.checkedAt).toLocaleTimeString()}` : ''),
        h('div', { 'data-updater-git-status': 'true', style: { fontSize: 11.5, lineHeight: '17px', color: snap.gitCheck?.status === 'error' ? C.danger : C.tertiary } },
          gitChecking ? `正在只读检查 Git 更新：${snap.gitCheck.completed}/${snap.gitCheck.total}…`
            : snap.gitCheck?.status === 'done'
              ? (snap.gitCheck.total === 0 ? '已只读检查 Git 更新：没有需要检查的 Git 组合包。' : `已只读检查 ${snap.gitCheck.total} 个 Git 组合包；Git 更新需在详情页手动完成。`) + (snap.gitCheck.checkedAt ? ` · ${new Date(snap.gitCheck.checkedAt).toLocaleTimeString()}` : '')
              : snap.gitCheck?.status === 'error'
                ? `Git 更新检查失败：${snap.gitCheck.error || '未知错误'}`
                : snap.git?.startup
                  ? '启动时 Git 只读检测已开启；也可以点击“检查 Git 更新”。'
                  : 'Git 更新检测未随启动运行，默认关闭。'),

        selected.length > 0 ? h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7, padding: '8px 11px', background: C.layer2, borderRadius: C.radius, border: `1px solid ${C.borderSoft}` } },
          h('strong', { style: { fontSize: 12.5 } }, `已选 ${selected.length} 项`),
          h(Button, { size: 'sm', disabled: busy || toggleTargets.length === 0, onClick: () => { void doSetEnabled(toggleTargets.map((row) => row.name), true) } }, `启用${toggleTargets.length !== selectedRows.length ? `可启用项 (${toggleTargets.length})` : ''}`),
          h(Button, { size: 'sm', disabled: busy || toggleTargets.length === 0, onClick: () => { void doSetEnabled(toggleTargets.map((row) => row.name), false) } }, `关闭${toggleTargets.length !== selectedRows.length ? `可关闭项 (${toggleTargets.length})` : ''}`),
          h(Button, { variant: 'danger', size: 'sm', disabled: busy || removeTargets.length === 0, onClick: () => askRemove(removeTargets.map((row) => row.name)) }, `删除可删除项 (${removeTargets.length})`),
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => setSelected([]), style: { marginLeft: 'auto' } }, '清空选择')) : null,

        snap.job ? h(JobPanel, { store, collapsed: jobCollapsed, onToggle: () => setJobCollapsed(!jobCollapsed) }) : null,

        h(Card, { style: { padding: 0, overflow: 'hidden' } },
          listed.length === 0 ? h('div', { style: { padding: 24, textAlign: 'center', color: C.secondary, fontSize: 13 } }, '当前没有已安装的组合包。可使用“批量安装…”输入组合包规格。') :
            h('div', { style: { overflowX: 'auto' } },
              h('div', { style: { minWidth: 700 } },
                h('div', { style: { display: 'grid', gridTemplateColumns: grid, columnGap: 8, alignItems: 'center', padding: '8px 12px', background: C.layer2, borderBottom: `1px solid ${C.borderSoft}`, fontSize: 11.5, color: C.tertiary, fontWeight: 600 } },
                  h('input', { type: 'checkbox', checked: allVisibleSelected, disabled: selectableVisible.length === 0 || busy, 'aria-label': '选择当前列表中的全部可批量操作项', onChange: toggleAllVisible }),
                  h('span', null, '组合包'), h('span', null, '当前版本'), h('span', null, '最新版本'), h('span', null, '状态'), h('span', null, '说明'), h('span', { style: { textAlign: 'right' } }, '操作')),
                visible.length === 0
                  ? h('div', { style: { padding: 24, textAlign: 'center', color: C.secondary, fontSize: 13 } }, listed.length === 0 ? '' : '当前筛选条件下没有组合包。')
                  : h('div', { style: { padding: 4 } }, ...visible.map((row) => rowView(row)))))),

        h('div', { style: { fontSize: 11.5, lineHeight: '18px', color: C.tertiary } },
          '说明：版本查询和所有安装/更新/删除/启用/关闭操作均由 DSH 原生 PluginManager 完成；本页不直接访问 npm 注册表，不执行 Git 安装或更新。Git 来源只在检查时运行只读的 git ls-remote，新提交需到官方插件详情页手动更新。'),

        installOpen ? h(InstallDialog, { store, snapshot: snap, onClose: () => setInstallOpen(false) }) : null,
        confirm ? h(Modal, {
          title: confirm.title, width: 460, onClose: st.pending ? undefined : () => setConfirm(null),
          footer: [
            h(Button, { key: 'cancel', disabled: st.pending, onClick: () => setConfirm(null) }, '取消'),
            h(Button, { key: 'ok', variant: 'danger', disabled: st.pending, onClick: () => { void confirmAction() } }, st.pending ? '处理中…' : confirm.label),
          ],
        },
        h('p', { style: { margin: 0, fontSize: 13, lineHeight: '21px', color: C.secondary } }, confirm.body),
        st.callError ? h(Notice, { tone: 'error', style: { marginTop: 10 } }, st.callError) : null) : null)
    }

    // ── corner notifier (shell.overlay) ──────────────────────────────────

    function UpdateToast({ store, openPluginsPage, navigateToDetail }) {
      const st = useStore(store)
      const snap = st.snapshot
      if (!snap) return null
      const toastJobId = st.toastJobId
      const job = snap.job && toastJobId && snap.job.id === toastJobId ? snap.job : null
      const notice = snap.notice
      const showNotice = notice?.visible && !job
      if (!job && !showNotice) return null
      const running = job?.status === 'running'
      const registryNames = Array.isArray(notice?.names) ? notice.names : []
      const gitNames = Array.isArray(notice?.gitNames) ? notice.gitNames : []
      const listed = [
        ...registryNames.map((name) => ({ name, kind: 'auto' })),
        ...gitNames.map((name) => ({ name, kind: 'git' })),
      ]
      const selfOnly = notice && registryNames.length === 0 && gitNames.length === 0 && Boolean(notice.selfVersion)
      const completedWithSkips = job?.status === 'completed' && (job.summary?.skipped ?? 0) > 0
      const close = async () => {
        if (job) {
          store.releaseToastJob()
          if (st.callError) store.clearError()
          return
        }
        await store.invoke('dismissNotice', {})
      }
      const updateAll = async () => {
        const reply = await store.invoke('updateAll', {})
        if (reply.ok && reply.value?.job?.id) store.trackToastJob(reply.value.job.id)
      }
      return h('aside', {
        'data-updater-toast': 'true', role: 'status', 'aria-live': 'polite',
        style: {
          position: 'fixed', right: 18, bottom: 18, zIndex: 11000,
          width: 'min(380px, calc(100vw - 24px))', maxHeight: 'min(70vh, 560px)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          background: C.card, color: C.primary, borderRadius: C.radiusLg,
          border: `1px solid ${C.border}`, boxShadow: 'var(--dsw-elevation-prominent, 0 14px 38px rgba(0,0,0,0.22))',
          fontFamily: 'inherit', fontSize: 13,
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, padding: '11px 13px 9px', borderBottom: `1px solid ${C.borderSoft}` } },
        h('div', null,
          h('div', { style: { fontSize: 14, fontWeight: 600 } },
            job ? (running ? `正在处理：${job.title}` : job.status === 'cancelled' ? '任务已取消' : job.status === 'completed' ? (completedWithSkips ? '任务已完成 · 有跳过项' : '任务已完成') : '任务已结束，请查看结果') : selfOnly ? '本插件有新版本' : `发现 ${notice.foundCount} 个组合包可更新`),
          h('div', { style: { marginTop: 2, fontSize: 11.5, color: C.tertiary } },
            job ? `${job.title} · ${running ? `进度 ${jobProgress(job)}` : jobSummaryText(job)}` : `更新通道：${snap.channel === 'beta' ? '测试版' : '稳定版'}${gitNames.length > 0 ? ' · 含 Git 只读检测' : ''}`)),
        h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void close() }, 'aria-label': '关闭更新通知', style: { padding: '0 4px' } }, '✕')),
      h('div', { style: { padding: '10px 13px', overflowY: 'auto', minHeight: 0 } },
        job ? h(JobItems, { job, pendingApproval: snap.pendingApproval, store, compact: true }) : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
          ...listed.slice(0, 6).map(({ name, kind }) => {
            const row = snap.rows.find((entry) => entry.name === name)
            return h('button', {
              key: `${kind}:${name}`, type: 'button', onClick: () => navigateToDetail(name),
              title: '打开插件详情',
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left', font: 'inherit', cursor: 'pointer', border: `1px solid ${C.borderSoft}`, borderRadius: C.radius, padding: '6px 8px', background: C.layer2, color: C.primary },
            },
            h('span', { style: { fontSize: 12.5, overflowWrap: 'anywhere', fontWeight: 500 } }, row?.title || name),
            h('span', { style: { fontFamily: C.mono, fontSize: 11.5, color: kind === 'git' ? C.warn : C.brand, whiteSpace: 'nowrap' } }, `${row?.version || '?'} → ${row?.check?.targetVersion || '?'}${kind === 'git' ? ' · 手动' : ''}`))
          }),
          listed.length > 6 ? h('div', { style: { fontSize: 11.5, color: C.tertiary } }, `还有 ${listed.length - 6} 个，请到插件页查看。`) : null,
          notice.selfVersion ? h('div', { style: { fontSize: 12, lineHeight: '18px', padding: '7px 9px', borderRadius: C.radius, background: C.warnBg, color: C.primary } },
            `本插件自身有新版 ${notice.selfVersion}；更新器不会改写自身，请到官方插件页手动更新。`,
            h('button', { type: 'button', onClick: () => navigateToDetail(snap.self), style: { marginLeft: 5, border: 0, background: 'transparent', color: C.brand, cursor: 'pointer', font: 'inherit', textDecoration: 'underline', padding: 0 } }, '打开详情')) : null,
          st.callError ? h(Notice, { tone: 'error', style: { padding: '6px 8px' } }, st.callError) : null),
        job && snap.pendingApproval ? h('div', { style: { marginTop: 8, fontSize: 11.5, lineHeight: '17px', color: C.warn } }, '任务正在等待你对构建脚本的选择。请在上方确认或跳过；不会自动批准任何脚本。') : null,
        job && !running ? h('div', { style: { marginTop: 8, fontSize: 12, lineHeight: '18px', color: C.secondary } },
          job.items.some((item) => item.status === 'restart-required') ? '部分更改需要重启 DSH 才能生效。' : '关闭此通知不会影响已完成的更改。') : null),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, padding: '9px 13px 11px', borderTop: `1px solid ${C.borderSoft}`, background: C.layer2 } },
        job ? (running
          ? h(Button, { variant: 'danger', size: 'sm', disabled: st.pending, onClick: () => { void store.invoke('cancel', {}) } }, job.cancelRequested ? '正在取消…' : '取消剩余项目')
          : h(Button, { variant: 'primary', size: 'sm', onClick: () => { void close() } }, '知道了'))
          : [
            h(Button, { key: 'link', size: 'sm', onClick: () => openPluginsPage?.() }, '打开插件页'),
            registryNames.length > 0 ? h(Button, { key: 'all', variant: 'primary', size: 'sm', disabled: st.pending || snap.busy, onClick: () => { void updateAll() } }, st.pending ? '正在启动…' : `全部更新 (${registryNames.length})`) : null,
            h(Button, { key: 'dismiss', size: 'sm', disabled: st.pending, onClick: () => { void close() } }, '稍后提醒'),
          ]))
    }

    // ── native remote mounting and slot registration ─────────────────────

    function strictCodec(symbol) {
      return {
        mode: 'strict', typeSymbol: `${PLUGIN_ID}/typert#${symbol}`,
        schema: ANY_VALUE_SCHEMA, create: () => ANY_VALUE_SCHEMA,
      }
    }

    function descriptorFor(method) {
      return {
        id: `${PLUGIN_ID}#pluginsUpdater/${method}`,
        service: 'pluginsUpdater', namespace: 'pluginsUpdater', method,
        invocation: { kind: 'direct' },
        parameters: PAYLOAD_METHODS.has(method)
          ? [{ name: 'payload', wire: 'payload', source: 'json', codec: strictCodec('AnyValue') }]
          : [],
        result: strictCodec('AnyResult'),
        sourceLocation: { file: `${PLUGIN_ID}/lib/index.js`, line: 1, column: 1 },
      }
    }

    function makeCall(ctx) {
      return async function call(method, payload) {
        try {
          const service = typeof ctx.get === 'function' ? ctx.get('remote.pluginsUpdater') : null
          if (!service || typeof service[method] !== 'function') {
            return { ok: false, error: 'Host 更新器服务未连接；请确认 dsh-pluginupdate-helper 已启用（如有需要请重启 DSH）。' }
          }
          const reply = PAYLOAD_METHODS.has(method)
            ? await service[method](payload ?? {})
            : await service[method]()
          if (reply && reply.ok === true) return { ok: true, value: reply.value }
          return { ok: false, error: errorMessage(reply?.error ?? reply) }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      }
    }

    async function apply(ctx) {
      let disposeMount
      try {
        disposeMount = await ctx.remote.$mount({ package: PLUGIN_ID, descriptors: METHODS.map(descriptorFor) })
      } catch (error) {
        console.error(`[${PLUGIN_ID}] mount failed:`, error)
      }
      const store = createStore(makeCall(ctx))
      const openPluginsPage = () => {
        try { ctx.layout?.selectPanel?.('plugins') } catch (error) { console.warn(`[${PLUGIN_ID}] cannot open plugins panel`, error) }
      }
      const navigateToDetail = (name) => {
        try {
          const navigation = typeof ctx.get === 'function' ? ctx.get('pluginNavigation') : null
          if (navigation && typeof navigation.openBundle === 'function') { navigation.openBundle(name); return }
          if (typeof ctx.pluginNavigation?.openBundle === 'function') { ctx.pluginNavigation.openBundle(name); return }
        } catch (error) {
          console.warn(`[${PLUGIN_ID}] cannot open bundle detail`, error)
        }
        openPluginsPage()
      }
      const offTab = ctx.slots.inject('plugins.tab', () => ctx.slots.register({
        name: 'plugins.tab', id: 'plugins-updater', order: 60, label: '版本与更新',
        inject: () => ({ store, ctx, openPluginsPage }),
      }, OverviewTab))
      const offToast = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'plugins-updater-toast',
        inject: () => ({ store, openPluginsPage, navigateToDetail }),
      }, UpdateToast))

      return async function cleanup() {
        try { if (typeof offTab === 'function') offTab() } catch { /* already disposed */ }
        try { if (typeof offToast === 'function') offToast() } catch { /* already disposed */ }
        store.dispose()
        try { await disposeMount?.() } catch { /* already unmounted */ }
      }
    }

    module.exports.apply = apply
    module.exports.inject = ['slots', 'remote', 'typert']
    return module.exports
  },
})
