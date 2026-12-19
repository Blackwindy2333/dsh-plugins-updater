/**
 * Pure Git-source and Git-proxy rules.
 *
 * Git update checks are read-only and deliberately conservative: only a
 * source pinned to an explicit full commit is recognised. Nothing here runs
 * a command or mutates process-wide Git configuration.
 */

const FULL_COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const HOSTED_SHORTHAND = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org',
}
const REMOTE_PROTOCOLS = new Set(['http:', 'https:', 'ssh:', 'git:'])
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'])

/** @param {string} commit */
export function shortCommit(commit) {
  return typeof commit === 'string' ? commit.slice(0, 8) : ''
}

/**
 * Parse a DSH `bundle.source` Git spec. Returns null unless it is a supported
 * remote pinned to a full commit; no guessing from package names or lockfiles.
 *
 * @param {unknown} source
 * @returns {{ source: string, remote: string, scheme: string, commit: string } | null}
 */
export function parseGitSource(source) {
  if (typeof source !== 'string') return null
  let spec = source.trim()
  if (!spec || /[\u0000-\u001f\u007f\s]/u.test(spec)) return null
  if (/^git\+/i.test(spec)) spec = spec.slice(4)
  const hash = spec.lastIndexOf('#')
  if (hash <= 0) return null
  const commit = spec.slice(hash + 1)
  if (!FULL_COMMIT.test(commit)) return null
  let remote = spec.slice(0, hash)

  const shorthand = /^(github|gitlab|bitbucket):([^/:\s]+\/[^:\s]+)$/i.exec(remote)
  if (shorthand) {
    const provider = shorthand[1].toLowerCase()
    const repository = shorthand[2].replace(/\.git$/i, '')
    remote = `https://${HOSTED_SHORTHAND[provider]}/${repository}.git`
  } else if (!remote.includes('://') && /^[^@\s/:]+@[^:\s/]+:[^\s]+$/.test(remote)) {
    // SCP-like Git syntax: user@host:owner/repository.git
    const separator = remote.indexOf(':')
    const authority = remote.slice(0, separator)
    const path = remote.slice(separator + 1).replace(/^\/+/, '')
    const at = authority.lastIndexOf('@')
    remote = `ssh://${authority.slice(0, at)}@${authority.slice(at + 1)}/${path}`
  }

  let url
  try {
    url = new URL(remote)
  } catch {
    return null
  }
  if (!REMOTE_PROTOCOLS.has(url.protocol) || !url.hostname) return null
  if (url.search || url.hash) return null
  return {
    source: source.trim(),
    remote: url.href,
    scheme: url.protocol.slice(0, -1),
    commit: commit.toLowerCase(),
  }
}

/**
 * Validate a user-supplied proxy. Empty string is the explicit "no override"
 * value and keeps Git's normal configuration. Credentials are allowed because
 * Git proxies often need them, but callers must never echo the raw value.
 *
 * @param {unknown} value
 * @returns {{ ok: true, proxy: string, label: string } | { ok: false, error: string }}
 */
export function validateGitProxy(value) {
  if (value === '') return { ok: true, proxy: '', label: '' }
  if (typeof value !== 'string') return { ok: false, error: 'Git 代理必须是字符串。' }
  const proxy = value.trim()
  if (!proxy) return { ok: true, proxy: '', label: '' }
  if (proxy.length > 512) return { ok: false, error: 'Git 代理地址不能超过 512 个字符。' }
  if (/[\u0000-\u001f\u007f\s]/u.test(proxy)) return { ok: false, error: 'Git 代理地址不能包含空白或控制字符。' }
  let url
  try {
    url = new URL(proxy)
  } catch {
    return { ok: false, error: 'Git 代理地址不是合法 URL。' }
  }
  if (!PROXY_PROTOCOLS.has(url.protocol)) {
    return { ok: false, error: 'Git 代理仅支持 HTTP、HTTPS 或 SOCKS 地址（http://、https://、socks5:// 等）。' }
  }
  if (!url.hostname) return { ok: false, error: 'Git 代理地址缺少主机名。' }
  if (url.search || url.hash || (url.pathname && url.pathname !== '/')) {
    return { ok: false, error: 'Git 代理地址只能是协议、主机端口和可选认证信息，不能包含路径、查询或片段。' }
  }
  return { ok: true, proxy, label: redactProxy(proxy) }
}

/**
 * Display-safe form of a proxy URL. User information is replaced wholesale;
 * passwords, tokens and usernames are never returned.
 *
 * @param {string} proxy
 */
export function redactProxy(proxy) {
  if (typeof proxy !== 'string' || !proxy) return ''
  try {
    const url = new URL(proxy)
    const secure = url.username || url.password ? '***@' : ''
    return `${url.protocol}//${secure}${url.host}`
  } catch {
    return '（已配置代理）'
  }
}

/**
 * Best-effort removal of URL credentials and a known proxy value from text
 * that might be surfaced to the UI or written to a diagnostic log.
 *
 * @param {unknown} value
 * @param {string} [proxy]
 */
export function redactSecrets(value, proxy = '') {
  let text = String(value ?? '')
  if (proxy) {
    // Keep the host in a known valid proxy so an error still tells the user
    // which endpoint failed, while replacing the complete raw value first.
    text = text.split(proxy).join(redactProxy(proxy) || '***')
    const candidates = new Set()
    try {
      const url = new URL(proxy)
      if (url.password) candidates.add(decodeURIComponent(url.password))
      if (url.username) candidates.add(decodeURIComponent(url.username))
      if (url.password) candidates.add(encodeURIComponent(decodeURIComponent(url.password)))
    } catch { /* an invalid saved proxy is replaced as-is below */ }
    for (const secret of [...candidates].filter((item) => item.length >= 2).sort((a, b) => b.length - a.length)) {
      text = text.split(secret).join('***')
    }
  }
  return text.replace(/(\b(?:https?|socks4a?|socks5h?):\/\/)([^/\s@]+)@/gi, '$1***@')
}

/**
 * Whether a saved HTTP(S) proxy applies to the given Git remote scheme.
 * Git uses http.proxy for HTTP(S) transports; SSH and git:// are not
 * controlled by it.
 *
 * @param {string} proxy
 * @param {string} scheme
 */
export function proxyApplies(proxy, scheme) {
  return Boolean(proxy) && (scheme === 'http' || scheme === 'https')
}

/**
 * Build a child-only environment that layers one Git config key over the
 * inherited environment. The input object is never mutated.
 *
 * @param {Record<string, string | undefined>} base
 * @param {string} [proxy]
 * @returns {Record<string, string | undefined>}
 */
export function gitChildEnvironment(base, proxy = '') {
  const env = {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
  }
  if (!proxy) return env
  const inherited = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10)
  const count = Number.isInteger(inherited) && inherited >= 0 ? inherited : 0
  env.GIT_CONFIG_COUNT = String(count + 1)
  env[`GIT_CONFIG_KEY_${count}`] = 'http.proxy'
  env[`GIT_CONFIG_VALUE_${count}`] = proxy
  return env
}
