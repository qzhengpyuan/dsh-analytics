export const MAX_RELEASE_PAGES = 10
export const PLUGIN_TAG = /^v?(\d+\.\d+\.\d+)$/

const PLATFORM_SUFFIXES = new Set(['linux-x64', 'linux-arm64', 'win32-x64', 'darwin-arm64', 'darwin-x64'])
// 0.49.0 之前叫 dsh-analytics-<version>[-platform].tgz; newer releases add -pspp-.
const PLUGIN_ASSET = /^dsh-analytics(?:-pspp)?-(\d+\.\d+\.\d+)(?:-([a-z0-9-]+))?\.tgz$/

export function compareVersions(left, right) {
  const a = String(left ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = String(right ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference > 0 ? 1 : -1
  }
  return 0
}

export function classifyPluginAsset(name) {
  const match = PLUGIN_ASSET.exec(String(name ?? ''))
  if (!match) return null
  const [, version, suffix = null] = match
  if (!suffix) return { version, kind: 'legacy', suffix: null }
  if (suffix === 'portable') return { version, kind: 'portable', suffix }
  if (PLATFORM_SUFFIXES.has(suffix)) return { version, kind: 'platform', suffix }
  return { version, kind: 'unknown', suffix }
}

export function pluginVersionOf(release) {
  if (!release || release.draft || release.prerelease) return null
  const match = PLUGIN_TAG.exec(String(release.tag_name ?? ''))
  if (!match) return null
  const version = match[1]
  const assets = Array.isArray(release.assets) ? release.assets : []
  const installable = assets.some((asset) => {
    const info = classifyPluginAsset(asset?.name)
    return info !== null && info.version === version && (info.kind === 'platform' || info.kind === 'legacy')
  })
  return installable ? version : null
}

export function pickPluginRelease(releases) {
  if (!Array.isArray(releases)) return null
  let best = null
  let bestVersion = null
  for (const release of releases) {
    const version = pluginVersionOf(release)
    if (!version) continue
    if (best === null || compareVersions(version, bestVersion) > 0) {
      best = release
      bestVersion = version
    }
  }
  return best
}

// Platform tarballs carry that platform's engine; portable carries none and
// pre-0.32 plain tarballs are the only legacy fallback. Never treat portable as
// a legacy package just because its suffix is not platform-shaped.
export function pickTarball(candidates, platform = process.platform, arch = process.arch) {
  const wanted = `${platform}-${arch}`
  const described = candidates.map((asset) => ({ asset, info: classifyPluginAsset(asset?.name) }))
  const exact = described.find(({ info }) => info?.kind === 'platform' && info.suffix === wanted)
  if (exact) return exact.asset
  const legacy = described.filter(({ info }) => info?.kind === 'legacy')
  if (legacy.length > 0) return legacy[0].asset
  const have = described.map(({ asset, info }) => info?.suffix ?? (info ? '通用' : String(asset?.name ?? '未知'))).join('、')
  const fallback = wanted === 'linux-x64' || wanted === 'win32-x64'
    ? `可以装 npm 包 dsh-analytics-pspp（含 linux-x64 与 win32-x64 两套引擎）；或装 portable 包后运行 npm run engine:fetch 取本机引擎；或在本平台源码目录里跑 npm run pack（需要 engine/${wanted}）`
    : `可以装 portable 包后运行 npm run engine:fetch 取本机引擎（npm 包 dsh-analytics-pspp 只含 linux-x64 与 win32-x64 引擎）；或在本平台源码目录里跑 npm run pack（需要 engine/${wanted}）`
  throw new Error(`这个发布没有 ${wanted} 的包，只有 ${have}。引擎是按平台打包的：${fallback}。`)
}

export function nextLink(header) {
  if (!header) return null
  const match = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(String(header))
  return match ? match[1] : null
}
