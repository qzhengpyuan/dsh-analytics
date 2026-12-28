/**
 * "Is a newer release out" for the panel.
 *
 * The repository is public, so the unauthenticated API is enough; it allows 60
 * calls an hour, so an answer is cached for ten minutes and concurrent asks share
 * one request. Every failure is reported as a string instead of thrown: an
 * unreachable GitHub must not read as "you are up to date".
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_RELEASE_PAGES, nextLink, pickPluginRelease } from '../scripts/releases.mjs'

export { pickPluginRelease }

const FALLBACK_REPO = 'qzhengpyuan/dsh-analytics'

function repoFromPackage() {
  try {
    const root = dirname(dirname(fileURLToPath(import.meta.url)))
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return repoFromPackageJson(pkg)
  } catch {
    return FALLBACK_REPO
  }
}

export function repoFromPackageJson(pkg) {
  const url = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url
  const match = typeof url === 'string' && /github\.com[/:]([^/]+\/[^/.#]+)/.exec(url)
  return match ? match[1] : FALLBACK_REPO
}

const RELEASES = `https://api.github.com/repos/${repoFromPackage()}/releases?per_page=100`
const CACHE_MS = 10 * 60 * 1000

export function createUpdateCheck({ fetchImpl = globalThis.fetch, now = () => Date.now(), endpoint = RELEASES } = {}) {
  let cached = null
  let inflight = null

  return async function check(current) {
    if (cached && now() - cached.at < CACHE_MS) return { ...cached.value, cached: true }
    if (!inflight) {
      const run = async () => {
        try {
          if (typeof fetchImpl !== 'function') throw new Error('这个运行环境没有 fetch')
          const releases = []
          let url = endpoint
          for (let page = 0; url && page < MAX_RELEASE_PAGES; page += 1) {
            const response = await fetchImpl(url, {
              headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-analytics' },
              signal: typeof globalThis.AbortSignal?.timeout === 'function' ? globalThis.AbortSignal.timeout(5000) : undefined,
            })
            if (!response.ok) throw new Error(`GitHub 返回 ${response.status}`)
            const body = await response.json()
            if (!Array.isArray(body)) throw new Error('GitHub 返回的发布列表格式不对')
            releases.push(...body)
            url = nextLink(response.headers?.get?.('link') ?? '')
          }
          const release = pickPluginRelease(releases)
          if (!release) throw new Error('发布列表里没有带插件 tarball 的 Release')
          const latest = String(release.tag_name ?? '').replace(/^v/, '')
          return {
            current,
            latest,
            newer: compare(latest, current) > 0,
            url: String(release.html_url ?? ''),
            publishedAt: String(release.published_at ?? ''),
            notes: String(release.body ?? '').slice(0, 2000),
          }
        } catch (error) {
          return { current, latest: null, newer: false, error: String(error?.message ?? error) }
        }
      }
      inflight = Promise.resolve().then(run).finally(() => { inflight = null })
    }
    const value = await inflight
    // A failure is not cached: the next click should try again.
    if (!value.error) cached = { at: now(), value }
    return { ...value, cached: false }
  }
}

/** Numeric part-by-part compare of `a.b.c`, so 0.9.0 is newer than 0.56.0. */
export function compare(left, right) {
  const parse = (text) => String(text ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference > 0 ? 1 : -1
  }
  return 0
}
