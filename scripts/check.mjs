import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []

function fail(message) {
  problems.push(message)
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(join(root, file), 'utf8'))
  } catch (error) {
    fail(`${file}: ${error.message}`)
    return null
  }
}

function walk(dir) {
  const result = []
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name)
    if (statSync(join(root, rel)).isDirectory()) result.push(...walk(rel))
    else result.push(rel)
  }
  return result
}

const packageJson = readJson('package.json')
if (packageJson) {
  for (const field of ['name', 'version', 'type', 'main', 'dsh', 'exports', 'scripts']) {
    if (!packageJson[field]) fail(`package.json: missing ${field}`)
  }
  if (packageJson.type !== 'module') fail('package.json: type must be module')
  if (packageJson.license !== 'GPL-3.0-only') {
    fail('package.json: license must be GPL-3.0-only to match LICENSE')
  }
  if (!packageJson.dsh?.bundle?.patch) fail('package.json: dsh.bundle.patch is required')
  if (!packageJson.dsh?.client) fail('package.json: dsh.client is required')
  for (const [name, target] of Object.entries(packageJson.exports ?? {})) {
    if (name.includes('*')) continue
    if (!existsSync(join(root, target))) fail(`package.json: export ${name} points to missing ${target}`)
  }
  for (const entry of packageJson.files ?? []) {
    if (!existsSync(join(root, entry))) fail(`package.json: files entry missing: ${entry}`)
  }
  if (!existsSync(join(root, packageJson.main))) fail(`package.json: main missing: ${packageJson.main}`)
}

const allFiles = walk('.')
const jsFiles = allFiles.filter((file) => /\.(?:js|mjs)$/u.test(file) && !file.includes('node_modules'))
for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', join(root, file)], { stdio: 'pipe' })
  } catch (error) {
    fail(`${file}: syntax check failed\n${error.stderr?.toString().trim() ?? error.message}`)
  }
}

const locales = readdirSync(join(root, 'locale')).filter((name) => name.endsWith('.json'))
const localeShapes = new Map()
for (const file of locales) {
  const data = readJson(join('locale', file))
  if (!data) continue
  const keys = []
  const visit = (value, prefix = '') => {
    if (!value || typeof value !== 'object') {
      keys.push(prefix)
      return
    }
    for (const [key, child] of Object.entries(value)) visit(child, prefix ? `${prefix}.${key}` : key)
  }
  visit(data)
  localeShapes.set(file, keys.sort().join('\n'))
}
if (locales.length > 0) {
  const reference = localeShapes.get('zh-CN.json') ?? localeShapes.values().next().value
  for (const [file, shape] of localeShapes) {
    if (shape !== reference) fail(`locale/${file}: key shape differs from zh-CN.json`)
  }
}
for (const required of ['cordis.patch.yml', 'README.md', 'LICENSE', 'icon.svg', 'lib/index.js', 'lib/client.js']) {
  if (!existsSync(join(root, required))) fail(`missing required project file: ${required}`)
}
const licenseText = readFileSync(join(root, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n')
if (!licenseText.startsWith('GNU GENERAL PUBLIC LICENSE\n') || !licenseText.includes('Version 3, 29 June 2007')) {
  fail('LICENSE: expected the GNU General Public License v3 text')
}

if (problems.length > 0) {
  process.stderr.write(`Updater checks failed (${problems.length}):\n\n${problems.join('\n\n')}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`Updater checks passed: ${jsFiles.length} JS modules, ${locales.length} locale file(s), manifest exports resolved.\n`)
}
