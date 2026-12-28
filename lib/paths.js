/**
 * Which directories the plugin may read from and write to.
 *
 * The panel is a web page served by the host, and every path it takes (open,
 * save, export, merge, convert, the small text readers) used to be accepted as
 * given. That made one mistyped path — or one dataset whose text talks the
 * model into a clever path — enough to read `~/.dsh/.credentials.yaml` (the
 * browser cookie secret and your GitHub token live there) or overwrite any file
 * the user can write. The verifier on the Windows side proved the panel's HTTP
 * surface is reachable with a self-signed cookie, so "only the user types
 * paths" is not a boundary.
 *
 * The rule here is a whitelist with two parts:
 *
 * - defaults: the home directory, the session working directory, the temporary
 *   directory, and (on Linux) `/mnt` and `/tmp`, where data actually lives;
 * - `allowedDirs` in the settings file, for anything else the user wants.
 *
 * Credential directories are refused even if they are inside an allowed root,
 * because `~` is allowed and `~/.dsh` must never be.
 */
import { existsSync, lstatSync, readlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

/** Directories under the home directory that the plugin never touches. */
export const HARD_DENY_HOME = ['.dsh', '.ssh', '.gnupg']

export function expandHome(raw, home = homedir()) {
  const text = String(raw ?? '').trim()
  if (text === '~') return home
  if (text.startsWith('~/') || text.startsWith('~\\')) return join(home, text.slice(2))
  return text
}

/** Compare as the platform compares: case-insensitive on Windows. */
function fold(path) {
  const text = String(path)
  return process.platform === 'win32' ? text.toLowerCase() : text
}

function isInside(child, parent) {
  const left = fold(child)
  const right = fold(parent).replace(new RegExp(`\\${sep}+$`), '')
  if (right === '') return true
  return left === right || left.startsWith(`${right}${sep}`)
}

const MAX_SYMLINK_HOPS = 40

/**
 * Resolve symlinks component by component, including a dangling symlink's target.
 *
 * The previous `realpathSync` + nearest-existing-parent fallback stopped at a
 * dangling leaf and returned the link's own name, so a link pointing into
 * `~/.ssh` looked like it lived in the allowed directory. Resolving the link
 * text itself keeps the check honest; a loop is refused rather than passed on.
 */
export function realPathOf(target, options = {}) {
  const original = String(target ?? '')
  let root
  let pending
  if (options.raw) {
    const base = options.base ?? process.cwd()
    if (isAbsolute(original)) {
      root = parse(original).root
      pending = original.slice(root.length).split(sep).filter(Boolean)
    } else {
      const baseAbs = resolve(base)
      root = parse(baseAbs).root
      pending = [...baseAbs.slice(root.length).split(sep).filter(Boolean), ...original.split(sep).filter(Boolean)]
    }
  } else {
    const absolute = resolve(original)
    root = parse(absolute).root
    pending = absolute.slice(root.length).split(sep).filter(Boolean)
  }
  let resolved = root
  let hops = 0
  const seen = new Set()
  while (pending.length > 0) {
    const part = pending.shift()
    if (part === '' || part === '.') continue
    if (part === '..') {
      resolved = dirname(resolved)
      continue
    }
    const candidate = join(resolved, part)
    let info
    try {
      info = lstatSync(candidate)
    } catch {
      return join(candidate, ...pending)
    }
    if (!info.isSymbolicLink()) {
      resolved = candidate
      continue
    }
    hops += 1
    const stateKey = `${candidate}\u0000${pending.join('\u0000')}`
    if (hops > MAX_SYMLINK_HOPS || seen.has(stateKey)) {
      throw new Error(`符号链接层数过多或成环，无法确定真实路径：${original}`)
    }
    seen.add(stateKey)
    let link
    try {
      link = readlinkSync(candidate)
    } catch {
      throw new Error(`无法读取符号链接 ${candidate} 指向的目标`)
    }
    if (isAbsolute(link)) {
      const linkRoot = parse(link).root
      resolved = linkRoot
      pending = [...link.slice(linkRoot.length).split(sep).filter(Boolean), ...pending]
    } else {
      // Keep a relative link's own ".." components in the pending list: they
      // have to walk the resolved target, not be collapsed against the link path.
      pending = [...link.split(sep).filter(Boolean), ...pending]
    }
  }
  return resolved
}

/** True when any path segment below an allowed root starts with a dot. */
export function hasHiddenSegment(target, roots = []) {
  const list = Array.isArray(roots) ? roots : []
  if (list.length === 0) return false
  const hiddenBelow = (candidate, rootList) => {
    let bestRoot = null
    let bestRel = null
    for (const root of rootList) {
      const rel = relative(root, candidate)
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue
      if (bestRoot === null || root.length > bestRoot.length) {
        bestRoot = root
        bestRel = rel
      }
    }
    return bestRoot !== null && bestRel.split(sep).some((part) => part.startsWith('.'))
  }
  if (hiddenBelow(resolve(target), list.map((root) => resolve(root)))) return true
  return hiddenBelow(realPathOf(target), list.map((root) => realPathOf(root)))
}

/** The roots a workspace accepts without any configuration. */
export function defaultRoots(options = {}) {
  const home = options.home ?? homedir()
  const cwd = options.cwd ?? process.cwd()
  const roots = [home, cwd, tmpdir()]
  if (process.platform === 'win32') {
    // C:\Temp is where the Windows-side checks and most one-off exports land;
    // %TEMP% is already covered by tmpdir().
    if (existsSync('C:\\Temp')) roots.push('C:\\Temp')
  } else {
    roots.push('/mnt', '/tmp')
  }
  return [...new Set(roots.map((root) => resolve(expandHome(root, home))))]
}

export function rootsFrom(allowedDirs, options = {}) {
  const home = options.home ?? homedir()
  const extra = Array.isArray(allowedDirs) ? allowedDirs : []
  const expanded = extra
    .map((entry) => expandHome(entry, home))
    .filter((entry) => entry !== '')
    .map((entry) => resolve(entry))
  return [...new Set([...defaultRoots(options), ...expanded])]
}

function denyMessage(target, home, exemptRoots = []) {
  const realTarget = realPathOf(target)
  const denyRoots = HARD_DENY_HOME.map((name) => join(home, name))
  const denied = denyRoots.some((deny) => isInside(target, deny) || isInside(realTarget, realPathOf(deny)))
  if (!denied) return null
  const exempt = (Array.isArray(exemptRoots) ? exemptRoots : [])
    .filter((root) => typeof root === 'string' && root.trim() !== '')
    .map((root) => resolve(expandHome(root, home)))
  if (exempt.length > 0) {
    const realExempt = exempt.map((root) => realPathOf(root))
    const targetInExempt = exempt.some((root) => isInside(target, root))
    const realInExempt = realExempt.some((root) => isInside(realTarget, root))
    const realInDeny = denyRoots.some((deny) => isInside(realTarget, deny) || isInside(realTarget, realPathOf(deny)))
    if (realInExempt || (targetInExempt && !realInDeny)) return null
  }
  const relative = HARD_DENY_HOME.find((name) => {
    const deny = join(home, name)
    return isInside(target, deny) || isInside(realTarget, realPathOf(deny))
  })
  return `${target} 在 ${join(home, relative)} 里面，本插件不读写这个目录`
    + '（里面放的是登录凭据和密钥）。要备份或查看它，请用文件管理器。'
}

/**
 * Check one path and return it resolved (absolute, `~` expanded).
 *
 * Throws a sentence the user can act on: it names the path, the roots that were
 * accepted, and the exact folder to add to the settings page.
 */
export function checkPath(raw, options = {}) {
  const home = options.home ?? homedir()
  const cwd = options.cwd ?? process.cwd()
  const label = options.label ?? '路径'
  const text = String(raw ?? '').trim()
  if (text === '') throw new Error(`${label}不能为空`)

  const expanded = expandHome(text, home)
  const target = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded)
  const real = realPathOf(target)

  const denied = denyMessage(target, home, options.exemptRoots)
  if (denied) throw new Error(denied)

  const roots = options.roots ?? rootsFrom(options.allowedDirs, { home, cwd })
  const allowed = roots.some((root) => isInside(real, realPathOf(root)))
  if (allowed) return target

  const suggestion = dirname(target)
  const shown = roots.slice(0, 6).map((root) => `${root}${sep === '/' ? '/' : '\\'}`).join('、')
  throw new Error(`${label}不在允许的目录里：${target}\n`
    + `现在允许：${shown}\n`
    + `要放开就把它的上级目录加到「设置 → 选项… → 允许的目录」，比如 ${suggestion}。`)
}

/** Settings-page shape: keep only absolute, non-credential directories. */
export function normalizeAllowedDirs(value, home = homedir()) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\r\n,;]+/)
      : null
  if (list === null) throw new Error('允许的目录必须是一个字符串数组，或者一行一个目录的文本')
  const out = []
  for (const entry of list) {
    const text = String(entry ?? '').trim()
    if (text === '') continue
    const expanded = expandHome(text, home)
    if (!isAbsolute(expanded)) throw new Error(`允许的目录必须是绝对路径（或以 ~ 开头）：${text}`)
    const target = resolve(expanded)
    const denied = denyMessage(target, home)
    if (denied) throw new Error(`不能把 ${target} 加进允许的目录：${denied}`)
    if (!out.includes(target)) out.push(target)
  }
  return out
}

/**
 * Validate every file path a PSPP syntax program would open or write.
 *
 * PSPP syntax is itself a file API (GET DATA, SAVE, FILE HANDLE, MATRIX READ,
 * pipes administered by '|' ...), so the host path whitelist is also enforced
 * on the syntax text before the engine sees it. Comments and inline data are
 * skipped with PSPP's own lexical rules so a path inside a string is not
 * mistaken for a file reference, and a path hidden in a comment is not missed
 * by a naive regex.
 */
const SYNTAX_BLOCKED_COMMANDS = [
  ['CD', '它会改变引擎的当前目录，让后面的相对路径绕过允许目录检查'],
  ['HOST', '它会在系统 shell 里执行命令'],
  ['INCLUDE', '它会执行另一个语法文件，内容不受这里的路径检查约束'],
  ['INSERT', '它会执行另一个语法文件，内容不受这里的路径检查约束'],
  ['ERASE', '它会删除文件'],
  ['PERMISSIONS', '它会修改文件权限'],
  ['DEFINE', '宏可以拼接文件名和命令，绕过语法里的路径检查'],
  ['MCONVERT', '它会按文件路径转换矩阵文件，路径不受允许目录约束'],
]

const SYNTAX_FILE_COMMANDS = [
  'GET', 'SAVE', 'MATCH', 'ADD', 'UPDATE', 'AGGREGATE', 'EXPORT', 'XEXPORT',
  'XSAVE', 'IMPORT', 'DATA', 'PRINT', 'WRITE', 'MGET', 'MSAVE', 'READ',
  'SYSFILE', 'REREAD', 'MATRIX', 'APPLY',
]

const SYNTAX_KEYWORD_LEADERS = [
  'FILES', 'EJECT', 'TRANSLATE', 'COLLECTION', 'INFO', 'DICTIONARY',
  'SPACE', 'LIST', 'DATA',
]

const SYNTAX_VARIABLE_LEADERS = [
  'BY', 'KEEP', 'DROP', 'VARIABLES', 'RENAME', 'SORT', 'IN',
  'FIRST', 'LAST', 'BREAK', 'MISSING',
]

function syntaxWordMatches(token, canonical) {
  if (!token || token.type !== 'word') return false
  const word = String(token.value).toUpperCase()
  // PSPP abbreviates commands at three characters, but two-letter commands
  // such as CD have only their exact spelling.
  if (canonical.length < 3) return word === canonical
  return word.length >= 3 && canonical.startsWith(word)
}

function syntaxMatchesAny(token, names) {
  return names.some((name) => syntaxWordMatches(token, name))
}

function syntaxRawWord(text, at) {
  const match = /^[A-Za-z][A-Za-z0-9_]*/.exec(text.slice(at))
  return match ? match[0] : ''
}

function syntaxSkipLine(text, at) {
  const end = text.indexOf('\n', at)
  return end === -1 ? text.length : end
}

function tokenizeSyntax(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^\uFEFF+/, '')
  const tokens = []
  let index = 0
  let state = 'idle'
  let lineStart = true
  let inMatrix = false
  const pushToken = (token) => {
    token.lineStart = lineStart
    if (state === 'idle') state = 'open'
    tokens.push(token)
    lineStart = false
  }
  const endStatement = () => {
    if (tokens.length > 0 && tokens[tokens.length - 1].type !== 'boundary') {
      tokens.push({ type: 'boundary' })
    }
    state = 'idle'
  }
  while (index < source.length) {
    const character = source[index]
    if (character === '\n') {
      index += 1
      lineStart = true
      if (state === 'ended') endStatement()
      continue
    }
    // PSPP's lexer treats all Unicode White_Space as separation; emitting any
    // of those characters as a token let /FILE<NBSP>= evade assignment checks.
    if (/\s/u.test(character)) {
      index += 1
      continue
    }
    if (source.startsWith('/*', index)) {
      const close = source.indexOf('*/', index + 2)
      const newline = source.indexOf('\n', index + 2)
      if (close !== -1 && (newline === -1 || close < newline)) {
        index = close + 2
        continue
      }
      index = newline === -1 ? source.length : newline
      continue
    }
    if (lineStart && state === 'idle') {
      if (character === '*') {
        index = syntaxSkipLine(source, index)
        continue
      }
      const firstWord = syntaxRawWord(source, index)
      if (firstWord) {
        const upper = firstWord.toUpperCase()
        if (upper.length >= 4 && 'COMMENT'.startsWith(upper)) {
          index = syntaxSkipLine(source, index)
          continue
        }
        if (state === 'idle') {
          if (inMatrix && /^END[^\S\n]+MATRIX\b/i.test(source.slice(index))) inMatrix = false
          else if (!inMatrix && /^MATRIX[^\S\n]*\./i.test(source.slice(index))) inMatrix = true
          if (!inMatrix && upper.length >= 3 && 'DOCUMENT'.startsWith(upper)) {
            let cursor = index
            for (;;) {
              const lineEnd = source.indexOf('\n', cursor)
              const line = source.slice(cursor, lineEnd === -1 ? source.length : lineEnd)
              if (line.trimEnd().endsWith('.') || lineEnd === -1) {
                index = lineEnd === -1 ? source.length : lineEnd
                break
              }
              cursor = lineEnd + 1
            }
            continue
          }
          if (!inMatrix && /^BEGIN\s+DATA\b/i.test(source.slice(index))) {
            let cursor = syntaxSkipLine(source, index)
            if (source[cursor] === '\n') cursor += 1
            while (cursor < source.length) {
              const lineEnd = source.indexOf('\n', cursor)
              const line = source.slice(cursor, lineEnd === -1 ? source.length : lineEnd)
              const next = lineEnd === -1 ? source.length : lineEnd + 1
              if (/^[^\S\n]*END[^\S\n]+DATA\b/i.test(line)) { cursor = next; break }
              cursor = next
            }
            index = cursor
            continue
          }
          if ((upper.length >= 3 && 'TITLE'.startsWith(upper))
            || (upper.length >= 3 && 'SUBTITLE'.startsWith(upper))) {
            index = syntaxSkipLine(source, index)
            continue
          }
          if (upper.length >= 3 && 'FILE'.startsWith(upper)) {
            let peek = index + firstWord.length
            while (peek < source.length && source[peek] !== '\n' && /\s/u.test(source[peek])) peek += 1
            const second = syntaxRawWord(source, peek)
            if (second && second.length >= 3 && 'LABEL'.startsWith(second.toUpperCase())) {
              index = syntaxSkipLine(source, index)
              continue
            }
          }
        }
      }
    }
    if (character === "'" || character === '"') {
      const quote = character
      let cursor = index + 1
      let value = ''
      let closed = false
      while (cursor < source.length) {
        const current = source[cursor]
        // PSPP syntax strings cannot cross a line: an unclosed quote is reported
        // on its own line and the next line can still be a fresh command, so a
        // multiline string here would swallow that command's file path.
        if (current === '\n') throw new Error('语法里的引号没有闭合')
        if (current === quote) {
          if (source[cursor + 1] === quote) { value += quote; cursor += 2; continue }
          cursor += 1
          closed = true
          break
        }
        value += current
        cursor += 1
      }
      if (!closed) throw new Error('语法里的引号没有闭合')
      index = cursor
      pushToken({ type: 'string', value })
      continue
    }
    if (character === '.') {
      index += 1
      if (state === 'open') state = 'ended'
      continue
    }
    if (/[0-9]/.test(character)) {
      let cursor = index + 1
      while (cursor < source.length && /[0-9]/.test(source[cursor])) cursor += 1
      if (source[cursor] === '.' && /[0-9]/.test(source[cursor + 1] ?? '')) {
        cursor += 1
        while (cursor < source.length && /[0-9]/.test(source[cursor])) cursor += 1
      }
      const value = source.slice(index, cursor)
      index = cursor
      pushToken({ type: 'number', value })
      continue
    }
    if (/[A-Za-z_@#$]/.test(character)) {
      let cursor = index + 1
      while (cursor < source.length && /[A-Za-z0-9_@#$]/.test(source[cursor])) cursor += 1
      const value = source.slice(index, cursor)
      index = cursor
      pushToken({ type: 'word', value })
      continue
    }
    index += 1
    pushToken({ type: 'punct', value: character })
  }
  if (tokens.length > 0 && tokens[tokens.length - 1].type !== 'boundary') {
    tokens.push({ type: 'boundary' })
  }
  return tokens
}

function syntaxStatements(text) {
  const statements = []
  let current = []
  for (const token of tokenizeSyntax(text)) {
    if (token.type === 'boundary') {
      if (current.length > 0) { statements.push(current); current = [] }
    } else {
      current.push(token)
    }
  }
  if (current.length > 0) statements.push(current)
  return statements
}

export function assertSyntaxPaths(syntax, options = {}) {
  const home = options.home ?? homedir()
  const cwd = options.cwd ?? process.cwd()
  const allowedDirs = options.allowedDirs
  const roots = options.roots ?? rootsFrom(allowedDirs, { home, cwd })
  const label = options.label ?? '语法里的文件路径'
  const check = (raw) => {
    const text = String(raw ?? '')
    if (text.trim() === '') throw new Error(`${label}不能为空`)
    if (text.includes('\u0000')) throw new Error(`${label}里不能有空字符`)
    const trimmed = text.trim()
    if (trimmed.startsWith('|') || trimmed.endsWith('|')) {
      throw new Error(`${label}不能用管道：${text}（PSPP 会把以 | 开头或结尾的文件名交给系统 shell 执行）`)
    }
    // The engine opens the raw text, so resolve symlinks before collapsing ".."
    // the way the OS does; resolving the lexically normalized path would miss
    // link/../outside.
    const expanded = expandHome(text, home)
    const lexical = resolve(cwd, expanded)
    const engineReal = realPathOf(expanded, { base: cwd, raw: true })
    checkPath(engineReal, { home, cwd, allowedDirs, roots, exemptRoots: options.exemptRoots, label })
    if (hasHiddenSegment(lexical, roots) || hasHiddenSegment(engineReal, roots)) {
      throw new Error(`${label}不能用隐藏文件或隐藏目录（路径段以点开头）：${text}`)
    }
    return text
  }
  const handles = new Map()
  const readPathValue = (list, start) => {
    let at = start
    let value = ''
    let kind = null
    let saw = false
    while (at < list.length) {
      const token = list[at]
      if (!saw) {
        if (token.type === 'string') {
          value = token.value
          kind = 'string'
          saw = true
          at += 1
          continue
        }
        if (token.type === 'punct' && token.value === '*') {
          kind = 'safe'
          saw = true
          at += 1
          continue
        }
        if (token.type === 'word') {
          const upper = token.value.toUpperCase()
          if (upper === 'INLINE') {
            kind = 'safe'
            saw = true
            at += 1
            continue
          }
          if (handles.has(upper)) {
            value = handles.get(upper)
            kind = 'handle'
            saw = true
            at += 1
            continue
          }
          throw new Error(`语法里的文件句柄 ${token.value} 没有定义成允许的路径：先用 FILE HANDLE 指向允许目录里的文件`)
        }
        throw new Error(`${label}无法解析（第 ${at + 1} 个词）`)
      }
      if (token.type === 'punct' && token.value === '+') {
        if (kind !== 'string') throw new Error(`${label}无法解析：只有带引号的字符串可以用 + 拼接`)
        at += 1
        const next = list[at]
        if (!next || next.type !== 'string') throw new Error(`${label}无法解析：+ 后面需要一个带引号的文件名`)
        value += next.value
        at += 1
        continue
      }
      break
    }
    if (!saw) throw new Error(`${label}缺少文件名`)
    if (at < list.length && list[at].type === 'string') {
      throw new Error(`${label}无法解析：多个字符串之间必须用 + 连接`)
    }
    if (kind === 'safe') return { value: null, safe: true, nextIndex: at }
    check(value)
    return { value, safe: false, nextIndex: at }
  }
  const scanAssignments = (statement, keywords, headSpan, isData) => {
    let depth = 0
    for (let at = 0; at < statement.length; at += 1) {
      const token = statement[at]
      if (token.type === 'punct') {
        if (token.value === '(') depth += 1
        else if (token.value === ')') depth = Math.max(0, depth - 1)
        continue
      }
      if (token.type !== 'word' || at < headSpan || depth > 0) continue
      if (!keywords.some((name) => syntaxWordMatches(token, name))) continue
      const prev = statement[at - 1]
      const next = statement[at + 1]
      if (prev?.type === 'punct' && ['=', ',', '(', ':'].includes(prev.value)) continue
      if (prev?.type === 'number') continue
      if (prev?.type === 'word' && syntaxMatchesAny(prev, SYNTAX_VARIABLE_LEADERS)) continue
      if (isData && prev?.type === 'punct' && prev.value === '/') {
        const formatSpec = !next
          || (next.type === 'punct' && next.value === '(')
          || (next.type === 'word' && !handles.has(next.value.toUpperCase()) && next.value.toUpperCase() !== 'INLINE')
          || next.type === 'number'
        if (formatSpec) continue
      }
      // PSPP accepts both KEYWORD=value and KEYWORD value for file
      // subcommands and allows root subcommands without a slash or in any
      // order, so the check follows the keyword rather than a slash segment.
      let valueAt = at + 1
      const hasEquals = statement[valueAt]?.type === 'punct' && statement[valueAt].value === '='
      if (hasEquals) valueAt += 1
      const valueToken = statement[valueAt]
      const valueLooksPath = Boolean(valueToken) && (
        valueToken.type === 'string'
        || (valueToken.type === 'punct' && valueToken.value === '*')
        || (valueToken.type === 'word' && (valueToken.value.toUpperCase() === 'INLINE' || handles.has(valueToken.value.toUpperCase())))
      )
      const prevLooksPath = Boolean(prev) && (
        prev.type === 'string'
        || (prev.type === 'punct' && prev.value === '*')
        || (prev.type === 'word' && (prev.value.toUpperCase() === 'INLINE' || handles.has(prev.value.toUpperCase())))
      )
      const suspiciousGap = next?.type === 'punct' && next.value !== '*'
        && (next.value.charCodeAt(0) < 0x20 || next.value.charCodeAt(0) > 0x7E)
      const keywordPosition = suspiciousGap
        || at === headSpan
        || (prev?.type === 'punct' && prev.value === '/')
        || syntaxMatchesAny(prev, SYNTAX_KEYWORD_LEADERS)
        || prevLooksPath
      if (!hasEquals && !valueLooksPath && !keywordPosition) continue
      const parsed = readPathValue(statement, valueAt)
      at = parsed.nextIndex - 1
    }
  }
  const assertSetTail = (tokens, start, allowBareOption = false) => {
    let at = start
    while (at < tokens.length) {
      const token = tokens[at]
      if (syntaxWordMatches(token, 'JOURNAL') || syntaxWordMatches(token, 'TLOOK')) {
        const next = tokens[at + 1]
        if (allowBareOption || !(next?.type === 'punct' && next.value === '=')) return
        throw new Error('语法里 SET 选项无法解析')
      }
      if (token.type === 'punct' && token.value === '/') {
        at += 1
        if (at >= tokens.length) return
        const name = tokens[at]
        if (name.type !== 'word') throw new Error('语法里 SET 选项无法解析')
        if (syntaxWordMatches(name, 'JOURNAL') || syntaxWordMatches(name, 'TLOOK')) return
        at += 1
        if (tokens[at]?.type === 'punct' && tokens[at].value === '=') at += 1
        if (at < tokens.length) {
          const value = tokens[at]
          if (value.type === 'punct' && value.value === '/') continue
          if (syntaxWordMatches(value, 'JOURNAL') || syntaxWordMatches(value, 'TLOOK')) return
          if (value.type === 'string') {
            at = readPathValue(tokens, at).nextIndex
            continue
          }
          at += 1
        }
        continue
      }
      if (allowBareOption && token.type === 'word' && tokens[at + 1]?.type === 'punct' && tokens[at + 1].value === '=') {
        at += 2
        if (at < tokens.length) {
          const value = tokens[at]
          if (syntaxWordMatches(value, 'JOURNAL') || syntaxWordMatches(value, 'TLOOK')) return
          if (value.type === 'string') {
            at = readPathValue(tokens, at).nextIndex
            continue
          }
          at += 1
        }
        continue
      }
      // PSPP rejects a bare WORD=value after JOURNAL NONE or its path; TLOOK
      // accepts some bare options, so only that branch keeps allowBareOption.
      throw new Error('语法里 SET 选项无法解析')
    }
  }
  const scanSetStatement = (tokens) => {
    for (let at = 0; at < tokens.length; at += 1) {
      const key = tokens[at]
      if (!syntaxWordMatches(key, 'JOURNAL') && !syntaxWordMatches(key, 'TLOOK')) continue
      const isTlook = syntaxWordMatches(key, 'TLOOK')
      let cursor = at + 1
      if (tokens[cursor]?.type === 'punct' && tokens[cursor].value === '=') cursor += 1
      if (cursor >= tokens.length) throw new Error(`语法里 SET ${key.value.toUpperCase()} 缺少参数`)
      const pathToken = (token) => token?.type === 'string'
        || (token?.type === 'word' && handles.has(token.value.toUpperCase()))
      if (isTlook) {
        const first = tokens[cursor]
        if (first.type === 'word' && first.value.toUpperCase() === 'NONE') {
          assertSetTail(tokens, cursor + 1, true)
          at = cursor
          continue
        }
        const parsed = readPathValue(tokens, cursor)
        assertSetTail(tokens, parsed.nextIndex, true)
        at = parsed.nextIndex - 1
        continue
      }
      const first = tokens[cursor]
      if (first.type === 'word' && first.value.toUpperCase() === 'NONE') {
        assertSetTail(tokens, cursor + 1)
        at = cursor
        continue
      }
      if (first.type === 'word' && ['ON', 'OFF', 'YES', 'NO'].includes(first.value.toUpperCase())) {
        cursor += 1
        if (cursor >= tokens.length) { at = cursor - 1; continue }
        const next = tokens[cursor]
        const nextIsOption = (next.type === 'punct' && next.value === '/')
          || syntaxWordMatches(next, 'JOURNAL')
          || syntaxWordMatches(next, 'TLOOK')
          || (next.type === 'word' && tokens[cursor + 1]?.type === 'punct' && tokens[cursor + 1].value === '=')
        if (nextIsOption) {
          assertSetTail(tokens, cursor)
          at = cursor - 1
          continue
        }
        if (!pathToken(next)) throw new Error('语法里 SET JOURNAL 的 ON/OFF 后文件名必须是字符串或已定义句柄')
        const parsed = readPathValue(tokens, cursor)
        assertSetTail(tokens, parsed.nextIndex)
        at = parsed.nextIndex - 1
        continue
      }
      if (pathToken(first)) {
        const parsed = readPathValue(tokens, cursor)
        assertSetTail(tokens, parsed.nextIndex)
        at = parsed.nextIndex - 1
        continue
      }
      throw new Error('语法里 SET JOURNAL 的文件名无法解析')
    }
  }
  const scanEofCalls = (statement) => {
    for (let at = 0; at < statement.length; at += 1) {
      const token = statement[at]
      if (token.type !== 'word' || token.value.toUpperCase() !== 'EOF') continue
      if (statement[at + 1]?.type !== 'punct' || statement[at + 1].value !== '(') continue
      let depth = 1
      let close = -1
      for (let cursor = at + 2; cursor < statement.length; cursor += 1) {
        const inner = statement[cursor]
        if (inner.type === 'punct' && inner.value === '(') depth += 1
        else if (inner.type === 'punct' && inner.value === ')') {
          depth -= 1
          if (depth === 0) { close = cursor; break }
        }
      }
      if (close === -1) throw new Error('语法里的 EOF(...) 没有闭合')
      const argument = statement.slice(at + 2, close)
      if (argument.length === 0) throw new Error('语法里的 EOF(...) 缺少文件名')
      const parsed = readPathValue(argument, 0)
      if (parsed.nextIndex !== argument.length) throw new Error('语法里的 EOF(...) 文件名无法解析')
      at = close
    }
  }

  const analyzeStatement = (statement) => {
    const head = statement[0]?.type === 'word' ? statement[0] : null
    if (head) {
      const blocked = SYNTAX_BLOCKED_COMMANDS.find(([name]) => syntaxWordMatches(head, name))
      if (blocked) throw new Error(`语法里不能使用 ${blocked[0]} 命令：${blocked[1]}`)
    }
    if (head && syntaxWordMatches(head, 'FILE') && statement[1] && syntaxWordMatches(statement[1], 'HANDLE')) {
      const handle = statement[2]?.type === 'word' ? statement[2].value.toUpperCase() : null
      for (let at = 3; at < statement.length; at += 1) {
        if (!syntaxWordMatches(statement[at], 'NAME')) continue
        let valueAt = at + 1
        if (statement[valueAt]?.type === 'punct' && statement[valueAt].value === '=') valueAt += 1
        const parsed = readPathValue(statement, valueAt)
        if (handle && !parsed.safe) handles.set(handle, parsed.value)
        at = parsed.nextIndex - 1
      }
      return
    }
    if (head && syntaxWordMatches(head, 'CLOSE')
      && statement[1] && syntaxWordMatches(statement[1], 'FILE')
      && statement[2] && syntaxWordMatches(statement[2], 'HANDLE')) {
      const handle = statement[3]
      if (!handle || handle.type !== 'word') throw new Error('语法里的 CLOSE FILE HANDLE 缺少句柄名')
      handles.delete(handle.value.toUpperCase())
      return
    }
    if (head && syntaxWordMatches(head, 'SET')) {
      scanSetStatement(statement.slice(1))
      return
    } else if (head && SYNTAX_FILE_COMMANDS.some((name) => syntaxWordMatches(head, name))) {
      let headSpan = 1
      if ((syntaxWordMatches(head, 'MATCH') || syntaxWordMatches(head, 'ADD'))
        && statement[1]?.type === 'word' && syntaxWordMatches(statement[1], 'FILES')) {
        const second = statement[1]
        const next = statement[2]
        const pathAfterSecond = Boolean(next) && (
          (next.type === 'punct' && (next.value === '=' || next.value === '*'))
          || next.type === 'string'
          || (next.type === 'word' && (next.value.toUpperCase() === 'INLINE' || handles.has(next.value.toUpperCase())))
        )
        if (!syntaxWordMatches(second, 'FILE') || !pathAfterSecond) headSpan = 2
      }
      let keywords = ['FILE', 'OUTFILE']
      if (syntaxWordMatches(head, 'APPLY')) keywords = ['FROM']
      else if (syntaxWordMatches(head, 'MATCH')) keywords = ['FILE', 'TABLE']
      else if (syntaxWordMatches(head, 'SAVE')) keywords = ['OUTFILE', 'METADATA']
      else if (syntaxWordMatches(head, 'AGGREGATE')) keywords = ['OUTFILE']
      else if (syntaxWordMatches(head, 'GET')
        || syntaxWordMatches(head, 'ADD')
        || syntaxWordMatches(head, 'UPDATE')
        || syntaxWordMatches(head, 'IMPORT')
        || syntaxWordMatches(head, 'DATA')
        || syntaxWordMatches(head, 'MGET')
        || syntaxWordMatches(head, 'READ')
        || syntaxWordMatches(head, 'SYSFILE')
        || syntaxWordMatches(head, 'REREAD')) keywords = ['FILE']
      else if (syntaxWordMatches(head, 'PRINT')
        || syntaxWordMatches(head, 'WRITE')
        || syntaxWordMatches(head, 'XSAVE')
        || syntaxWordMatches(head, 'XEXPORT')
        || syntaxWordMatches(head, 'EXPORT')
        || syntaxWordMatches(head, 'MSAVE')) keywords = ['OUTFILE']
      else if (syntaxWordMatches(head, 'MATRIX')) keywords = ['FILE', 'OUTFILE']
      scanAssignments(statement, keywords, headSpan, syntaxWordMatches(head, 'DATA'))
    }
  }
  const relevantHeads = [
    ...SYNTAX_BLOCKED_COMMANDS.map(([name]) => name),
    ...SYNTAX_FILE_COMMANDS,
    'CLOSE',
    'SET',
    'FILE',
  ]
  for (const statement of syntaxStatements(syntax)) {
    // PSPP reports a bad command line and still runs a fresh command on the next
    // line without waiting for a period. Analyze every line-start command inside
    // an unfinished statement too, or a leading junk line could hide it.
    for (let at = 0; at < statement.length; at += 1) {
      const token = statement[at]
      if (!token.lineStart || token.type !== 'word') continue
      if (!relevantHeads.some((name) => syntaxWordMatches(token, name))) continue
      analyzeStatement(statement.slice(at))
    }
    scanEofCalls(statement)
  }
}
