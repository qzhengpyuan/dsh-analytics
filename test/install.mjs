import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pickTarball } from '../scripts/install.mjs'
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

const asset = (name) => ({ name })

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

check('pre-0.32 plain tarballs are still accepted anywhere', () => {
  assert.equal(pickTarball([asset('dsh-analytics-pspp-0.31.0.tgz')], 'win32', 'x64').name, 'dsh-analytics-pspp-0.31.0.tgz')
})

check('an arm build does not pass for an x64 machine', () => {
  assert.throws(() => pickTarball([asset('dsh-analytics-pspp-0.33.1-linux-arm64.tgz')], 'linux', 'x64'), /只有 linux-arm64/)
})

const installScript = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url))

for (const args of [['--offline', '--apply'], ['--offline']]) {
  check(`--offline without a value is rejected: ${args.join(' ')}`, () => {
    const result = spawnSync(process.execPath, [installScript, ...args], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(`${result.stdout}${result.stderr}`, /--offline needs a value/)
  })
}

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
