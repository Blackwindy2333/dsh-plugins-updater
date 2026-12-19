import test from 'node:test'
import assert from 'node:assert/strict'
import {
  gitChildEnvironment,
  parseGitSource,
  proxyApplies,
  redactProxy,
  redactSecrets,
  shortCommit,
  validateGitProxy,
} from '../lib/shared/git.js'

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)

test('parseGitSource accepts pinned HTTPS, SSH, shorthands and SCP-like remotes', () => {
  assert.deepEqual(parseGitSource(`git+https://github.com/acme/demo.git#${OLD}`), {
    source: `git+https://github.com/acme/demo.git#${OLD}`,
    remote: 'https://github.com/acme/demo.git',
    scheme: 'https',
    commit: OLD,
  })
  assert.equal(parseGitSource(`https://gitlab.com/acme/demo#${NEW.toUpperCase()}`).commit, NEW)
  assert.equal(parseGitSource(`github:acme/demo#${OLD}`).remote, 'https://github.com/acme/demo.git')
  assert.equal(parseGitSource(`gitlab:acme/demo#${OLD}`).remote, 'https://gitlab.com/acme/demo.git')
  assert.equal(parseGitSource(`bitbucket:acme/demo.git#${OLD}`).remote, 'https://bitbucket.org/acme/demo.git')
  assert.deepEqual(parseGitSource(`git@github.com:acme/demo.git#${OLD}`), {
    source: `git@github.com:acme/demo.git#${OLD}`,
    remote: 'ssh://git@github.com/acme/demo.git',
    scheme: 'ssh',
    commit: OLD,
  })
  assert.equal(parseGitSource(`git+ssh://git@example.com/acme/demo.git#${OLD}`).scheme, 'ssh')
})

test('parseGitSource refuses abbreviated commits, unsafe or unsupported forms', () => {
  for (const value of [
    `git+https://github.com/acme/demo.git#${OLD.slice(0, 12)}`,
    `github:acme/demo#main`,
    `file:///tmp/demo#${OLD}`,
    `ext::sh -c evil#${OLD}`,
    `git+https://github.com/acme/demo.git#${OLD}&path:/packages/a`,
    `git+https://github.com/acme/demo.git?x=1#${OLD}`,
    'github:acme/demo',
    null,
    '',
    `git@github.com:acme/demo.git#${'z'.repeat(40)}`,
  ]) assert.equal(parseGitSource(value), null, String(value))
})

test('Git proxy validation accepts only bare HTTP(S)/SOCKS URLs and never reveals credentials', () => {
  assert.deepEqual(validateGitProxy(''), { ok: true, proxy: '', label: '' })
  const accepted = validateGitProxy(' socks5h://alice:topsecret@proxy.example:1080 ')
  assert.equal(accepted.ok, true)
  assert.equal(accepted.proxy, 'socks5h://alice:topsecret@proxy.example:1080')
  assert.equal(accepted.label, 'socks5h://***@proxy.example:1080')
  assert.equal(accepted.label.includes('topsecret'), false)
  assert.equal(accepted.label.includes('alice'), false)
  assert.equal(validateGitProxy('http://127.0.0.1:7890').ok, true)
  assert.equal(validateGitProxy('https://proxy.example').ok, true)
  for (const bad of ['ftp://proxy.example', 'javascript:alert(1)', 'http://proxy.example/path', 'http://proxy.example/?q=1', 'http://proxy.example/#x', 'not a url', 'http://exa mple', 'http://', 'http://proxy.example:99999']) {
    assert.equal(validateGitProxy(bad).ok, false, bad)
  }
  assert.equal(redactProxy('http://user:pass@proxy.example:8080'), 'http://***@proxy.example:8080')
  assert.equal(redactProxy('http://proxy.example:8080'), 'http://proxy.example:8080')
  const proxy = 'http://alice:topsecret@proxy.example:8080'
  const redacted = redactSecrets(`fatal: unable to access ${proxy} topsecret alice https://bob:another@example.test/repo`, proxy)
  for (const secret of ['topsecret', 'alice', 'another']) assert.equal(redacted.includes(secret), false)
  assert.match(redacted, /\*\*\*@proxy\.example/)
  assert.match(redacted, /https:\/\/\*\*\*@example\.test/)
})

test('proxy scope and child environment stay isolated', () => {
  assert.equal(proxyApplies('http://proxy:8080', 'https'), true)
  assert.equal(proxyApplies('http://proxy:8080', 'http'), true)
  assert.equal(proxyApplies('http://proxy:8080', 'ssh'), false)
  assert.equal(proxyApplies('http://proxy:8080', 'git'), false)
  assert.equal(proxyApplies('', 'https'), false)
  const base = { PATH: 'x', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'tester' }
  const env = gitChildEnvironment(base, 'http://user:pass@proxy:8080')
  assert.equal(env.GIT_CONFIG_COUNT, '2')
  assert.equal(env.GIT_CONFIG_KEY_1, 'http.proxy')
  assert.equal(env.GIT_CONFIG_VALUE_1, 'http://user:pass@proxy:8080')
  assert.equal(env.GIT_CONFIG_KEY_0, 'user.name')
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(base.GIT_CONFIG_COUNT, '1', 'caller environment is not mutated')
  assert.equal('GIT_CONFIG_KEY_1' in base, false)
  const noProxy = gitChildEnvironment(base, '')
  assert.equal(noProxy.GIT_CONFIG_COUNT, '1')
  assert.equal('GIT_CONFIG_KEY_1' in noProxy, false)
  assert.equal(shortCommit(OLD), OLD.slice(0, 8))
})
