import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { compare, createUpdateCheck, pickPluginRelease, repoFromPackageJson } from '../lib/update.js'
import { pickPluginRelease as installPickPluginRelease } from '../scripts/install.mjs'

const pluginRelease = (tag, extra = {}) => ({
  tag_name: tag,
  assets: [{ name: `dsh-analytics-pspp-${tag.replace(/^v/, '')}-linux-x64.tgz` }],
  ...extra,
})
const releaseList = (...releases) => ({ ok: true, status: 200, json: async () => releases })

let checks = 0
let failures = 0
const check = async (name, body) => {
  checks += 1
  try {
    await body()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`FAIL  ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

await check('versions compare part by part, not as strings', () => {
  // A string compare would call 0.9.0 newer (`9` > `5`); part by part it is older.
  assert.equal(compare('0.9.0', '0.56.0'), -1)
  assert.equal(compare('0.9.0', '0.8.0'), 1)
  assert.equal(compare('0.56.2', '0.56.2'), 0)
  assert.equal(compare('0.56.10', '0.56.9'), 1)
  assert.equal(compare('1.0', '0.99.99'), 1)
  assert.equal(compare('', '0.1.0'), -1, 'a missing version is older than anything')
})

await check('a newer tag is reported with its url and notes', async () => {
  const asked = []
  const check = createUpdateCheck({
    fetchImpl: async (url, options) => {
      asked.push([url, options.headers['user-agent']])
      return {
        ok: true,
        status: 200,
        json: async () => [pluginRelease('v0.57.0', { html_url: 'https://example/release', published_at: '2026-11-22T00:00:00Z', body: 'notes here' })],
      }
    },
    now: () => 1000,
  })
  const answer = await check('0.56.2')
  assert.equal(answer.latest, '0.57.0')
  assert.equal(answer.newer, true)
  assert.equal(answer.current, '0.56.2')
  assert.match(answer.url, /example\/release/)
  assert.equal(answer.notes, 'notes here')
  assert.equal(asked[0][1], 'dsh-analytics', 'the request identifies itself')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const repo = /github\.com[/:]([^/]+\/[^/.#]+)/.exec(pkg.repository.url)[1]
  assert.equal(asked[0][0], `https://api.github.com/repos/${repo}/releases?per_page=100`, 'the releases endpoint comes from package.json repository')
})

await check('engine-v releases and non-plugin tags are skipped when picking the latest plugin', async () => {
  const check = createUpdateCheck({
    fetchImpl: async () => releaseList(
      { tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz' }] },
      pluginRelease('v0.9.0'),
      pluginRelease('v0.57.0', { html_url: 'https://example/plugin' }),
      { tag_name: 'v9.9.9', assets: [{ name: 'engine-linux-x64.tgz' }] },
      pluginRelease('v0.58.0', { draft: true }),
      pluginRelease('v0.59.0', { prerelease: true }),
    ),
    now: () => 1,
  })
  const answer = await check('0.56.2')
  assert.equal(answer.latest, '0.57.0')
  assert.equal(answer.newer, true)
  assert.match(answer.url, /example\/plugin/)
})

await check('a release list without any plugin release is an error, not up to date', async () => {
  const check = createUpdateCheck({
    fetchImpl: async () => releaseList({ tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz' }] }),
    now: () => 1,
  })
  const answer = await check('0.56.2')
  assert.equal(answer.latest, null)
  assert.equal(answer.newer, false)
  assert.match(answer.error, /插件/)
})

await check('portable-only releases are skipped, and install/update share the same picker', () => {
  const fixtures = [
    [
      { tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz' }] },
      { tag_name: 'v1.2.4', assets: [{ name: 'dsh-analytics-pspp-1.2.4-portable.tgz' }] },
      pluginRelease('v1.2.3'),
      pluginRelease('v0.9.0'),
    ],
    [
      { tag_name: 'v1.2.4', assets: [{ name: 'dsh-analytics-pspp-1.2.4-portable.tgz' }] },
      { tag_name: 'v1.2.3', assets: [{ name: 'dsh-analytics-1.2.3.tgz' }] },
    ],
    [
      { tag_name: 'v0.33.1', assets: [{ name: 'dsh-analytics-0.33.1-win32-x64.tgz' }] },
    ],
    [
      { tag_name: 'v1.2.5', assets: [{ name: 'dsh-analytics-pspp-1.2.5.tgz' }] },
    ],
    [{ tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz' }] }],
  ]
  for (const releases of fixtures) {
    const fromUpdate = pickPluginRelease(releases)?.tag_name ?? null
    const fromInstall = installPickPluginRelease(releases)?.tag_name ?? null
    assert.equal(fromUpdate, fromInstall)
  }
  assert.equal(pickPluginRelease(fixtures[0]).tag_name, 'v1.2.3')
  assert.equal(pickPluginRelease(fixtures[1]).tag_name, 'v1.2.3', 'the real dsh-analytics-<version>.tgz legacy naming is installable')
  assert.equal(pickPluginRelease(fixtures[2]).tag_name, 'v0.33.1', 'pre-0.49 dsh-analytics-<version>-<platform>.tgz is recognized')
  assert.equal(pickPluginRelease(fixtures[3]).tag_name, 'v1.2.5')
  assert.equal(pickPluginRelease(fixtures[4]), null)
})

await check('release listing follows Link pagination until no next page', async () => {
  const asked = []
  const page2 = 'https://api.github.com/repos/qzhengpyuan/dsh-analytics/releases?per_page=100&page=2'
  const check = createUpdateCheck({
    fetchImpl: async (url) => {
      asked.push(url)
      if (url === page2) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => [pluginRelease('v1.2.3')] }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ link: `<${page2}>; rel="next"` }),
        json: async () => [{ tag_name: 'engine-v2', assets: [{ name: 'engine-linux-x64.tgz' }] }],
      }
    },
    now: () => 1,
  })
  const answer = await check('1.2.2')
  assert.equal(answer.latest, '1.2.3')
  assert.equal(answer.newer, true)
  assert.deepEqual(asked, ['https://api.github.com/repos/qzhengpyuan/dsh-analytics/releases?per_page=100', page2])
})

await check('a missing or non-GitHub repository falls back to the default repo', () => {
  const fallback = 'qzhengpyuan/dsh-analytics'
  assert.equal(repoFromPackageJson({}), fallback)
  assert.equal(repoFromPackageJson({ repository: { type: 'git' } }), fallback)
  assert.equal(repoFromPackageJson({ repository: 'https://gitlab.com/someone/else.git' }), fallback)
  assert.equal(repoFromPackageJson({ repository: { url: 'https://example.com/foo/bar' } }), fallback)
  for (const repository of [
    'https://github.com/qzhengpyuan/dsh-analytics',
    'https://github.com/qzhengpyuan/dsh-analytics.git',
    { url: 'git+https://github.com/qzhengpyuan/dsh-analytics.git' },
    'git+ssh://git@github.com/qzhengpyuan/dsh-analytics.git',
    'git@github.com:qzhengpyuan/dsh-analytics.git',
  ]) assert.equal(repoFromPackageJson({ repository }), 'qzhengpyuan/dsh-analytics')
})

await check('the same version is not newer, and no tag means the current one', async () => {
  const same = createUpdateCheck({ fetchImpl: async () => releaseList(pluginRelease('v0.56.2')), now: () => 1 })
  assert.equal((await same('0.56.2')).newer, false)
})

await check('answers are cached, and a failure is not', async () => {
  let calls = 0
  let clock = 0
  let fail = false
  const check = createUpdateCheck({
    fetchImpl: async () => {
      calls += 1
      if (fail) throw new Error('offline')
      return releaseList(pluginRelease('v0.57.0'))
    },
    now: () => clock,
  })
  assert.equal((await check('0.56.2')).cached, false)
  clock += 1000
  assert.equal((await check('0.56.2')).cached, true, 'within ten minutes the answer is reused')
  assert.equal(calls, 1)
  clock += 11 * 60 * 1000
  await check('0.56.2')
  assert.equal(calls, 2, 'after ten minutes it asks again')
  clock += 11 * 60 * 1000
  fail = true
  const broken = await check('0.56.2')
  assert.match(broken.error, /offline/)
  fail = false
  const retried = await check('0.56.2')
  assert.equal(retried.error, undefined, 'a failure is not cached: the next click tries again')
})

await check('a non-200 answer is a reported error, never "up to date"', async () => {
  const check = createUpdateCheck({ fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }), now: () => 1 })
  const answer = await check('0.56.2')
  assert.equal(answer.latest, null)
  assert.equal(answer.newer, false)
  assert.match(answer.error, /403/)
})

await check('concurrent asks share one request', async () => {
  let calls = 0
  const check = createUpdateCheck({
    fetchImpl: async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return releaseList(pluginRelease('v0.57.0'))
    },
    now: () => 1,
  })
  const answers = await Promise.all([check('0.56.2'), check('0.56.2'), check('0.56.2')])
  assert.equal(calls, 1, `one request, got ${calls}`)
  assert.deepEqual(answers.map((entry) => entry.latest), ['0.57.0', '0.57.0', '0.57.0'])
})

await check('a synchronous fetch failure does not wedge later checks', async () => {
  let calls = 0
  const check = createUpdateCheck({
    fetchImpl: () => {
      calls += 1
      throw new Error('sync boom')
    },
    now: () => 1,
  })
  const first = await check('0.56.2')
  assert.match(first.error, /sync boom/)
  const second = await check('0.56.2')
  assert.match(second.error, /sync boom/)
  assert.equal(calls, 2, `the retry must call fetch again, got ${calls}`)
})

if (failures > 0) console.log(`FAIL  update: ${failures} of ${checks} checks failed`)
else console.log(`update: ${checks} checks passed`)
