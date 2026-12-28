import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

check('the tarball for this platform wins', () => {
  const picked = pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-x64.tgz'), asset('dsh-analytics-pspp-0.33.1-win32-x64.tgz')], 'win32', 'x64')
  assert.equal(picked.name, 'dsh-analytics-pspp-0.33.1-win32-x64.tgz')
})

check('a release without a build for this platform is refused, not guessed', () => {
  assert.throws(
    () => pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-x64.tgz')], 'win32', 'x64'),
    /没有 win32-x64 的包，只有 linux-x64。.*可以装 npm 包 dsh-analytics-pspp（含 linux-x64 与 win32-x64 两套引擎）/,
  )
  assert.throws(
    () => pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-x64.tgz')], 'darwin', 'arm64'),
    /没有 darwin-arm64 的包，只有 linux-x64。.*portable 包后运行 npm run engine:fetch.*npm 包 dsh-analytics-pspp 只含 linux-x64 与 win32-x64 引擎/,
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
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-cmd-test-'))
  const previous = process.cwd()
  try {
    writeFileSync(join(base, 'dsh.CMD'), '@echo off\r\n')
    let seen = null
    const fakeExec = (command, args, options) => { seen = { command, args, options } }
    process.chdir(base)
    execCommandSync('dsh', ['plugin'], {
      env: { ComSpec: 'D:\\custom\\cmd.exe', PATH: '.', PATHEXT: '.CMD' },
    }, {
      platform: 'win32',
      execFileSync: fakeExec,
    })
    assert.equal(seen.command, 'D:\\custom\\cmd.exe')
    assert.ok(seen.args[5].startsWith('""dsh.CMD" "plugin"'), seen.args[5])
    assert.equal(seen.options.windowsVerbatimArguments, true)
  } finally {
    process.chdir(previous)
    rmSync(base, { recursive: true, force: true })
  }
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
    "const { execFileSync } = require('node:child_process')",
    'const args = process.argv.slice(2)',
    'const fileArg = args[args.length - 1]',
    "if (!fileArg || !fileArg.startsWith('file:')) { console.error('expected file: argument'); process.exit(6) }",
    "const tgzPath = fileArg.slice('file:'.length)",
    "if (!fs.existsSync(tgzPath)) { console.error('missing tarball: ' + tgzPath); process.exit(7) }",
    "const profileIndex = args.indexOf('--profile')",
    "const profile = profileIndex >= 0 ? args[profileIndex + 1] : 'web'",
    'const dshHome = process.env.FAKE_DSH_HOME',
    "const profileDir = path.join(dshHome, 'profiles', profile)",
    "if (process.env.FAKE_DSH_REAL_PNPM === '1') {",
    "  execFileSync('pnpm', ['add', 'file:' + tgzPath, '--offline', '--ignore-scripts'], { cwd: profileDir, stdio: 'inherit' })",
    '  fs.writeFileSync(process.env.FAKE_DSH_LOG, JSON.stringify(args))',
    '  process.exit(0)',
    '}',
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

const buildScript = fileURLToPath(new URL('../scripts/build-pspp-inner.sh', import.meta.url))
const fetchScript = fileURLToPath(new URL('../scripts/fetch-engine.mjs', import.meta.url))
const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`

check('build-pspp-inner.sh enables errexit and captures the exit code of every build step', () => {
  const script = readFileSync(buildScript, 'utf8')
  assert.match(script, /^set -euo pipefail$/m)
  assert.equal((script.match(/\|\| rc=\$\?/g) ?? []).length, 6, 'exactly six build steps must capture their exit code')
  for (const [name, needle] of [
    ['dnf', '> /tmp/dnf.log 2>&1 || rc=$?'],
    ['download', 'pspp-2.1.3.tar.gz || rc=$?'],
    ['configure', '> /tmp/configure.log 2>&1 || rc=$?'],
    ['make', '> /tmp/make.log 2>&1 || rc=$?'],
    ['make install', '> /tmp/install.log 2>&1 || rc=$?'],
    ['cp COPYING', 'COPYING || rc=$?'],
  ]) {
    assert.ok(script.includes(needle), `${name} no longer captures its exit code (${needle})`)
  }
  for (const name of ['dnf', 'download', 'configure', 'make', 'install', 'copy COPYING']) {
    assert.ok(script.includes(`echo "${name} rc=$rc"`), `${name} must print its rc`)
  }
  assert.ok((script.match(/exit "\$rc"/g) ?? []).length >= 5, 'failed steps must exit with their rc')
})

const bashProbe = process.platform === 'win32' ? null : spawnSync('bash', ['--version'], { encoding: 'utf8' })
if (process.platform === 'win32') {
  console.log('skip build-pspp-inner.sh stub execution on win32 (the script runs inside an AlmaLinux container)')
} else if (bashProbe.status !== 0) {
  console.log('skip build-pspp-inner.sh stub execution (bash is not available)')
} else {
  check('build-pspp-inner.sh stub runs fail on dnf, download, configure, make, make install and cp', () => {
    const script = readFileSync(buildScript, 'utf8')
    const lines = script.split('\n')
    const slice = (startText, endText, endIncludes = false) => {
      const from = lines.findIndex((line) => line.trim() === startText)
      const to = lines.findIndex((line, index) => index > from && (endIncludes ? line.includes(endText) : line.trim() === endText))
      assert.ok(from >= 0 && to > from, `missing section: ${startText} .. ${endText}`)
      return lines.slice(from, to).join('\n')
    }
    const syntax = spawnSync('bash', ['-n', buildScript], { encoding: 'utf8' })
    assert.equal(syntax.status, 0, syntax.stderr)
    const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-build-test-'))
    try {
      const stubBin = join(base, 'bin')
      const out = join(base, 'out')
      mkdirSync(stubBin, { recursive: true })
      mkdirSync(out, { recursive: true })
      const env = { ...process.env, PATH: `${stubBin}${delimiter}${process.env.PATH ?? ''}` }
      const stub = (name, body) => writeFileSync(join(stubBin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      const run = (block) => spawnSync('bash', ['-c', block], { encoding: 'utf8', env, cwd: base })
      const prelude = 'set -euo pipefail\n'
      stub('nproc', 'echo 1')

      stub('dnf', 'echo "simulated dnf failure" >&2\nexit 3')
      const dnf = run(`${prelude}${slice('echo "== deps =="', 'echo "== source =="').replaceAll('/tmp/dnf.log', shQuote(join(base, 'dnf.log')))}`)
      assert.equal(dnf.status, 3, `${dnf.stdout}\n${dnf.stderr}`)
      assert.match(dnf.stdout, /dnf rc=3/)
      assert.match(`${dnf.stdout}${dnf.stderr}`, /simulated dnf failure/)

      stub('curl', 'echo "simulated curl failure" >&2\nexit 5')
      const download = run(`${prelude}${slice('echo "== source =="', 'echo "== configure =="').replace('cd /tmp', `cd ${shQuote(base)}`)}`)
      assert.equal(download.status, 5, `${download.stdout}\n${download.stderr}`)
      assert.match(download.stdout, /download rc=5/)

      writeFileSync(join(base, 'configure'), '#!/bin/sh\necho "simulated configure failure" >&2\nexit 4\n', { mode: 0o755 })
      const configure = run(`${prelude}${slice('echo "== configure =="', 'echo "== make =="').replaceAll('/tmp/configure.log', shQuote(join(base, 'configure.log')))}`)
      assert.equal(configure.status, 4, `${configure.stdout}\n${configure.stderr}`)
      assert.match(configure.stdout, /configure rc=4/)
      assert.match(`${configure.stdout}${configure.stderr}`, /simulated configure failure/)

      stub('make', 'echo "simulated make failure" >&2\nexit 6')
      const make = run(`${prelude}${slice('echo "== make =="', 'echo "== install =="').replaceAll('/tmp/make.log', shQuote(join(base, 'make.log')))}`)
      assert.equal(make.status, 6, `${make.stdout}\n${make.stderr}`)
      assert.match(make.stdout, /make rc=6/)
      assert.match(`${make.stdout}${make.stderr}`, /simulated make failure/)

      stub('make', 'echo "simulated make install failure" >&2\nexit 7')
      const installBlock = `${prelude}${slice('echo "== install =="', '# libtool installs', true).replaceAll('/work/out', shQuote(out)).replaceAll('/tmp/install.log', shQuote(join(base, 'install.log')))}`
      const failedInstall = run(installBlock)
      assert.equal(failedInstall.status, 7, `${failedInstall.stdout}\n${failedInstall.stderr}`)
      assert.match(failedInstall.stdout, /install rc=7/)
      assert.match(`${failedInstall.stdout}${failedInstall.stderr}`, /simulated make install failure/)

      stub('make', 'exit 0')
      const failedCopy = run(installBlock)
      assert.notEqual(failedCopy.status, 0, 'a missing COPYING must fail the install step')
      assert.match(failedCopy.stdout, /copy COPYING rc=1/)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
}

check('offline dry run caches the tarball and keeps the printed file: path alive', () => {
  const fixture = createFixture()
  try {
    const result = runInstall(fixture, ['web', '--offline', fixture.tarballPath])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /干跑/)
    const cached = join(installCacheDir(fixture.dshHome), fixture.tarballName)
    assert.ok(existsSync(cached), 'offline dry run leaves the cached tarball behind')
    assert.ok(result.stdout.includes(`file:${cached}`), 'the printed command points at the persistent cache')
    assert.ok(!existsSync(fixture.log), 'dry run does not invoke dsh')
    assert.deepEqual(readdirSync(fixture.temp), [], 'the temporary download directory is cleaned up')
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('offline logs report the version of legacy-named tarballs instead of unknown', () => {
  const fixture = createFixture()
  try {
    const legacyPath = join(fixture.mockDir, 'dsh-analytics-0.31.0.tgz')
    writeFileSync(legacyPath, fixture.tarballBytes)
    const result = runInstall(fixture, ['web', '--offline', legacyPath])
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /版本 0\.31\.0/)
    assert.doesNotMatch(result.stdout, /版本 unknown/)
    const cached = join(installCacheDir(fixture.dshHome), 'dsh-analytics-0.31.0.tgz')
    assert.ok(existsSync(cached))
    assert.ok(result.stdout.includes(`file:${cached}`))
  } finally {
    rmSync(fixture.base, { recursive: true, force: true })
  }
})

check('fetch-engine reads its GitHub token from $DSH_HOME/.credentials.yaml', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-fetch-test-'))
  try {
    const dshHome = join(base, 'dsh-home')
    const home = join(base, 'home')
    mkdirSync(dshHome, { recursive: true })
    mkdirSync(home, { recursive: true })
    writeFileSync(join(dshHome, '.credentials.yaml'), 'refs:\n  GITHUB_TOKEN: token-from-dsh-home\n')
    const preload = join(base, 'mock-fetch.mjs')
    writeFileSync(preload, [
      'globalThis.fetch = async (url, options) => {',
      '  process.stdout.write(`FETCH ${JSON.stringify({ url: String(url), auth: options?.headers?.Authorization ?? null })}\n`)',
      "  return new Response(JSON.stringify({ message: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })",
      '}',
    ].join('\n'))
    const env = { ...process.env, DSH_HOME: dshHome, HOME: home, USERPROFILE: home }
    delete env.GITHUB_TOKEN
    delete env.GH_TOKEN
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(preload).href, fetchScript,
      '--platform', 'linux-x64', '--tag', 'engine-v1', '--repo', 'owner/repo', '--out', join(base, 'engine'),
    ], { encoding: 'utf8', env })
    assert.notEqual(result.status, 0, 'a missing release must fail')
    const fetchLine = result.stdout.split('\n').find((line) => line.startsWith('FETCH '))
    assert.ok(fetchLine, `${result.stdout}\n${result.stderr}`)
    const seen = JSON.parse(fetchLine.slice('FETCH '.length))
    assert.equal(seen.auth, 'Bearer token-from-dsh-home')
    assert.match(seen.url, /releases\/tags\/engine-v1/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

check('pack.mjs CLI emits a portable tarball and a current-platform engine tarball', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-analytics-pack-test-'))
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    for (const entry of pkg.files) {
      if (entry === 'engine') continue
      cpSync(join(repoRoot, entry), join(base, entry), { recursive: true })
    }
    cpSync(join(repoRoot, 'package.json'), join(base, 'package.json'))
    const platformDir = `${process.platform}-${process.arch}`
    const otherPlatform = platformDir === 'linux-x64' ? 'win32-x64' : 'linux-x64'
    mkdirSync(join(base, 'engine', platformDir, 'bin'), { recursive: true })
    writeFileSync(join(base, 'engine', platformDir, 'bin', process.platform === 'win32' ? 'pspp.cmd' : 'pspp'), 'fake-engine')
    mkdirSync(join(base, 'engine', otherPlatform, 'bin'), { recursive: true })
    writeFileSync(join(base, 'engine', otherPlatform, 'bin', 'pspp'), 'other-engine')

    const portable = spawnSync(process.execPath, ['scripts/pack.mjs'], { cwd: base, encoding: 'utf8' })
    assert.equal(portable.status, 0, `${portable.stdout}\n${portable.stderr}`)
    const portableTgz = join(base, `dsh-analytics-pspp-${pkg.version}-portable.tgz`)
    assert.ok(existsSync(portableTgz), 'portable tarball exists at the documented name')
    const portableList = spawnSync('tar', ['-tzf', portableTgz], { encoding: 'utf8' })
    assert.equal(portableList.status, 0, portableList.stderr)
    assert.ok(portableList.stdout.includes('package/cordis.patch.yml'))
    assert.ok(!portableList.stdout.split('\n').some((entry) => entry.startsWith('package/engine/')))
    assert.ok(!portableList.stdout.includes('SHA256SUMS'))

    const withEngine = spawnSync(process.execPath, ['scripts/pack.mjs', '--with-engine'], { cwd: base, encoding: 'utf8' })
    assert.equal(withEngine.status, 0, `${withEngine.stdout}\n${withEngine.stderr}`)
    const platformTgz = join(base, `dsh-analytics-pspp-${pkg.version}-${platformDir}.tgz`)
    assert.ok(existsSync(platformTgz), 'platform tarball exists at the documented name')
    const platformList = spawnSync('tar', ['-tzf', platformTgz], { encoding: 'utf8' })
    assert.equal(platformList.status, 0, platformList.stderr)
    assert.ok(platformList.stdout.includes(`package/engine/${platformDir}/`))
    assert.ok(!platformList.stdout.includes(`package/engine/${otherPlatform}/`))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

if (process.platform === 'win32') {
  console.log('skip real pnpm re-resolution on win32 (fake dsh runs pnpm via execFileSync, which cannot execute pnpm.cmd; covered by the ubuntu unit job)')
} else if (spawnSync('pnpm', ['--version'], { encoding: 'utf8' }).status !== 0) {
  console.log('skip real pnpm re-resolution (pnpm not on PATH; the CI unit job installs pnpm@12.11.2)')
} else {
  check('real pnpm add records the cached tarball and re-resolves it offline after the script exits', () => {
    const fixture = createFixture()
    try {
      const packageDir = join(fixture.mockDir, 'package-src', 'package')
      mkdirSync(packageDir, { recursive: true })
      writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify({ name: 'dsh-analytics-pspp', version: '1.2.3' }, null, 2)}\n`)
      const tar = spawnSync('tar', ['-czf', fixture.tarballPath, '-C', join(packageDir, '..'), 'package'], { encoding: 'utf8' })
      assert.equal(tar.status, 0, tar.stderr)
      const digest = createHash('sha256').update(readFileSync(fixture.tarballPath)).digest('hex')
      writeFileSync(fixture.sumsPath, `${digest}  ${fixture.tarballName}\n`)
      setupOnlineReleases(fixture)
      const env = { ...installEnv(fixture), FAKE_DSH_REAL_PNPM: '1' }
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, installScript, 'web', '--apply'], { encoding: 'utf8', env })
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
      const cached = join(installCacheDir(fixture.dshHome), fixture.tarballName)
      assertProfileReferencesResolve(fixture, cached)
      const lock = readFileSync(join(fixture.profileDir, 'pnpm-lock.yaml'), 'utf8')
      assert.match(lock, /tarball: file:/)
      assert.ok(lock.includes(cached.split('/').pop()), 'the lockfile points at the cached file name')
      const reinstall = spawnSync('pnpm', ['install', '--offline', '--frozen-lockfile', '--ignore-scripts', '--dir', fixture.profileDir], { encoding: 'utf8', env })
      assert.equal(reinstall.status, 0, `${reinstall.stdout}\n${reinstall.stderr}`)
    } finally {
      rmSync(fixture.base, { recursive: true, force: true })
    }
  })
}

console.log(`${passed} passed, ${failed} failed`)
