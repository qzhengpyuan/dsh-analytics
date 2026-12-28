// Node cannot execFileSync a .cmd shim on Windows, so batch commands go
// through cmd.exe there. Quoting and batch escaping follow cross-spawn and
// Node's CVE-2024-24576 fixes; non-Windows keeps the direct call.
import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { win32 as pathWin32 } from 'node:path'

const META_CHARS = /([()\][!^"`<>&|;, *?])/g
const LINE_BREAK = /[\r\n]/
const BATCH_FILE = /\.(?:bat|cmd)$/i
const EXECUTABLE = /\.(?:com|exe)$/i
const TRAILING_DOTS_SPACES = /[.\s]+$/
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

function assertNoLineBreaks(value, what) {
  if (LINE_BREAK.test(value)) throw new TypeError(`${what} cannot contain line breaks when executed through cmd.exe`)
}

// %VAR% is expanded even inside double quotes or after ^ escaping; this empty
// slice of %cd% interrupts the expansion and needs /e:on.
function escapePercent(value) {
  return value.replace(/%/g, '%%cd:~,%')
}

function quoteArgument(value, escapedQuote) {
  let quoted = '"'
  let backslashes = 0
  for (const char of value) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') {
      quoted += '\\'.repeat(backslashes * 2) + escapedQuote
    } else {
      quoted += '\\'.repeat(backslashes) + char
    }
    backslashes = 0
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}

function batchArgument(argument) {
  const value = String(argument)
  assertNoLineBreaks(value, 'argument')
  // Batch shims forward args with %*, causing a second cmd parse; quotes stay
  // literal across both parses where ^ escapes would be consumed by the first.
  return escapePercent(quoteArgument(value, '""'))
}

function regularArgument(argument) {
  const value = String(argument)
  assertNoLineBreaks(value, 'argument')
  return escapePercent(quoteArgument(value, '\\"').replace(META_CHARS, '^$1'))
}

function defaultFileExists(candidate) {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function pathExtensions(env) {
  const raw = env?.PATHEXT ?? env?.Pathext ?? env?.pathext ?? DEFAULT_PATHEXT
  return String(raw).split(';').map((ext) => ext.trim()).filter(Boolean).map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
}

export function resolveWindowsCommand(command, env = process.env, fileExists = defaultFileExists) {
  const cleaned = String(command).replace(/"/g, '')
  const normalized = pathWin32.normalize(cleaned)
  const extensions = pathExtensions(env)
  const hasExtension = pathWin32.extname(normalized) !== ''
  // A Node install has both extensionless `npm` (sh shim) and `npm.cmd`; cmd.exe
  // and which only try PATHEXT for an extensionless name, so do not prefer the bare file.
  const names = hasExtension ? [normalized] : extensions.map((ext) => `${normalized}${ext}`)
  const candidates = []
  if (normalized.includes('\\') || normalized.includes('/') || normalized.includes(':')) {
    candidates.push(...names)
  } else {
    const rawPath = env?.PATH ?? env?.Path ?? env?.path ?? ''
    const directories = String(rawPath).split(';').map((entry) => entry.replace(/^"|"$/g, '').trim()).filter(Boolean)
    for (const directory of directories) {
      for (const name of names) candidates.push(pathWin32.join(directory, name))
    }
  }
  return candidates.find((candidate) => fileExists(candidate)) ?? normalized
}

export function commandInvocation(command, args = [], platform = process.platform, env = process.env, resolve = null) {
  if (platform !== 'win32') return { command, args: [...args], options: {} }
  const resolver = resolve ?? ((name) => resolveWindowsCommand(name, env))
  const resolved = String(resolver(String(command)))
  assertNoLineBreaks(resolved, 'command')
  if (EXECUTABLE.test(resolved)) return { command: resolved, args: [...args], options: {} }
  const isBatch = BATCH_FILE.test(resolved.replace(TRAILING_DOTS_SPACES, ''))
  const escapedArgs = args.map((arg) => (isBatch ? batchArgument(arg) : regularArgument(arg)))
  const line = [`"${escapePercent(resolved)}"`, ...escapedArgs].join(' ')
  const comspec = String(env?.ComSpec ?? env?.COMSPEC ?? env?.comspec ?? 'cmd.exe').replace(/^"|"$/g, '')
  return {
    command: comspec,
    args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${line}"`],
    options: { windowsVerbatimArguments: true },
  }
}

export function execCommandSync(command, args, options = {}, runtime = {}) {
  const platform = runtime.platform ?? process.platform
  const env = runtime.env ?? options.env ?? process.env
  const run = runtime.execFileSync ?? execFileSync
  const resolve = runtime.resolve ?? ((name) => resolveWindowsCommand(name, env))
  const invocation = commandInvocation(command, args, platform, env, resolve)
  return run(invocation.command, invocation.args, { ...options, ...invocation.options })
}
