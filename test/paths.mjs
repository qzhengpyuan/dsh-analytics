#!/usr/bin/env node
/**
 * The path whitelist.
 *
 * These are the cases that decide whether a mistyped path — or a same-origin
 * page that can sign its own cookie — can read `~/.dsh/.credentials.yaml` or
 * write somewhere the user never named. Nothing here needs the engine, so a
 * failure points straight at lib/paths.js.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  HARD_DENY_HOME,
  checkPath,
  defaultRoots,
  expandHome,
  normalizeAllowedDirs,
  rootsFrom,
} from '../lib/paths.js'

let checks = 0
let failed = 0
async function check(name, fn) {
  checks += 1
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}\n     ${error.message}`)
  }
}

async function main() {
  const home = homedir()
  const cwd = mkdtempSync(join(tmpdir(), 'aps-paths-'))

  await check('~ expands to the home directory', () => {
    assert.equal(expandHome('~'), home)
    assert.equal(expandHome('~/数据'), join(home, '数据'))
    assert.equal(expandHome('~x'), '~x', 'only a bare ~ or a ~/ prefix is a home reference')
  })

  await check('the defaults cover home, the session directory and the temp directory', () => {
    const roots = defaultRoots({ home, cwd })
    assert.ok(roots.includes(home))
    assert.ok(roots.includes(cwd))
    assert.ok(roots.includes(tmpdir()))
  })

  await check('data under the allowed roots passes and comes back absolute', () => {
    const inside = join(cwd, 'a.csv')
    assert.equal(checkPath(inside, { home, cwd }), inside)
    assert.equal(checkPath('a.csv', { home, cwd }), inside, 'a relative path resolves against the session directory')
    assert.equal(checkPath(join(home, 'data', 'b.sav'), { home, cwd }), join(home, 'data', 'b.sav'))
  })

  await check('a path outside every root is refused with the folder to whitelist', () => {
    assert.throws(() => checkPath('/etc/passwd', { home, cwd }), (error) => {
      assert.match(error.message, /不在允许的目录里/)
      // Windows resolves a leading slash onto the current drive, so compare against
      // the resolved path instead of a POSIX literal.
      assert.ok(error.message.includes(resolve('/etc/passwd')), `the message names the path (${error.message})`)
      assert.match(error.message, /设置 → 选项… → 允许的目录/, 'the message names the menu item that exists')
      assert.doesNotMatch(error.message, /统计分析/, 'the removed settings page is not where the fix is')
      return true
    })
  })

  await check('the credential directories are refused even though home is allowed', () => {
    for (const name of HARD_DENY_HOME) {
      assert.throws(() => checkPath(join(home, name, 'secret'), { home, cwd }), /不读写这个目录/, `${name} must be refused`)
    }
    assert.throws(() => checkPath(join(home, '.dsh', '.credentials.yaml'), { home, cwd }), /不读写这个目录/)
  })

  await check('a symlink into a credential directory is caught', () => {
    // A throwaway home with a real .ssh: linking into the machine's own ~/.ssh
    // made this fail on hosts that have no such directory (and would have been a
    // side effect on any host at all).
    const fakeHome = mkdtempSync(join(tmpdir(), 'aps-home-'))
    const link = join(cwd, 'innocent')
    try {
      mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
      try {
        symlinkSync(join(fakeHome, '.ssh'), link)
      } catch {
        return // no symlink permission on this platform: nothing to prove
      }
      assert.throws(() => checkPath(join(link, 'id_rsa'), { home: fakeHome, cwd }), /不读写这个目录/)
    } finally {
      rmSync(link, { force: true })
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  await check('a ~-style path in allowedDirs is expanded and accepted', () => {
    const extra = join(cwd, 'shared')
    mkdirSync(extra, { recursive: true })
    const roots = rootsFrom(['~/shared-not-here', extra], { home, cwd })
    assert.ok(roots.includes(extra))
    assert.equal(checkPath(join(extra, 'a.csv'), { home, cwd, allowedDirs: [extra] }), join(extra, 'a.csv'))
  })

  await check('allowedDirs cannot buy access to a credential directory', () => {
    assert.throws(() => normalizeAllowedDirs([join(home, '.ssh')], home), /不能把/)
    assert.throws(() => normalizeAllowedDirs([join(home, '.dsh', 'analytics')], home), /不能把/)
  })

  await check('the plugin data root is exempt for internal callers without widening settings', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'aps-exempt-'))
    try {
      const analytics = join(fakeHome, '.dsh', 'analytics')
      const uploads = join(analytics, 'session-1', 'uploads')
      mkdirSync(uploads, { recursive: true })
      const uploaded = join(uploads, '1-a.sav')
      writeFileSync(uploaded, 'x')
      assert.equal(checkPath(uploaded, { home: fakeHome, cwd, exemptRoots: [analytics] }), uploaded)
      assert.throws(() => checkPath(join(fakeHome, '.dsh', '.credentials.yaml'), { home: fakeHome, cwd, exemptRoots: [analytics] }), /不读写这个目录/)
      assert.throws(() => checkPath(join(fakeHome, '.dsh', 'other', 'x'), { home: fakeHome, cwd, exemptRoots: [analytics] }), /不读写这个目录/)
      const credentials = join(fakeHome, '.dsh', '.credentials.yaml')
      writeFileSync(credentials, 'secret')
      const leak = join(uploads, 'leak.sav')
      symlinkSync(credentials, leak)
      assert.throws(() => checkPath(leak, { home: fakeHome, cwd, exemptRoots: [analytics] }), /不读写这个目录/, 'a symlink from the data root into credentials is still refused')
      const allowedFile = join(fakeHome, 'data.csv')
      writeFileSync(allowedFile, 'a')
      const goodLink = join(uploads, 'good.sav')
      symlinkSync(allowedFile, goodLink)
      assert.equal(checkPath(goodLink, { home: fakeHome, cwd, exemptRoots: [analytics] }), goodLink)
      assert.throws(() => normalizeAllowedDirs([analytics], fakeHome), /不能把/, 'settings still cannot whitelist the data root')
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  await check('allowedDirs accepts lines or an array, and rejects relative entries', () => {
    assert.deepEqual(normalizeAllowedDirs('', home), [])
    // Windows maps a leading slash onto the current drive, so the expectation has to
  // be built instead of written out.
  const POSIX_A = resolve('/data/a')
  const POSIX_B = resolve('/data/b')
  assert.deepEqual(normalizeAllowedDirs('/data/a\n/data/b', home), [POSIX_A, POSIX_B])
    assert.deepEqual(normalizeAllowedDirs(['/data/a', '', ' ', '/data/a'], home), [POSIX_A], 'duplicates collapse')
    assert.throws(() => normalizeAllowedDirs(['relative/dir'], home), /绝对路径/)
    assert.throws(() => normalizeAllowedDirs(42, home), /字符串数组/)
  })

  await check('an empty path is refused rather than treated as the session directory', () => {
    assert.throws(() => checkPath('', { home, cwd }), /不能为空/)
    assert.throws(() => checkPath('   ', { home, cwd }), /不能为空/)
  })

  await check('a symlink that leaves the allowed roots is refused', () => {
    const outside = process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'win.ini')
      : '/etc/hosts'
    const link = join(cwd, 'escape.csv')
    try {
      symlinkSync(outside, link, 'file')
    } catch {
      return
    }
    try {
      assert.throws(() => checkPath(link, { home, cwd }), /允许的目录/)
    } finally {
      rmSync(link, { force: true })
    }
  })

  await check('credential directories stay refused when home is a symlink', () => {
    const base = mkdtempSync(join(tmpdir(), 'aps-home-link-'))
    const realHome = join(base, 'real-home')
    const linkHome = join(base, 'link-home')
    mkdirSync(join(realHome, '.ssh'), { recursive: true })
    try {
      symlinkSync(realHome, linkHome, 'dir')
    } catch {
      rmSync(base, { recursive: true, force: true })
      return
    }
    try {
      assert.throws(() => checkPath(join(realHome, '.ssh', 'id_rsa'), { home: linkHome, cwd }), /不读写这个目录/)
      assert.throws(() => normalizeAllowedDirs([join(realHome, '.ssh')], linkHome), /不能把/)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  rmSync(cwd, { recursive: true, force: true })
  console.log(`\n${checks - failed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

main()
