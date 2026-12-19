import { execFile } from 'node:child_process'
import { errorText } from '../shared/logic.js'
import {
  gitChildEnvironment,
  parseGitSource,
  proxyApplies,
  redactProxy,
  redactSecrets,
  shortCommit,
} from '../shared/git.js'

export const GIT_TIMEOUT_MS = 15_000

/**
 * Run `git ls-remote` for one remote. This is the only place the host starts a
 * Git process, and the proxy override exists only in that child's environment.
 * Nothing is fetched into the working tree and no ref is updated.
 *
 * @param {{ remote: string, proxy: string, timeoutMs?: number, gitPath?: string, env?: Record<string, string | undefined> }} input
 * @returns {Promise<string>}
 */
export function runGitRemote(input) {
  const timeoutMs = input.timeoutMs ?? GIT_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    execFile(
      input.gitPath ?? 'git',
      ['ls-remote', '--exit-code', input.remote, 'HEAD'],
      {
        env: gitChildEnvironment(input.env ?? process.env, input.proxy),
        timeout: timeoutMs,
        killSignal: 'SIGTERM',
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (error, stdout) => {
        if (!error) {
          resolve(String(stdout ?? ''))
          return
        }
        // --exit-code uses 2 when the remote has no matching HEAD ref.
        if (error.code === 2) {
          resolve('')
          return
        }
        const wrapped = new Error('git ls-remote failed')
        wrapped.name = 'GitLsRemoteError'
        wrapped.code = error.code ?? null
        wrapped.killed = error.killed === true
        wrapped.signal = error.signal ?? null
        wrapped.timedOut = error.killed === true || error.code === 'ETIMEDOUT'
        reject(wrapped)
      },
    )
  })
}

/** @param {string} stdout */
export function parseRemoteHead(stdout) {
  const first = String(stdout ?? '').trim().split(/\r?\n/u)[0] ?? ''
  const match = /^([0-9a-f]{40}(?:[0-9a-f]{24})?)\s+HEAD$/i.exec(first)
  return match ? match[1].toLowerCase() : null
}

/** @param {any} error @param {string} proxy @param {number} timeoutMs */
function gitFailureMessage(error, proxy, timeoutMs) {
  if (error?.code === 'ENOENT') return '找不到 Git。请确认 git 已安装并在 PATH 中。'
  if (error?.timedOut || error?.killed || error?.code === 'ETIMEDOUT') {
    return `Git 更新检查超时（${Math.round(timeoutMs / 1000)} 秒）。请检查网络${proxy ? '或 Git 代理' : ''}。`
  }
  if (error?.name === 'GitLsRemoteError') {
    return `Git 更新检查失败（退出码 ${error.code ?? '未知'}）。请检查远程地址、网络${proxy ? '或 Git 代理' : ''}设置。`
  }
  return `Git 更新检查失败：${redactSecrets(errorText(error), proxy)}`
}

/**
 * Read-only Git update checks for installed bundles. A registry check and a
 * Git check never share a result: only `update: 'git'` bundles are touched.
 *
 * @param {{
 *   bundles: any[],
 *   proxy?: string,
 *   concurrency?: number,
 *   timeoutMs?: number,
 *   runner?: typeof runGitRemote,
 *   onProgress?: (completed: number, total: number) => void,
 * }} input
 */
export async function checkGitBundles(input) {
  const proxy = typeof input.proxy === 'string' ? input.proxy : ''
  const timeoutMs = input.timeoutMs ?? GIT_TIMEOUT_MS
  const runner = input.runner ?? runGitRemote
  const concurrency = Math.max(1, Math.trunc(input.concurrency ?? 2))
  const rows = (Array.isArray(input.bundles) ? input.bundles : [])
    .filter((bundle) => bundle && bundle.installed === true && bundle.update === 'git')
  const results = {}
  let cursor = 0
  let completed = 0

  async function checkOne(bundle) {
    const base = {
      checkedAt: Date.now(),
      source: 'git',
      installedVersion: bundle.version ?? null,
      installedSource: bundle.source ?? null,
    }
    if (bundle.availability === 'missing') {
      return { ...base, status: 'manual', message: '组合包文件不可用，无法检查 Git 更新。' }
    }
    const parsed = parseGitSource(bundle.source)
    if (!parsed) {
      return {
        ...base,
        status: 'manual',
        message: '无法从 DSH 返回的来源信息中识别固定提交；不猜测仓库，也不发起 Git 更新检测。',
      }
    }
    const applies = proxyApplies(proxy, parsed.scheme)
    const proxyNote = proxy && !applies
      ? parsed.scheme === 'ssh'
        ? '已保存的 Git 代理仅用于 HTTP(S)；SSH 远程不受它控制，本次使用系统 SSH 配置。'
        : '已保存的 Git 代理仅用于 HTTP(S)，不作用于这个 Git 远程；本次使用 Git 自身配置。'
      : applies
        ? `已通过设置中的 Git 代理（${redactProxy(proxy)}）执行只读检测。`
        : ''
    try {
      const stdout = await runner({ remote: parsed.remote, proxy: applies ? proxy : '', timeoutMs })
      const targetCommit = parseRemoteHead(stdout)
      if (!targetCommit) {
        return {
          ...base,
          status: 'unknown',
          currentCommit: parsed.commit,
          message: `Git 远端没有返回可比较的 HEAD 提交。${proxyNote ? ` ${proxyNote}` : ''}`,
        }
      }
      const currentShort = shortCommit(parsed.commit)
      const targetShort = shortCommit(targetCommit)
      if (targetCommit === parsed.commit) {
        return {
          ...base,
          status: 'up-to-date',
          currentCommit: parsed.commit,
          targetCommit,
          message: `Git 远端 HEAD 与已安装提交一致（${currentShort}）。${proxyNote ? ` ${proxyNote}` : ''}`,
        }
      }
      return {
        ...base,
        status: 'git-update-available',
        currentCommit: parsed.commit,
        targetCommit,
        latestVersion: targetShort,
        targetVersion: targetShort,
        scheme: parsed.scheme,
        message: `Git 远端有新提交 ${targetShort}（已安装 ${currentShort}）。更新器只做只读检测，不会自动执行 Git 更新；请到官方插件详情页手动更新。${proxyNote ? ` ${proxyNote}` : ''}`,
      }
    } catch (error) {
      return {
        ...base,
        status: 'error',
        currentCommit: parsed.commit,
        message: gitFailureMessage(error, proxy, timeoutMs),
      }
    }
  }

  async function worker() {
    while (cursor < rows.length) {
      const bundle = rows[cursor++]
      results[bundle.name] = await checkOne(bundle)
      completed += 1
      if (typeof input.onProgress === 'function') input.onProgress(completed, rows.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => worker()))
  return results
}
