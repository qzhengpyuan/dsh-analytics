#!/usr/bin/env node
/**
 * Install the latest dsh-analytics release into a DSH profile.
 *
 *   node scripts/install.mjs                # 下载 + 校验 + 打印接下来要执行的两步
 *   node scripts/install.mjs --apply        # 真的装（会装包并改 profile 的 bundles）
 *   node scripts/install.mjs --apply web    # 目标 profile，默认 web
 *   node scripts/install.mjs --offline <tgz>  # 用本地 tgz，不联网
 *
 * 为什么不用 npm：`dsh-analytics` 这个名字在 npm 上已被 rainfun 的 FinOps 插件占用（0.4.0，
 * 2026-08-14 创建），换名字只会把文档拆成两份。分发渠道 = GitHub Release 的 .tgz。
 *
 * 仓库已公开（2026-11-18 起），无需 token；有 GITHUB_TOKEN / GH_TOKEN 或
 * $DSH_HOME/.credentials.yaml（默认 ~/.dsh/.credentials.yaml）的 refs.GITHUB_TOKEN 时会带上
 * （匿名限流时更稳，与 fetch-engine.mjs 同源）。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execCommandSync } from './command.mjs'
import { installCacheDir, resolveDshHome } from './dsh-home.mjs'
import { classifyPluginAsset, MAX_RELEASE_PAGES, nextLink, pickPluginRelease, pickTarball } from './releases.mjs'

export { installCacheDir, pickPluginRelease, pickTarball, resolveDshHome }

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
function repoFromPackage() {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  const match = url && /github\.com[/:]([^/]+\/[^/.#]+)/.exec(url)
  return match ? match[1] : null
}
const REPO = repoFromPackage()
if (!REPO) throw new Error('package.json 缺少 repository（github.com/owner/repo），无法定位 Release')
const argv = process.argv.slice(2)
const APPLY = argv.includes('--apply')
const offlineIndex = argv.indexOf('--offline')
let offline = null
if (offlineIndex >= 0) {
  const value = argv[offlineIndex + 1]
  if (!value || value.startsWith('--')) {
    console.error('--offline needs a value')
    process.exit(1)
  }
  offline = value
}
// `--offline <tgz>` takes a value, so that one positional must not be read as
// the profile name. With no --offline there is nothing to skip (index 0 used to
// be dropped unconditionally, which silently ignored `install.mjs web`).
const positional = argv.filter((arg, index) => !arg.startsWith('--') && !(offlineIndex >= 0 && index === offlineIndex + 1))

const dshHome = resolveDshHome()
const credentialsPath = join(dshHome, '.credentials.yaml')
/**
 * Which profile to install into.
 *
 * It used to be hard-coded to `web`, which is this machine's name for it and
 * not everyone's (the Windows desktop app calls its only profile `desktop`, so
 * the script wrote into a profile that did not exist). An explicit argument
 * still wins; otherwise a lone profile is used, and only when there is exactly
 * one — guessing among several is how you install into the wrong place.
 */
function pickProfile() {
  if (positional[0]) return positional[0]
  const profilesDir = join(dshHome, 'profiles')
  const found = existsSync(profilesDir)
    ? readdirSync(profilesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    : []
  if (found.length === 1) return found[0]
  if (found.length === 0) return 'web'
  throw new Error(`这个机器上有多个 profile（${found.join('、')}），请指明要装进哪一个：node scripts/install.mjs <profile> --apply`)
}

function token() {
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const value = process.env[name]
    if (value && value.trim()) return value.trim()
  }
  const store = credentialsPath
  if (!existsSync(store)) return null
  const text = readFileSync(store, 'utf8')
  const match = text.match(/^\s*GITHUB_TOKEN:\s*(\S+)\s*$/m)
  return match ? match[1].replace(/^['"]|['"]$/g, '') : null
}

const auth = token()
const headers = auth ? { Authorization: `Bearer ${auth}`, Accept: 'application/vnd.github+json' } : { Accept: 'application/vnd.github+json' }

const API_BASE = 'https://api.github.com'
const API_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 120_000

function timeoutSignal(ms) {
  return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
}

function requestUrl(path) {
  return /^https?:\/\//i.test(path) ? path : `${API_BASE}${path}`
}

function normalizeRequestError(error, url, timeoutMs) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return new Error(`GitHub 请求超时（${timeoutMs}ms）：${url}`)
  }
  return error
}

async function fetchUrl(url, options, timeoutMs) {
  try {
    return await fetch(url, { ...options, signal: timeoutSignal(timeoutMs) })
  } catch (error) {
    throw normalizeRequestError(error, url, timeoutMs)
  }
}

async function readBody(reader, url, timeoutMs) {
  try {
    return await reader()
  } catch (error) {
    throw normalizeRequestError(error, url, timeoutMs)
  }
}

async function responseDetail(response) {
  let message = ''
  try {
    const text = await response.text()
    if (text) {
      try {
        const data = JSON.parse(text)
        message = typeof data?.message === 'string' ? data.message : ''
      } catch {
        message = text.trim().slice(0, 200)
      }
    }
  } catch {
    // body unavailable: status and rate-limit headers still describe the failure
  }
  const remaining = response.headers?.get?.('x-ratelimit-remaining')
  const reset = response.headers?.get?.('x-ratelimit-reset')
  const retryAfter = response.headers?.get?.('retry-after')
  const rateLimited = response.status === 429 || remaining === '0'
  const parts = []
  if (message) parts.push(message)
  if (rateLimited) {
    const hints = []
    if (remaining) hints.push(`x-ratelimit-remaining=${remaining}`)
    if (reset) hints.push(`x-ratelimit-reset=${reset}`)
    if (retryAfter) hints.push(`retry-after=${retryAfter}`)
    parts.push(`限流${hints.length ? `（${hints.join('，')}）` : ''}`)
  } else if (response.status === 403) {
    parts.push('无权访问或限流')
  }
  return parts.join('；')
}

async function api(path) {
  const url = requestUrl(path)
  const response = await fetchUrl(url, { headers }, API_TIMEOUT_MS)
  if (response.status === 404) {
    throw new Error(auth
      ? `GitHub 上取不到 ${path}：检查 token 是否有该仓库/Release 的访问权（refs.GITHUB_TOKEN）`
      : `GitHub 上取不到 ${path}：仓库或 Release 不存在，或匿名请求被限流（可设 GITHUB_TOKEN 或 ${credentialsPath} 的 refs.GITHUB_TOKEN）`)
  }
  if (!response.ok) {
    const detail = await responseDetail(response)
    const hint = auth ? '' : `（可设 GITHUB_TOKEN 或 ${credentialsPath} 的 refs.GITHUB_TOKEN）`
    throw new Error(`GitHub API ${path} 返回 ${response.status}${detail ? `：${detail}` : ''}${hint}`)
  }
  return { data: await readBody(() => response.json(), url, API_TIMEOUT_MS), headers: response.headers }
}

async function listReleases() {
  let url = `${API_BASE}/repos/${REPO}/releases?per_page=100`
  const releases = []
  for (let page = 0; url && page < MAX_RELEASE_PAGES; page += 1) {
    const { data, headers: responseHeaders } = await api(url)
    if (!Array.isArray(data)) throw new Error('GitHub 返回的发布列表格式不对')
    releases.push(...data)
    url = nextLink(responseHeaders?.get?.('link') ?? '')
  }
  return releases
}

async function download(asset, target) {
  const url = `${API_BASE}/repos/${REPO}/releases/assets/${asset.id}`
  const response = await fetchUrl(url, { headers: { ...headers, Accept: 'application/octet-stream' } }, DOWNLOAD_TIMEOUT_MS)
  if (!response.ok) {
    const detail = await responseDetail(response)
    throw new Error(`下载 ${asset.name} 失败：HTTP ${response.status}${detail ? `（${detail}）` : ''}`)
  }
  const buffer = Buffer.from(await readBody(() => response.arrayBuffer(), url, DOWNLOAD_TIMEOUT_MS))
  writeFileSync(target, buffer)
  return buffer
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

let workDir = null

export function persistTarball(source, name, home = dshHome) {
  const dir = installCacheDir(home)
  mkdirSync(dir, { recursive: true })
  const target = join(dir, name)
  if (resolve(source) === resolve(target)) return target
  const partial = `${target}.${process.pid}.part`
  try {
    copyFileSync(source, partial)
    renameSync(partial, target)
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  }
  return target
}

async function main() {
  const PROFILE = pickProfile()
  const work = mkdtempSync(join(tmpdir(), 'dsh-analytics-pspp-install-'))
  workDir = work
  let tgz
  let version

  if (offline) {
    const source = resolve(offline)
    if (!existsSync(source)) throw new Error(`找不到 ${source}`)
    version = classifyPluginAsset(basename(source))?.version ?? 'unknown'
    console.log(`本地包：${source}（版本 ${version}）`)
    const digest = sha256(readFileSync(source))
    console.log(`sha256：${digest}`)
    tgz = persistTarball(source, basename(source))
    console.log(`已保存到缓存：${tgz}`)
  } else {
    const releases = await listReleases()
    const release = pickPluginRelease(releases)
    if (!release) throw new Error('GitHub 上没有挂着插件 tarball（dsh-analytics-pspp-<版本>[-<平台>].tgz 或旧名 dsh-analytics-<版本>[-<平台>].tgz）的 Release')
    version = release.tag_name.replace(/^v/, '')
    console.log(`最新插件发布：${release.tag_name}`)
    // Releases carry one tarball per platform (`-linux-x64`, `-win32-x64`, …) and
    // the older ones carried a single plain name. A missing build for this
    // machine is refused by pickTarball, which names the alternatives.
    const candidates = release.assets.filter((asset) => {
      const info = classifyPluginAsset(asset.name)
      return info !== null && info.version === version
    })
    if (candidates.length === 0) throw new Error(`${release.tag_name} 没有挂当前版本的插件 tarball（dsh-analytics-pspp-${version}*.tgz 或旧名 dsh-analytics-${version}*.tgz）；实际资产：${release.assets.map(a => a.name).join(', ') || '无'}`)
    const tarball = pickTarball(candidates, process.platform, process.arch)
    const workTgz = join(work, tarball.name)
    const buffer = await download(tarball, workTgz)
    const digest = sha256(buffer)
    const sums = release.assets.find(asset => asset.name === 'SHA256SUMS')
    if (sums) {
      const text = Buffer.from(await download(sums, join(work, 'SHA256SUMS'))).toString('utf8')
      const line = text.split('\n').find(row => row.trim().endsWith(` ${tarball.name}`))
      if (!line) throw new Error(`SHA256SUMS 里没有 ${tarball.name}`)
      const expected = line.split(/\s+/)[0]
      if (expected !== digest) throw new Error(`${tarball.name} 校验和不符：期望 ${expected}，实际 ${digest}`)
      console.log(`sha256：${digest}（与 SHA256SUMS 一致）`)
    } else {
      console.log(`sha256：${digest}（该发布没有 SHA256SUMS 资产，未能自动比对）`)
    }
    tgz = persistTarball(workTgz, tarball.name)
  }

  const profileJson = join(dshHome, 'profiles', PROFILE, 'package.json')
  console.log()
  console.log(`接下来，对 profile「${PROFILE}」：`)
  console.log(`  dsh plugin --profile ${PROFILE} add file:${tgz}`)
  console.log(`  并把 "dsh-analytics-pspp" 加进 ${profileJson} 的 dsh.profile.bundles`)

  if (!APPLY) {
    console.log()
    console.log('（干跑：什么都没改；加 --apply 才会执行上面两步）')
    return
  }

  execCommandSync('dsh', ['plugin', '--profile', PROFILE, 'add', `file:${tgz}`], { stdio: 'inherit' })

  if (!existsSync(profileJson)) throw new Error(`找不到 ${profileJson}`)
  const pkg = JSON.parse(readFileSync(profileJson, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes('dsh-analytics-pspp')) {
    copyFileSync(profileJson, `${profileJson}.before-dsh-analytics-pspp`)
    pkg.dsh.profile.bundles.push('dsh-analytics-pspp')
    writeFileSync(profileJson, `${JSON.stringify(pkg, null, 2)}\n`)
    console.log('已把 dsh-analytics-pspp 加进 dsh.profile.bundles')
  } else {
    console.log('dsh.profile.bundles 里已经有 dsh-analytics-pspp')
  }
  console.log()
  console.log('重载：设置 → 插件 → dsh-analytics-pspp 关一次再开（面板里已打开的数据集会清空）')
  console.log('检查：新建会话时预设选择器里应出现「统计分析」')
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main()
  .catch((error) => {
    console.error(`install failed: ${error.message}`)
    if (/fetch failed|ETIMEDOUT|ENOTFOUND|ECONNRESET/i.test(error.message)) {
      console.error('网络：访问 GitHub 需要代理时，先设 https_proxy 并加 NODE_USE_ENV_PROXY=1（Node 的 fetch 默认不读代理变量）')
    }
    process.exitCode = 1
  })
  .finally(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true })
  })
}
