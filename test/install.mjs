import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { commandInvocation, execCommandSync, resolveWindowsCommand } from '../scripts/command.mjs'
import { installCacheDir, persistTarball, pickPluginRelease, pickTarball, resolveDshHome } from '../scripts/install.mjs'
import { engineStagingEntries, stageEngine } from '../scripts/pack.mjs'

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

const asset = (name, id = 1) => ({ name, id })
const release = (tag, names, extra = {}) => ({ tag_name: tag, assets: names.map((name, index) => asset(name, index + 1)), ...extra })

check('the tarball for this platform wins', () => {
  const picked = pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-x64.tgz'), asset('dsh-analytics-pspp-0.33.1-win32-x64.tgz')], 'win32', 'x64')
  assert.equal(picked.name, 'dsh-analytics-pspp-0.33.1-win32-x64.tgz')
})

check('a release without a build for this platform is refused, not guessed', () => {
  assert.throws(
    () => pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-x64.tgz')], 'win32', 'x64'),
    /没有 win32-x64 的包，只有 linux-x64/,
  )
})

check('pre-0.32 plain tarballs are still accepted anywhere (old and -pspp- names)', () => {
  assert.equal(pickTarball([asset('dsh-analytics-0.31.0.tgz')], 'win32', 'x64').name, 'dsh-analytics-0.31.0.tgz')
  assert.equal(pickTarball([asset('dsh-analytics-pspp-0.31.0.tgz')], 'win32', 'x64').name, 'dsh-analytics-pspp-0.31.0.tgz')
  assert.equal(pickTarball([asset('dsh-analytics-0.33.1-linux-x64.tgz')], 'linux', 'x64').name, 'dsh-analytics-0.33.1-linux-x64.tgz')
})

check('an arm build does not pass for an x64 machine', () => {
  assert.throws(() => pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-arm64.tgz')], 'linux', 'x64'), /只有 linux-arm64/)
})

check('a portable tarball is never picked as a platform or legacy package', () => {
  assert.throws(() => pickTarball([asset('dsh-analytics-pspp-1.2.3-portable.tgz')], 'win32', 'x64'), /只有 portable/)
  assert.throws(() => pickTarball([asset('dsh-analytics-pspp-1.2.3-portable.tgz')], 'darwin', 'arm64'), /只有 portable/)
  assert.throws(
    () => pickTarball([asset('dsh-analytics-pspp-1.2.3-linux-x64.tgz'), asset('dsh-analytics-pspp-1.2.3-portable.tgz')], 'win32', 'x64'),
    /只有 linux-x64、portable/,
  )
})

check('engine-v releases are skipped when picking the latest plugin release', () => {
  const picked = pickPluginRelease([
    release('engine-v2', ['engine-linux-x64.tgz']),
    release('v1.2.3', ['dsh-analytics-pspp-1.2.3-linux-x64.tgz', 'SHA256SUMS']),
    release('v1.2.2', ['dsh-analytics-pspp-1.2.2-linux-x64.tgz']),
  ])
  assert.equal(picked.tag_name, 'v1.2.3')
})

check('plugin releases are chosen by semver, not list order', () => {
  const picked = pickPluginRelease([
    release('v0.9.0', ['dsh-analytics-pspp-0.9.0-linux-x64.tgz']),
    release('v0.56.0', ['dsh-analytics-pspp-0.56.0-linux-x64.tgz']),
  ])
  assert.equal(picked.tag_name, 'v0.56.0')
})

check('semver tags without an installable plugin tarball are not plugin releases', () => {
  assert.equal(pickPluginRelease([release('v9.9.9', ['engine-linux-x64.tgz'])]), null)
  assert.equal(pickPluginRelease([release('v9.9.9', ['dsh-analytics-9.9.9.tgz'])]).tag_name, 'v9.9.9')
  assert.equal(pickPluginRelease([release('v9.9.8', ['dsh-analytics-pspp-9.9.8.tgz'])]).tag_name, 'v9.9.8')
  assert.equal(pickPluginRelease([release('v9.9.9', ['dsh-analytics-pspp-9.9.9-portable.tgz'])]), null)
  assert.equal(pickPluginRelease([release('v9.9.9', ['dsh-analytics-pspp-9.9.9.tgz'], { draft: true })]), null)
  assert.equal(pickPluginRelease([release('v9.9.9', ['dsh-analytics-pspp-9.9.9.tgz'], { prerelease: true })]), null)
  assert.equal(pickPluginRelease([]), null)
})

check('a portable-only newer release does not hide the latest installable plugin release', () => {
  const picked = pickPluginRelease([
    release('engine-v2', ['engine-linux-x64.tgz']),
    release('v1.2.4', ['dsh-analytics-pspp-1.2.4-portable.tgz']),
    release('v1.2.3', ['dsh-analytics-pspp-1.2.3-linux-x64.tgz']),
  ])
  assert.equal(picked.tag_name, 'v1.2.3')
})

check('the install cache follows DSH_HOME, then ~/.dsh', () => {
  const custom = join(tmpdir(), 'custom-dsh-home')
  assert.equal(resolveDshHome({ DSH_HOME: ` ${custom} ` }, '/home/user'), custom)
  assert.equal(resolveDshHome({ DSH_HOME: '   ' }, '/home/user'), join('/home/user', '.dsh'))
  assert.equal(resolveDshHome({}, '/home/user'), join('/home/user', '.dsh'))
  assert.equal(installCacheDir(custom), join(custom, 'analytics', 'install-cache'))
})

check('non-Windows commands stay direct execFileSync calls', () => {
  const invocation = commandInvocation('npm', ['pack', '--pack-destination', '/tmp/a b'], 'linux', {})
  assert.equal(invocation.command, 'npm')
  assert.deepEqual(invocation.args, ['pack', '--pack-destination', '/tmp/a b'])
  assert.deepEqual(invocation.options, {})
})

check('Windows resolves npm/dsh to their .cmd shims even when extensionless shims coexist', () => {
  const env = { PATH: 'C:\\Windows;C:\\Program Files\\nodejs', PATHEXT: '.COM;.EXE;.CMD' }
  const exists = (candidate) => candidate === 'C:\\Program Files\\nodejs\\npm' || candidate === 'C:\\Program Files\\nodejs\\npm.CMD'
    || candidate === 'C:\\Tools\\bin\\dsh' || candidate === 'C:\\Tools\\bin\\dsh.CMD'
  assert.equal(resolveWindowsCommand('npm', env, exists), 'C:\\Program Files\\nodejs\\npm.CMD')
  assert.equal(resolveWindowsCommand('dsh', { PATH: 'C:\\Tools\\bin', PATHEXT: '.CMD' }, exists), 'C:\\Tools\\bin\\dsh.CMD')
  assert.equal(resolveWindowsCommand('C:\\Tools\\bin\\dsh.cmd', env, exists), 'C:\\Tools\\bin\\dsh.cmd')
})

check('Windows picks npm.CMD over an extensionless npm shim and uses batch quoting', () => {
  const env = { PATH: 'C:\\Program Files\\nodejs', PATHEXT: '.COM;.EXE;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const both = (candidate) => candidate === 'C:\\Program Files\\nodejs\\npm' || candidate === 'C:\\Program Files\\nodejs\\npm.CMD'
  const resolve = (name) => resolveWindowsCommand(name, env, both)
  assert.equal(resolve('npm'), 'C:\\Program Files\\nodejs\\npm.CMD')
  const invocation = commandInvocation('npm', ['pack', '--pack-destination', 'C:\\a b', 'say "hi"', '100%X%'], 'win32', env, resolve)
  const line = invocation.args[5]
  assert.ok(line.startsWith('""C:\\Program Files\\nodejs\\npm.CMD" "pack" '))
  assert.ok(line.includes('"say ""hi"""'))
  assert.ok(line.includes('"100%%cd:~,%X%%cd:~,%"'))
  assert.ok(!line.includes('^'))
})

check('Windows batch shims use cmd.exe /d /e:on /v:off /s /c with batch-safe quoting', () => {
  const env = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const resolveCmd = (name) => `C:\\Program Files\\nodejs\\${name}.CMD`
  const invocation = commandInvocation('dsh', ['plugin', '--profile', 'web', 'add', 'file:C:\\A B\\x & y.tgz', 'say "hi"', '100%PATH%'], 'win32', env, resolveCmd)
  assert.equal(invocation.command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(invocation.args.slice(0, 5), ['/d', '/e:on', '/v:off', '/s', '/c'])
  assert.deepEqual(invocation.options, { windowsVerbatimArguments: true })
  const line = invocation.args[5]
  assert.ok(line.startsWith('""C:\\Program Files\\nodejs\\dsh.CMD" "plugin" "--profile" "web" "add" '))
  assert.ok(line.includes('"file:C:\\A B\\x & y.tgz"'))
  assert.ok(line.includes('"say ""hi"""'))
  assert.ok(line.includes('"100%%cd:~,%PATH%%cd:~,%"'))
  assert.ok(!line.includes(' ^'))
  assert.throws(() => commandInvocation('dsh', ['web\ncalc.exe'], 'win32', env, resolveCmd), /line breaks/)
  assert.throws(() => commandInvocation('dsh', ['web\rcalc.exe'], 'win32', env, resolveCmd), /line breaks/)
})

check('Windows non-batch commands still escape metacharacters and %', () => {
  const env = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const invocation = commandInvocation('tool', ['a & b', '100%X%'], 'win32', env, () => 'C:\\Tools\\mytool')
  assert.equal(invocation.command, 'C:\\Windows\\System32\\cmd.exe')
  const line = invocation.args[5]
  assert.ok(line.includes('"C:\\Tools\\mytool"'))
  assert.ok(line.includes('^&'))
  assert.ok(line.includes('^ '))
  assert.ok(line.includes('100%%cd:~,%X%%cd:~,%'))
  assert.ok(line.includes('^"'))
})

check('Windows .exe commands bypass cmd.exe', () => {
  const invocation = commandInvocation('node', ['-e', '1'], 'win32', { ComSpec: 'cmd.exe' }, () => 'C:\\Program Files\\nodejs\\node.exe')
  assert.equal(invocation.command, 'C:\\Program Files\\nodejs\\node.exe')
  assert.deepEqual(invocation.args, ['-e', '1'])
  assert.deepEqual(invocation.options, {})
})

check('execCommandSync forwards windowsVerbatimArguments and caller options through execFileSync', () => {
  let seen = null
  const fakeExec = (command, args, options) => { seen = { command, args, options }; return 'ran' }
  const result = execCommandSync('dsh', ['plugin'], { cwd: '/tmp', encoding: 'utf8' }, {
    platform: 'win32',
    env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    resolve: () => 'C:\\Tools\\dsh.cmd',
    execFileSync: fakeExec,
  })
  assert.equal(result, 'ran')
  assert.equal(seen.command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(seen.args.slice(0, 5), ['/d', '/e:on', '/v:off', '/s', '/c'])
  assert.equal(seen.options.windowsVerbatimArguments, true)
  assert.equal(seen.options.cwd, '/tmp')
  assert.equal(seen.options.encoding, 'utf8')
})

check('execCommandSync resolves PATH and ComSpec from options.env when runtime.env is absent', () => {
  let seen = null
  const fakeExec = (command, args, options) => { seen = { command, args, options } }
  execCommandSync('dsh', ['plugin'], {
    env: { ComSpec: 'D:\\custom\\cmd.exe', PATH: 'C:\\Tools', PATHEXT: '.CMD' },
  }, {
    platform: 'win32',
    resolve: () => 'C:\\Tools\\dsh.CMD',
    execFileSync: fakeExec,
  })
  assert.equal(seen.command, 'D:\\custom\\cmd.exe')
  assert.equal(seen.options.windowsVerbatimArguments, true)
})

check('execCommandSync really runs execFileSync on this platform', () => {
  const output = execCommandSync(process.execPath, ['-e', 'process.stdout.write("real-exec")'], { encoding: 'utf8' })
  assert.equal(output, 'real-exec')
})

check('a failed cache write removes its partial file', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-cache-test-'))
  try {
    const home = join(base, 'dsh-home')
    const cache = installCacheDir(home)
    mkdirSync(cache, { recursive: true })
    const source = join(base, 'source.tgz')
    writeFileSync(source, 'bytes')
    mkdirSync(join(cache, 'blocked.tgz'))
    assert.throws(() => persistTarball(source, 'blocked.tgz', home))
    assert.deepEqual(readdirSync(cache).filter((name) => name.endsWith('.part')), [])
    const cached = persistTarball(source, 'ok.tgz', home)
    assert.equal(cached, join(cache, 'ok.tgz'))
    assert.equal(persistTarball(cached, 'ok.tgz', home), cached)
    assert.equal(readFileSync(cached, 'utf8'), 'bytes')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

const installScript = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url))

for (const args of [['--offline', '--apply'], ['--offline']]) {
  check(`--offline without a value is rejected: ${args.join(' ')}`, () => {
    const result = spawnSync(process.execPath, [installScript, ...args], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(`${result.stdout}${result.stderr}`, /--offline needs a value/)
  })
}

function writeFakeDsh(bin) {
  writeFileSync(join(bin, 'fake-dsh.cjs'), [
    "const fs = require('node:fs')",
    "const path = require('node:path')",
    'const args = process.argv.slice(2)',
    'const fileArg = args[args.length - 1]',
    "if (!fileArg || !fileArg.startsWith('file:')) { console.error('expected file: argument'); process.exit(6) }",
    "const tgzPath = fileArg.slice('file:'.length)",
    "if (!fs.existsSync(tgzPath)) { console.error('missing tarball: ' + tgzPath); process.exit(7) }",
    "const profileIndex = args.indexOf('--profile')",
    "const profile = profileIndex >= 0 ? args[profileIndex + 1] : 'web'",
    'const dshHome = process.env.FAKE_DSH_HOME',
    "const profileDir = path.join(dshHome, 'profiles', profile)",
    "const pkgPath = path.join(profileDir, 'package.json')",
    "const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))",
    "pkg.dependencies = { ...(pkg.dependencies || {}), 'dsh-analytics-pspp': 'file:' + tgzPath }",
    "fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\\n')",
    "const rel = path.relative(profileDir, tgzPath).split(path.sep).join('/')",
    "const lock = \"lockfileVersion: '9.0'\\nimporters:\\n  .:\\n    dependencies:\\n      dsh-analytics-pspp:\\n        specifier: file:\" + rel + \"\\n        version: file:\" + rel + \"\\npackages:\\n  dsh-analytics-pspp@file:\" + rel + \":\\n    resolution: {tarball: file:\" + rel + \"}\\n\"",
    "fs.writeFileSync(path.join(profileDir, 'pnpm-lock.yaml'), lock)",
    "fs.writeFileSync(process.env.FAKE_DSH_LOG, JSON.stringify(args))",
  ].join('\n'))
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'dsh.cmd'), '@echo off\r\nnode "%~dp0fake-dsh.cjs" %*\r\n')
    writeFileSync(join(bin, 'dsh'), '#!/bin/sh\necho extensionless shim must not be selected >&2\nexit 9\n')
  } else {
    writeFileSync(join(bin, 'dsh'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-dsh.cjs" "$@"\n', { mode: 0o755 })
  }
}

function createFixture() {
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-install-test-'))
  const dshHome = join(base, 'dsh-home')
  const profileDir = join(dshHome, 'profiles', 'web')
  const home = join(base, 'home')
  const temp = join(base, 'tmp')
  const bin = join(base, 'bin')
  const mockDir = join(base, 'mock')
  for (const dir of [profileDir, home, temp, bin, mockDir]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({ name: 'test-profile' }, null, 2)}\n`)
  const tarballBytes = Buffer.from('fake-plugin-tarball-bytes')
  const digest = createHash('sha256').update(tarballBytes).digest('hex')
  const tarballName = `dsh-analytics-pspp-1.2.3-${process.platform}-${process.arch}.tgz`
  const tarballPath = join(mockDir, tarballName)
  const sumsPath = join(mockDir, 'SHA256SUMS')
  writeFileSync(tarballPath, tarballBytes)
  writeFileSync(sumsPath, `${digest}  ${tarballName}\n`)
  const statePath = join(base, 'state.json')
  const state = { tarballId: 2, sumsId: 3, tarballPath, sumsPath, pages: [] }
  const setState = (patch = {}) => {
    Object.assign(state, patch)
    writeFileSync(statePath, JSON.stringify(state))
  }
  setState()
  const log = join(base, 'dsh-args.json')
  const preload = join(base, 'mock-fetch.mjs')
  writeFileSync(preload, [
    "import { readFileSync } from 'node:fs'",
    "const state = JSON.parse(readFileSync(process.env.MOCK_API_STATE, 'utf8'))",
    'if (state.timeoutMs) {',
    '  AbortSignal.timeout = () => {',
    '    const controller = new AbortController()',
    "    setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), state.timeoutMs)",
    '    return controller.signal',
    '  }',
    '}',
    'globalThis.fetch = async (url, options) => {',
    '  const text = String(url)',
    '  if (state.fail) {',
    "    return new Response(JSON.stringify({ message: state.fail.message ?? '' }), { status: state.fail.status, headers: state.fail.headers ?? {} })",
    '  }',
    '  if (state.stall) {',
    '    return new Promise((resolve, reject) => {',
    '      const signal = options?.signal',
    "      if (!signal) return reject(new Error('no abort signal'))",
    "      const fail = () => reject(signal.reason ?? new Error('aborted'))",
    '      if (signal.aborted) fail()',
    "      else signal.addEventListener('abort', fail, { once: true })",
    '    })',
    '  }',
    "  if (state.stallBody === 'json' && /\\/releases\\?per_page=100/.test(text)) {",
    '    return { ok: true, status: 200, headers: new Headers(), json: () => Promise.reject(new DOMException(\'timeout\', \'TimeoutError\')) }',
    '  }',
    "  if (state.stallBody === 'arrayBuffer' && /\\/releases\\/assets\\//.test(text)) {",
    '    return { ok: true, status: 200, headers: new Headers(), arrayBuffer: () => Promise.reject(new DOMException(\'timeout\', \'TimeoutError\')) }',
    '  }',
    '  const pageMatch = /\\/releases\\?per_page=100(?:&page=(\\d+))?$/.exec(text)',
    '  if (pageMatch) {',
    '    const pageIndex = pageMatch[1] ? Number(pageMatch[1]) - 1 : 0',
    '    const page = state.pages[pageIndex]',
    "    if (!page) return new Response('not found', { status: 404 })",
    '    const headers = page.next ? { link: `<${page.next}>; rel="next"` } : {}',
    '    return new Response(JSON.stringify(page.releases), { status: 200, headers })',
    '  }',
    '  if (text.endsWith(`/releases/assets/${state.tarballId}`)) return new Response(readFileSync(state.tarballPath), { status: 200 })',
    '  if (text.endsWith(`/releases/assets/${state.sumsId}`)) return new Response(readFileSync(state.sumsPath), { status: 200 })',
    "  return new Response('not found', { status: 404 })",
    '}',
  ].join('\n'))
  writeFakeDsh(bin)
  return { base, dshHome, profileDir, home, temp, bin, mockDir, tarballBytes, digest, tarballName, tarballPath, sumsPath, statePath, log, preload, setState }
}

function installEnv(fixture) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase()
    if (lower === 'path' || lower === 'github_token' || lower === 'gh_token') delete env[key]
  }
  env.PATH = `${fixture.bin}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}`
  env.DSH_HOME = fixture.dshHome
  env.HOME = fixture.home
  env.USERPROFILE = fixture.home
  env.TMPDIR = fixture.temp
  env.TEMP = fixture.temp
  env.TMP = fixture.temp
  env.FAKE_DSH_LOG = fixture.log
  env.FAKE_DSH_HOME = fixture.dshHome
  env.MOCK_API_STATE = fixture.statePath
  return env
}

function runInstall(fixture, args) {
  return spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, installScript, ...args], {
    encoding: 'utf8',
    env: installEnv(fixture),
  })
}

function setupOnlineReleases(fixture) {
  const page2 = 'https://api.github.com/repos/qzhengpyuan/dsh-analytics/releases?per_page=100&page=2'
  fixture.setState({
    pages: [
      {
        releases: [{ tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz', id: 1 }] }],
        next: page2,
      },
      {
        releases: [
          {
            tag_name: 'v1.2.3',
            assets: [
              { name: fixture.tarballName, id: 2 },
              { name: 'SHA256SUMS', id: 3 },
            ],
          },
        ],
        next: null,
      },
    ],
  })
}

function assertProfileReferencesResolve(fixture, expectedPath) {
  assert.ok(existsSync(expectedPath), 'the cached tarball is still present after the script exits')
  const manifest = JSON.parse(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8'))
  assert.equal(manifest.dependencies?.['dsh-analytics-pspp'], `file:${expectedPath}`)
  assert.ok(manifest.dsh?.profile?.bundles?.includes('dsh-analytics-pspp'))
  const lock = readFileSync(join(fixture.profileDir, 'pnpm-lock.yaml'), 'utf8')
  const refs = [...lock.matchAll(/file:([^'"\s]+)/g)].map((match) => match[1].replace(/[:},]+$/, ''))
  assert.ok(refs.length > 0, 'the lockfile carries file: references')
  for (const ref of refs) {
    const absolute = /^[A-Za-z]:[\\/]/.test(ref) || ref.startsWith('/') ? ref : resolve(fixture.profileDir, ref)
    assert.ok(existsSync(absolute), `lockfile reference still resolves after the script exits: ${ref}`)
  }
}

check('online dry run follows release pagination and keeps the verified tarball cached', () => {
  const fixture = createFixture()
  try {
    setupOnlineReleases(fixture)
    const result = runInstall(fixture, ['web'])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /最新插件发布：v1\.2\.3/)
    assert.match(result.stdout, /干跑/)
    const cached = join(installCacheDir(fixture.dshHome), fixture.tarballName)
    assert.ok(existsSync(cached), 'dry run leaves the cached tarball behind')
    assert.deepEqual(readFileSync(cached), fixture.tarballBytes)
    assert.ok(result.stdout.includes(`file:${cached}`), 'the printed command points at the persistent cache')
    const manifest = JSON.parse(readFileSync(join(fixture.profileDir, 'package.json'), 'utf8'))
    assert.equal(manifest.dependencies, undefined)
    assert.ok(!existsSync(fixture.log), 'dry run does not invoke dsh')
    assert.deepEqual(readdirSync(fixture.temp), [], 'the temporary download directory is cleaned up')
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('online install caches the tarball and profile manifest/lock references resolve after exit', () => {
  const fixture = createFixture()
  try {
    setupOnlineReleases(fixture)
    const result = runInstall(fixture, ['web', '--apply'])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    const cached = join(installCacheDir(fixture.dshHome), fixture.tarballName)
    assert.deepEqual(JSON.parse(readFileSync(fixture.log, 'utf8')), ['plugin', '--profile', 'web', 'add', `file:${cached}`])
    assertProfileReferencesResolve(fixture, cached)
    assert.deepEqual(readdirSync(fixture.temp), [], 'the temporary download directory is cleaned up')
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('offline install copies the given tarball into the cache before profile references it', () => {
  const fixture = createFixture()
  try {
    const cached = join(installCacheDir(fixture.dshHome), fixture.tarballName)
    const result = runInstall(fixture, ['web', '--offline', fixture.tarballPath, '--apply'])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.deepEqual(JSON.parse(readFileSync(fixture.log, 'utf8')), ['plugin', '--profile', 'web', 'add', `file:${cached}`])
    rmSync(fixture.tarballPath, { force: true })
    assert.deepEqual(readFileSync(cached), fixture.tarballBytes)
    assertProfileReferencesResolve(fixture, cached)
    assert.deepEqual(readdirSync(fixture.temp), [], 'the temporary download directory is cleaned up')
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('GitHub 403 rate-limit errors explain the limit and suggest a token', () => {
  const fixture = createFixture()
  try {
    fixture.setState({
      fail: {
        status: 403,
        message: 'API rate limit exceeded',
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' },
      },
    })
    const result = runInstall(fixture, ['web'])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /403/)
    assert.match(result.stderr, /限流/)
    assert.match(result.stderr, /GITHUB_TOKEN/)
    assert.ok(result.stderr.includes(join(fixture.dshHome, '.credentials.yaml')), 'the hint names the real credentials path')
    assert.ok(!existsSync(fixture.log))
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('GitHub requests abort on a timeout', () => {
  const fixture = createFixture()
  try {
    fixture.setState({ stall: true, timeoutMs: 30 })
    const result = runInstall(fixture, ['web'])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /超时/)
    assert.ok(!existsSync(fixture.log))
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('body-read timeouts on API JSON and asset downloads are wrapped too', () => {
  for (const mode of ['json', 'arrayBuffer']) {
    const fixture = createFixture()
    try {
      setupOnlineReleases(fixture)
      fixture.setState({ stallBody: mode })
      const result = runInstall(fixture, ['web'])
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /GitHub 请求超时/, mode)
      assert.ok(!result.stderr.includes('TimeoutError'), mode)
      assert.ok(!existsSync(fixture.log), mode)
    } finally {
      rmSync(fixture.base, { recursive: true, force: true })
    }
  }
})

check('engine staging copies only this platform engine, never README or other platforms', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-engine-test-'))
  try {
    const engineRoot = join(base, 'engine')
    const stagingRoot = join(base, 'staging')
    mkdirSync(join(engineRoot, 'linux-x64', 'bin'), { recursive: true })
    mkdirSync(join(engineRoot, 'win32-x64'), { recursive: true })
    writeFileSync(join(engineRoot, 'linux-x64', 'bin', 'pspp'), 'linux-binary')
    writeFileSync(join(engineRoot, 'win32-x64', 'pspp.exe'), 'windows-binary')
    writeFileSync(join(engineRoot, 'README.md'), '# engines')

    assert.deepEqual(engineStagingEntries(engineRoot, 'linux-x64'), ['linux-x64'])
    mkdirSync(stagingRoot, { recursive: true })
    stageEngine(engineRoot, stagingRoot, 'linux-x64')

    assert.deepEqual(readdirSync(join(stagingRoot, 'engine')), ['linux-x64'])
    assert.ok(existsSync(join(stagingRoot, 'engine', 'linux-x64', 'bin', 'pspp')))
    assert.ok(!existsSync(join(stagingRoot, 'engine', 'README.md')))
    assert.ok(!existsSync(join(stagingRoot, 'engine', 'win32-x64')))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

console.log(`${passed} passed, ${failed} failed`)
