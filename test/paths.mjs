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
  assertSyntaxPaths,
  checkPath,
  defaultRoots,
  expandHome,
  normalizeAllowedDirs,
  realPathOf,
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
      symlinkSync(join(fakeHome, '.ssh'), link)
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
      assert.throws(() => checkPath(join(realHome, '.ssh', 'id_rsa'), { home: linkHome, cwd }), /不读写这个目录/)
      assert.throws(() => normalizeAllowedDirs([join(realHome, '.ssh')], linkHome), /不能把/)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  await check('a dangling symlink resolves to its target before the whitelist is checked', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'aps-dangling-'))
    const links = []
    try {
      mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
      mkdirSync(join(fakeHome, '.dsh'), { recursive: true })
      const cases = [
        { name: 'ssh.csv', target: join(fakeHome, '.ssh', 'authorized_keys') },
        { name: 'dsh.csv', target: join(fakeHome, '.dsh', 'new-file') },
        { name: 'outside.csv', target: process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'aps-missing-s3.txt') : '/etc/aps-missing-s3.txt' },
      ]
      for (const item of cases) {
        const link = join(cwd, item.name)
        let symlinkError = null
        try {
          symlinkSync(item.target, link, 'file')
        } catch (error) {
          symlinkError = error
        }
        links.push(link)
        assert.equal(symlinkError, null, `cannot create a symlink to verify dangling resolution: ${symlinkError?.message}`)
        assert.equal(realPathOf(link), resolve(item.target), 'realPathOf follows a dangling leaf')
        if (item.name === 'outside.csv') {
          assert.throws(() => checkPath(link, { home: fakeHome, cwd }), /允许的目录/, 'a dangling link outside the roots is refused')
        } else {
          assert.throws(() => checkPath(link, { home: fakeHome, cwd }), /不读写这个目录/, 'a dangling link into credentials is refused')
        }
      }
    } finally {
      for (const link of links) rmSync(link, { force: true })
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  await check('normal new files and symlinks to allowed targets still pass', () => {
    const fresh = join(cwd, 'fresh-file.csv')
    assert.equal(checkPath(fresh, { home, cwd }), fresh)
    const target = join(cwd, 'target.csv')
    const fileLink = join(cwd, 'file-link.csv')
    const realDir = join(cwd, 'real-dir')
    const dirLink = join(cwd, 'dir-link')
    mkdirSync(realDir, { recursive: true })
    writeFileSync(target, 'old')
    let symlinkError = null
    try {
      symlinkSync(target, fileLink, 'file')
      symlinkSync(realDir, dirLink, 'dir')
    } catch (error) {
      symlinkError = error
    }
    try {
      assert.equal(symlinkError, null, `cannot create symlinks to verify allowed targets: ${symlinkError?.message}`)
      assert.equal(realPathOf(fileLink), target)
      assert.equal(checkPath(fileLink, { home, cwd }), fileLink, 'an allowed file link keeps its link path')
      assert.equal(realPathOf(dirLink), realDir)
      assert.equal(checkPath(join(dirLink, 'new.csv'), { home, cwd }), join(dirLink, 'new.csv'), 'a directory link into an allowed dir is accepted')
    } finally {
      rmSync(fileLink, { force: true })
      rmSync(dirLink, { force: true })
      rmSync(target, { force: true })
      rmSync(realDir, { recursive: true, force: true })
    }
  })

  await check('a symlink loop is refused instead of walked forever', () => {
    const a = join(cwd, 'loop-a.csv')
    const b = join(cwd, 'loop-b.csv')
    let symlinkError = null
    try {
      symlinkSync(b, a, 'file')
      symlinkSync(a, b, 'file')
    } catch (error) {
      symlinkError = error
    }
    try {
      assert.equal(symlinkError, null, `cannot create symlinks to verify loop detection: ${symlinkError?.message}`)
      assert.throws(() => realPathOf(a), /成环|层数过多/)
      assert.throws(() => checkPath(a, { home, cwd }), /成环|层数过多/)
    } finally {
      rmSync(a, { force: true })
      rmSync(b, { force: true })
    }
  })

  await check('PSPP syntax file paths are validated with PSPP lexical rules', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'aps-syntax-'))
    try {
      mkdirSync(join(fakeHome, '.dsh'), { recursive: true })
      mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
      const opts = { home: fakeHome, cwd, roots: [cwd, fakeHome, tmpdir()], exemptRoots: [] }
      const secret = join(fakeHome, '.dsh', '.credentials.yaml')
      const allowedFile = join(cwd, 'syntax-data.csv')
      assert.throws(
        () => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE='${secret}' /DELIMITERS=' ' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=line A100.\nEXECUTE.\nLIST.`, opts),
        /不读写这个目录/,
      )
      assert.throws(() => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE='~/.ssh/id_rsa'.`, opts), /不读写这个目录/)
      assert.throws(
        () => assertSyntaxPaths(`CD '${join(fakeHome, '.dsh')}'.\nGET DATA /TYPE=TXT /FILE='.credentials.yaml' /DELIMITERS=' ' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=line A100.\nLIST.`, opts),
        /不能使用 CD/,
        'CD must not change the working directory for relative reads',
      )
      assert.throws(
        () => assertSyntaxPaths(`cD '${join(fakeHome, '.dsh')}'.\nSAVE OUTFILE='cdnb.sav'.`, opts),
        /不能使用 CD/,
        'CD is case-insensitive and blocked even for writes',
      )
      assert.throws(() => assertSyntaxPaths(`CD '${join(cwd, 'ok')}'.\nGET DATA /FILE='${allowedFile}'.`, opts), /不能使用 CD/)
      assert.doesNotThrow(() => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE='${allowedFile}' /DELIMITERS=',' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=a A10.`, opts))
      assert.doesNotThrow(() => assertSyntaxPaths(`SAVE OUTFILE='${join(cwd, 'out.sav')}'.`, opts))
      const rawHiddenDir = join(cwd, '.raw-hidden')
      mkdirSync(rawHiddenDir, { recursive: true })
      const rawHiddenLink = join(rawHiddenDir, 'link.csv')
      writeFileSync(allowedFile, 'a\n1\n')
      symlinkSync(allowedFile, rawHiddenLink, 'file')
      try {
        assert.throws(
          () => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE='${rawHiddenLink}' /DELIMITERS=',' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=a A10.`, opts),
          /隐藏/,
          'a visible symlink target cannot launder a hidden raw path segment',
        )
        const visibleLink = join(cwd, 'visible-link.csv')
        symlinkSync(allowedFile, visibleLink, 'file')
        try {
          assert.doesNotThrow(
            () => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE='${visibleLink}' /DELIMITERS=',' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=a A10.`, opts),
            'a visible symlink to a visible allowed file stays accepted',
          )
        } finally {
          rmSync(visibleLink, { force: true })
        }
      } finally {
        rmSync(rawHiddenLink, { force: true })
        rmSync(rawHiddenDir, { recursive: true, force: true })
        rmSync(allowedFile, { force: true })
      }
      assert.throws(() => assertSyntaxPaths(`SAVE OUTFILE='${resolve('/etc/aps-pspp-out.sav')}'.`, opts), /允许的目录/)
      assert.throws(() => assertSyntaxPaths(`SAVE TRANSLATE /OUTFILE='${resolve('/etc/aps-pspp-out.csv')}'.`, opts), /允许的目录/)
      for (const space of ['\u00A0', '\u2003', '\u3000', '\u202F']) {
        const label = `Unicode whitespace U+${space.charCodeAt(0).toString(16).toUpperCase()}`
        assert.throws(
          () => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE${space}='${secret}' /DELIMITERS=' ' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=line A100.\nLIST.`, opts),
          /不读写这个目录/,
          `${label} before FILE= must not hide the path`,
        )
        assert.throws(
          () => assertSyntaxPaths(`SAVE /OUTFILE${space}='${join(fakeHome, '.dsh', 'nbout.sav')}'.`, opts),
          /不读写这个目录/,
          `${label} before OUTFILE= must not hide the path`,
        )
        assert.throws(
          () => assertSyntaxPaths(`SET /JOURNAL${space}='${join(fakeHome, '.dsh', 'journal.log')}'.`, opts),
          /不读写这个目录/,
          `${label} before JOURNAL= must not hide the path`,
        )
        assert.throws(
          () => assertSyntaxPaths(`SET /TLOOK${space}='${secret}'.`, opts),
          /不读写这个目录/,
          `${label} before TLOOK= must not hide the path`,
        )
        assert.throws(
          () => assertSyntaxPaths(`FILE HANDLE h /NAME${space}='${secret}'.\nGET DATA /FILE=h.`, opts),
          /不读写这个目录/,
          `${label} before NAME= must not hide the path`,
        )
      }
      assert.doesNotThrow(
        () => assertSyntaxPaths(`GET DATA /TYPE=TXT /FILE\u00A0='${allowedFile}' /DELIMITERS=',' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=a A10.`, opts),
        'Unicode whitespace before a valid FILE= is accepted',
      )
      assert.throws(
        () => assertSyntaxPaths(`SET JOURNAL ON '${join(fakeHome, '.dsh', 'journal.log')}'.`, opts),
        /不读写这个目录/,
        'SET JOURNAL without = still validates its log file',
      )
      assert.throws(
        () => assertSyntaxPaths(`SET TLOOK '${secret}'.`, opts),
        /不读写这个目录/,
        'SET TLOOK without = still validates its file',
      )
      assert.doesNotThrow(() => assertSyntaxPaths(`SET JOURNAL ON '${join(cwd, 'ok.log')}'.`, opts))
      assert.doesNotThrow(() => assertSyntaxPaths('SET JOURNAL NONE.', opts), 'SET JOURNAL NONE is accepted')
      assert.doesNotThrow(() => assertSyntaxPaths('SET /JOURNAL=NONE.', opts), 'SET JOURNAL NONE with = is accepted')
      assert.doesNotThrow(() => assertSyntaxPaths('SET PRINTBACK=OFF JOURNAL NONE.', opts), 'SET JOURNAL NONE after options is accepted')
      assert.doesNotThrow(() => assertSyntaxPaths('SET JOURNAL NONE /PRINTBACK=OFF.', opts), 'SET JOURNAL NONE followed by a slash option is accepted')
      assert.doesNotThrow(() => assertSyntaxPaths('SET JOURNAL NONE /PRINTBACK OFF.', opts), 'SET JOURNAL NONE followed by a slash option without = is accepted')
      assert.doesNotThrow(() => assertSyntaxPaths('SET JOURNAL NONE /PRINTBACK=OFF /TLOOK=NONE.', opts), 'SET JOURNAL NONE followed by two slash options is accepted')
      for (const syntax of [
        'SET JOURNAL NONE FOO=value.',
        'SET JOURNAL NONE PRINTBACK=OFF.',
        `SET JOURNAL ON '${join(cwd, 'ok.log')}' PRINTBACK=OFF.`,
        'SET JOURNAL NONE TLOOK=NONE.',
        'SET JOURNAL NONE JOURNAL=NONE.',
      ]) {
        assert.throws(
          () => assertSyntaxPaths(syntax, opts),
          /SET 选项无法解析/,
          `a bare WORD=value after NONE or a path is refused: ${syntax}`,
        )
      }
      for (const syntax of [
        `SET PRINTBACK=OFF JOURNAL ON foo.`,
        `SET JOURNAL ON foo.`,
        `SET /PRINTBACK=OFF JOURNAL OFF foo.`,
        `SET JOURNAL ON C:\\temp\\evil.log.`,
        `SET PRINTBACK=OFF JOURNAL NONE ON '${join(fakeHome, '.dsh', 'none-on.log')}'.`,
        `SET JOURNAL NONE YES '${join(fakeHome, '.dsh', 'none-yes.log')}'.`,
        `SET /JOURNAL NONE ON '${join(fakeHome, '.dsh', 'slash-none-on.log')}'.`,
        `SET JOURNAL=NONE ON '${join(fakeHome, '.dsh', 'eq-none-on.log')}'.`,
        `SET JOUR NONE ON '${join(fakeHome, '.dsh', 'abbr-none-on.log')}'.`,
        `SET JOURNAL NONE OFF '${join(fakeHome, '.dsh', 'none-off.log')}'.`,
        `SET JOURNAL NONE NO '${join(fakeHome, '.dsh', 'none-no.log')}'.`,
        `SET JOURNAL NONE '${join(fakeHome, '.dsh', 'none-string.log')}'.`,
        `SET JOURNAL ON '${join(cwd, 'ok.log')}' ON '${join(fakeHome, '.dsh', 'trailing-on.log')}'.`,
        `SET JOURNAL ON '${join(cwd, 'ok.log')}' '${join(fakeHome, '.dsh', 'trailing-string.log')}'.`,
        `SET TLOOK=NONE ON '${join(fakeHome, '.dsh', 'tlook-none-on.xml')}'.`,
        `SET JOURNAL NONE /TLOOK '${join(fakeHome, '.dsh', 'none-slash-tlook.xml')}'.`,
        `SET JOURNAL NONE /JOURNAL ON '${join(fakeHome, '.dsh', 'none-slash-journal.log')}'.`,
        `SET JOURNAL NONE /PRINTBACK=OFF ON '${join(fakeHome, '.dsh', 'none-option-on.log')}'.`,
      ]) {
        assert.throws(
          () => assertSyntaxPaths(syntax, opts),
          /不读写这个目录|SET JOURNAL|SET 选项无法解析|无法解析/,
          `unquoted SET JOURNAL ON/OFF path or trailing path is rejected: ${syntax}`,
        )
      }
      assert.throws(
        () => assertSyntaxPaths(`SET JOURNAL NONE ON '${join(cwd, 'ok.log')}'.`, opts),
        /SET 选项无法解析/,
        'SET JOURNAL NONE ON is rejected even with an allowed path',
      )
      assert.throws(() => assertSyntaxPaths(`FILE HANDLE h /NAME='${join(cwd, 'ok.csv')}'.\nCLOSE FILE HANDLE h.\nGET DATA /FILE=h.`, opts), /没有定义成允许的路径/, 'a closed handle is no longer usable')
      assert.doesNotThrow(
        () => assertSyntaxPaths(`FILE HANDLE h /NAME='${join(cwd, 'ok.csv')}'.\nCLOSE FILE HANDLE h.\nFILE HANDLE h /NAME='${join(cwd, 'ok2.csv')}'.\nGET DATA /FILE=h.`, opts),
        'a handle closed and redefined inside the allowed roots is accepted',
      )
      assert.throws(
        () => assertSyntaxPaths(`FILE HANDLE h /NAME='${join(cwd, 'ok.csv')}'.\nCLOSE FILE HANDLE h.\nFILE HANDLE h /NAME\u00A0='${secret}'.\nGET DATA /FILE=h.`, opts),
        /不读写这个目录/,
        'CLOSE FILE HANDLE followed by a redefinition with NBSP cannot reuse the old target',
      )
      assert.throws(
        () => assertSyntaxPaths(`\uFEFFGET DATA /TYPE=TXT /FILE='${secret}' /DELIMITERS=' ' /ARRANGEMENT=DELIMITED /FIRSTCASE=1 /VARIABLES=line A100.\nLIST.`, opts),
        /不读写这个目录/,
        'a leading UTF-8 BOM must not hide the first GET DATA',
      )
      assert.throws(
        () => assertSyntaxPaths(`\uFEFFSAVE OUTFILE='${join(fakeHome, '.dsh', 'bom.sav')}'.`, opts),
        /不读写这个目录/,
        'a leading UTF-8 BOM must not hide the first SAVE',
      )
      assert.throws(
        () => assertSyntaxPaths(`\uFEFFCD '${join(fakeHome, '.dsh')}'.\nGET DATA /FILE='.credentials.yaml'.`, opts),
        /不能使用 CD/,
        'a leading UTF-8 BOM must not hide CD',
      )
      assert.throws(
        () => assertSyntaxPaths(`.\nGET DATA /FILE='${secret}'.`, opts),
        /不读写这个目录/,
        'a punctuation-led statement still analyzes a command on the next line',
      )
      for (const syntax of [
        `SAVE OUTFILE '${secret}'.`,
        `SAVE /OUTFILE '${secret}'.`,
        `SAVE TRANSLATE /OUTFILE '${secret}'.`,
        `GET FILE '${secret}'.`,
        `GET DATA /TYPE=TXT /FILE '${secret}'.`,
        `PRINT OUTFILE '${secret}'.`,
        `PRINT EJECT OUTFILE '${secret}'.`,
        `WRITE OUTFILE '${secret}'.`,
        `XSAVE OUTFILE '${secret}'.`,
        `XEXPORT OUTFILE '${secret}'.`,
        `MATCH FILES /FILE '${secret}'.`,
        `MATCH FILES /TABLE '${secret}'.`,
        `MATCH FILES FILE '${secret}'.`,
        `ADD FILES /FILE '${secret}'.`,
        `UPDATE /FILE '${secret}'.`,
        `IMPORT /FILE '${secret}'.`,
        `SYSFILE INFO FILE '${secret}'.`,
        `MATRIX.\nWRITE x /OUTFILE '${secret}' /FIELD 1 TO 1.\nEND MATRIX.`,
        `MATRIX.\nSAVE x /OUTFILE '${secret}'.\nEND MATRIX.`,
        `MATRIX.\nREAD x /FILE '${secret}' /FIELD 1 TO 1.\nEND MATRIX.`,
        `MATRIX.\nGET x /FILE '${secret}'.\nEND MATRIX.`,
        `FILE HANDLE h /NAME '${secret}'.\nGET DATA /FILE=h.`,
      ]) {
        assert.throws(
          () => assertSyntaxPaths(syntax, opts),
          /不读写这个目录/,
          `omitted '=' still validates the file path: ${syntax.split('\n')[0]}`,
        )
      }
      for (const syntax of [
        `SAVE OUTFILE '${join(cwd, 'out.sav')}'.`,
        `GET FILE '${join(cwd, 'ok.sav')}'.`,
        `PRINT OUTFILE '${join(cwd, 'out.txt')}'.`,
        `MATCH FILES /FILE '${join(cwd, 'ok.sav')}'.`,
        `SYSFILE INFO FILE '${join(cwd, 'ok.sav')}'.`,
        `MATRIX.\nWRITE x /OUTFILE '${join(cwd, 'out.txt')}' /FIELD 1 TO 1.\nEND MATRIX.`,
        `FILE HANDLE h /NAME '${join(cwd, 'ok.csv')}'.\nGET DATA /FILE=h.`,
      ]) {
        assert.doesNotThrow(
          () => assertSyntaxPaths(syntax, opts),
          `an allowed path without '=' is accepted: ${syntax.split('\n')[0]}`,
        )
      }
      assert.throws(
        () => assertSyntaxPaths(`MCONVERT IN('${secret}') OUT('${join(cwd, 'out.sav')}').`, opts),
        /不能使用 MCONVERT/,
        'MCONVERT IN() must not read outside the allowed roots',
      )
      assert.throws(
        () => assertSyntaxPaths(`MCONVERT IN('${join(cwd, 'in.sav')}') OUT('${secret}').`, opts),
        /不能使用 MCONVERT/,
        'MCONVERT OUT() must not write outside the allowed roots',
      )
      assert.throws(() => assertSyntaxPaths(`FILE HANDLE h /NAME='${secret}'.\nGET DATA /FILE=h.`, opts), /不读写这个目录/)
      assert.doesNotThrow(() => assertSyntaxPaths(`FILE HANDLE h /NAME='${join(cwd, 'ok.csv')}'.\nGET DATA /FILE=h.`, opts))
      for (const syntax of [
        `SAVE TRANS OUTFILE '${secret}' /TYPE=CSV.`,
        `SAVE TRAN OUTFILE '${secret}' /TYPE=CSV.`,
        `PRINT EJE OUTFILE '${secret}'.`,
        `PRINT SPA OUTFILE '${secret}'.`,
        `SYSFILE INF FILE '${secret}'.`,
        `APPLY DICT FROM '${secret}'.`,
        `APPLY DIC FROM '${secret}'.`,
        `GET FILE='${join(cwd, 'ok.sav')}'.\nMATCH FILES /FILE='${join(cwd, 'ok.sav')}' TABLE '${secret}' BY x.`,
        `GET FILE='${join(cwd, 'ok.sav')}'.\nMATCH FIL /FILE='${join(cwd, 'ok.sav')}' TABLE '${secret}' BY x.`,
        `SET PRINTBACK=OFF TLOOK '${secret}'.`,
        `SET /PRINTBACK=OFF TLOOK '${secret}'.`,
        `SET PRINTBACK=OFF JOURNAL ON '${join(fakeHome, '.dsh', 'j-hidden.log')}'.`,
        `SET /PRINTBACK=OFF JOURNAL ON '${secret}'.`,
        `DATA LIST FILE '${secret}'.`,
        `DATA LIST FREE /FILE '${secret}'.\nBEGIN DATA\n7\nEND DATA.`,
      ]) {
        assert.throws(
          () => assertSyntaxPaths(syntax, opts),
          /不读写这个目录/,
          `abbreviated or reordered syntax still validates the file path: ${syntax.split('\n')[0]}`,
        )
      }
      for (const syntax of [
        `SAVE TRANS OUTFILE '${join(cwd, 'trans.csv')}' /TYPE=CSV.`,
        `SAVE TRAN OUTFILE '${join(cwd, 'trans.csv')}' /TYPE=CSV.`,
        `PRINT EJE OUTFILE '${join(cwd, 'eje.txt')}'.`,
        `PRINT SPA OUTFILE '${join(cwd, 'spa.txt')}'.`,
        `SYSFILE INF FILE '${join(cwd, 'ok.sav')}'.`,
        `APPLY DICT FROM '${join(cwd, 'ok.sav')}'.`,
        `APPLY DIC FROM '${join(cwd, 'ok.sav')}'.`,
        `GET FILE='${join(cwd, 'ok.sav')}'.\nMATCH FILES /FILE='${join(cwd, 'ok.sav')}' TABLE '${join(cwd, 'ok.sav')}' BY x.`,
        `GET FILE='${join(cwd, 'ok.sav')}'.\nMATCH FIL /FILE='${join(cwd, 'ok.sav')}'.`,
        `GET FILE='${join(cwd, 'ok.sav')}'.\nMATCH FIL FILE='${join(cwd, 'ok.sav')}'.`,
        `SET PRINTBACK=OFF TLOOK '${join(cwd, 'tlook.xml')}'.`,
        `SET /PRINTBACK=OFF JOURNAL ON '${join(cwd, 'j.log')}'.`,
        `SET TLOOK=NONE PRINTBACK=OFF.`,
        `DATA LIST FREE /FILE (F8.0).\nBEGIN DATA\n7\nEND DATA.\nLIST.`,
        `DATA LIST FREE /OUTFILE (F8.0).\nBEGIN DATA\n7\nEND DATA.\nLIST.`,
        `DATA LIST /FILE A8.\nBEGIN DATA\nx\nEND DATA.`,
      ]) {
        assert.doesNotThrow(
          () => assertSyntaxPaths(syntax, opts),
          `valid abbreviated or variable-name syntax is accepted: ${syntax.split('\n')[0]}`,
        )
      }
      for (const syntax of [
        `INCLUDE '${allowedFile}'.`,
        `INSERT FILE='${allowedFile}'.`,
        `HOST COMMAND=['id'].`,
        `ERASE '${allowedFile}'.`,
        `DEFINE !x() '${allowedFile}' !ENDDEFINE.`,
        `GET DATA /FILE='|${allowedFile}'.`,
        `GET DATA /FILE='${allowedFile}' 'x'.`,
      ]) {
        assert.throws(() => assertSyntaxPaths(syntax, opts), /语法/, 'dangerous syntax must be refused')
      }
      assert.throws(
        () => assertSyntaxPaths(`GET DATA /FILE='${fakeHome}/.dsh/' + '.credentials.yaml'.`, opts),
        /不读写这个目录/,
        'a concatenated path is checked as a whole',
      )
      const commented = `* GET DATA /FILE='${secret}'.\nCOMM it's a comment GET DATA /FILE='${secret}'.\n/* GET DATA /FILE='${secret}'. */\nDATA LIST FREE /x F8.0.`
      assert.doesNotThrow(() => assertSyntaxPaths(commented, opts), 'comments are not commands')
      assert.throws(() => assertSyntaxPaths(`FILE LABEL it's fine\nGET DATA /FILE='${secret}'.`, opts), /不读写这个目录/, 'a quote in FILE LABEL cannot swallow the next command')
      assert.throws(() => assertSyntaxPaths(`DOCUMENT GET DATA /FILE='${secret}'.\nignored.\nGET DATA /FILE='${secret}'.`, opts), /不读写这个目录/, 'commands after DOCUMENT ends are still checked')
      const jump = join(cwd, 'jump-to-ssh')
      let symlinkError = null
      try {
        symlinkSync(join(fakeHome, '.ssh'), jump, 'dir')
      } catch (error) {
        symlinkError = error
      }
      assert.equal(symlinkError, null, `cannot create a symlink to verify path resolution: ${symlinkError?.message}`)
      try {
        assert.throws(
          () => assertSyntaxPaths(`GET DATA /FILE='jump-to-ssh/../.dsh/.credentials.yaml'.`, opts),
          /不读写这个目录/,
          'a symlink followed by .. is resolved like the OS resolves it',
        )
      } finally {
        rmSync(jump, { force: true })
      }
      assert.throws(
        () => assertSyntaxPaths(`DATA LIST FREE /COMM F8.0.\nCOMPUTE x = 1 +\nCOMM = 2.\nGET DATA /FILE='${secret}'.`, opts),
        /不读写这个目录/,
        'a continuation line starting with COMM is not mistaken for a comment',
      )
      assert.throws(
        () => assertSyntaxPaths(`FREQUENCIES /VARIABLES=x.\rGET DATA /FILE='${secret}'.`, opts),
        /不读写这个目录/,
        'CR-only line endings still split commands',
      )
      assert.throws(
        () => assertSyntaxPaths(`BOGUS THING\nGET DATA /FILE='${secret}'.`, opts),
        /不读写这个目录/,
        'a malformed line cannot hide a GET DATA command on the next line',
      )
      assert.throws(
        () => assertSyntaxPaths(`/* comment\nstill comment */\nGET DATA /FILE='${secret}'.`, opts),
        /不读写这个目录/,
        'a multiline block-comment mistake cannot hide the next command',
      )
      assert.throws(
        () => assertSyntaxPaths(`BOGUS THING\nHOST COMMAND=['id'].`, opts),
        /不能使用 HOST/,
        'a malformed line cannot hide a dangerous command on the next line',
      )
      assert.throws(
        () => assertSyntaxPaths(`TITLE 'line1\nline2'.\nGET DATA /FILE='${secret}'.`, opts),
        /引号没有闭合/,
        'a quote on a skipped TITLE line cannot swallow the next line',
      )
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }
  })

  rmSync(cwd, { recursive: true, force: true })
  console.log(`\n${checks - failed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

main()
