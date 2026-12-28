/**
 * Client-bundle tests: the panel is plain JS loaded through the module loader,
 * so there is nothing to import — the bundle is evaluated against a fake loader
 * the way the host evaluates it, then the tab it registers is rendered in jsdom.
 *
 * The harness below does the same three things by hand: a loader, a context
 * with the services the plugin declares, and a real React root.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:3080/' })
const { window } = dom
globalThis.window = window
globalThis.document = window.document
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true })
globalThis.HTMLElement = window.HTMLElement
globalThis.MouseEvent = window.MouseEvent
globalThis.KeyboardEvent = window.KeyboardEvent
globalThis.localStorage = window.localStorage
window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} })

const React = await import('react')
const { createRoot } = await import('react-dom/client')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { act } = React

const REQUIRED = { react: React }

function loadBundle(file) {
  globalThis.__AP_TEST_HOOKS__ = {}
  let captured
  window.__ModuleLoader__ = { load(descriptor) { captured = descriptor } }
  window.fetch = async () => ({ ok: true, status: 200, text: async () => '{"ok":true,"state":{}}' })
  const source = readFileSync(file, 'utf8')
  new Function('window', 'module', 'exports', 'require', source)(
    window,
    { exports: {} },
    {},
    (name) => {
      if (name in REQUIRED) return REQUIRED[name]
      throw new Error(`unexpected require(${name})`)
    },
  )
  assert.ok(captured, 'the bundle never called __ModuleLoader__.load')
  return captured.factory((name) => {
    if (name in REQUIRED) return REQUIRED[name]
    throw new Error(`unexpected require(${name})`)
  })
}

const registered = { tabs: [], titles: [], settings: [], panels: [], main: [] }
function makeContext() {
  const rightService = {
    registerCloseHandler() { return () => {} },
  }
  const effects = []
  const services = {
    sidebarRightTabs: {
      register(definition) { registered.tabs.push(definition); return () => {} },
    },
    sidebarRight: rightService,
    slots: {
      inject(name, run) {
        assert.ok(
          ['sidebar.panellist', 'main', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'].includes(name),
          `unexpected slot: ${name}`,
        )
        run()
        return () => {}
      },
      register(definition, component) {
        if (definition.name === 'sidebar.right.pane.tab') {
          const tab = registered.tabs.find((entry) => entry.id === definition.key)
          assert.ok(tab, `tab body registered before its type: ${definition.key}`)
          tab.component = component
          tab.bodyDefinition = definition
          return () => {}
        }
        if (definition.name === 'sidebar.right.pane.tab.title') {
          registered.titles.push({ ...definition, component })
          return () => {}
        }
        const bucket = definition.name === 'sidebar.panellist' ? registered.panels
          : definition.name === 'main' ? registered.main
            : registered.settings
        bucket.push({ ...definition, component })
        return () => {}
      },
    },
    locale: { register() { return () => {} }, bind: () => (key) => key },
  }
  const ctx = {
    ...services,
    get: (name) => services[name],
    inject(deps, run) { run(ctx); return () => {} },
    effect(run) {
      const off = run()
      if (typeof off === 'function') effects.push(off)
      return () => { if (typeof off === 'function') off() }
    },
    on() { return () => {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  }
  Object.defineProperty(ctx, '__testEffects', { value: effects })
  return ctx
}

const plugin = loadBundle(join(root, 'client.js'))
assert.deepEqual(plugin.inject, ['slots'], 'the plugin must declare every service it reads')

const ctx = makeContext()
// A plugin body must survive a context whose services were not injected yet.
assert.doesNotThrow(() => plugin.apply({ ...ctx, slots: undefined, get: () => undefined, inject: undefined }), 'apply must not throw without the services')

plugin.apply(ctx)
assert.equal(registered.tabs.length, 1, 'exactly one tab is registered')
assert.equal(registered.tabs[0].id, 'dsh-analytics-pspp')
assert.equal(registered.tabs[0].kind, 'analytics')
assert.equal(registered.tabs[0].multiple, true, 'each open gets its own tab')
assert.equal(registered.tabs[0].keepMounted, true, 'switching tabs keeps the workbench state')
assert.deepEqual(registered.tabs[0].patterns, ['dsh-resource://file/**/*.{sav,por,sys,dta}{,\\?(**),#(**)}'])
assert.equal(typeof registered.tabs[0].canOpen, 'function')
assert.equal(registered.tabs[0].canOpen('dsh-resource://file/session/s1/data.sav'), true)
assert.equal(registered.tabs[0].canOpen('dsh-resource://file/session/s1/readme.md'), false)
assert.equal(registered.titles.length, 1, 'the tab chip reads the per-tab title')
assert.equal(registered.titles[0].key, 'dsh-analytics-pspp')
// The harness settings page is deliberately left alone: the knobs belong to
// the workbench's own 设置 menu, and a second copy in 设置 → 插件 meant two
// places to look for the same value.
assert.equal(registered.settings.length, 0, 'no page is added to the harness settings')

// The left column's global panel list is the entry a user actually looks for.
assert.equal(registered.panels.length, 1, 'one row in the left global panel list')
assert.equal(registered.panels[0].id, 'analytics')
assert.equal(registered.panels[0].order, 60)
assert.equal(registered.panels[0].label(), '统计分析', 'the left row is named plainly, without the panel suffix')
assert.equal(typeof registered.panels[0].component, 'function', 'the row draws an icon')
// The row sits next to outline glyphs from the harness' own set (16×16 box,
// fill="none", round caps, currentColor), so a filled blue badge read as a
// guest from another app. Assert the vocabulary, not the picture.
const rowIcon = registered.panels[0].component()
assert.equal(rowIcon.type, 'svg', 'the row icon is an svg element')
assert.equal(rowIcon.props.viewBox, '0 0 16 16', 'the row icon uses the harness 16-unit box')
assert.equal(rowIcon.props.fill, 'none', 'line art, not a filled badge')
assert.equal(rowIcon.props.stroke, 'currentColor', 'one asset serves the light and the dark theme')
assert.equal(rowIcon.props.strokeLinecap, 'round')
assert.equal(Number(rowIcon.props.strokeWidth) > 0, true, 'the stroke has a width')
assert.equal(registered.main.length, 1, 'one main-column page for the row to open')
assert.equal(registered.main[0].key, 'analytics', 'the row id and the main key must match')
assert.equal(typeof registered.main[0].component, 'function', 'the main-column page must render')

const container = window.document.getElementById('root')
const clientRoot = createRoot(container)
const props = {
  ctx,
  store: { getSnapshot: () => ({ state: null }), subscribeState: () => () => {}, reduce() {} },
  scope: { sessionId: 'session-test', cwd: '/tmp' },
  tab: { id: 'analytics', type: 'analytics', title: '统计分析', meta: {} },
  visible: true,
}
await act(async () => {
  clientRoot.render(React.createElement(registered.tabs[0].component, props))
  await new Promise((resolve) => setTimeout(resolve, 0))
})

const text = () => container.textContent.replace(/\s+/g, ' ')
assert.match(text(), /文件/, 'the menu bar renders')
assert.match(text(), /分析/, 'the analysis menu renders')
assert.match(text(), /设置/, 'the workbench carries its own 设置 menu')
assert.equal(container.querySelector('.ap-doctabs'), null, 'an empty workbench shows no document strip')

await act(async () => { clientRoot.unmount() })

// Official right-sidebar slots: the body receives the file resource address
// through useTabInfo(), keys a per-file workspace, and the title slot prefers
// the opener's params.title over the address basename.
{
  const titleFromAddress = registered.titles[0].component({
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://file/session/s1/%E6%95%B0%E6%8D%AE.sav', navigation: { params: {} } } }),
  })
  assert.equal(titleFromAddress, '数据.sav', 'the title slot decodes the resource basename')
  const titleFromParams = registered.titles[0].component({
    useTabInfo: () => ({ tab: { contentId: 'sidebar://analytics', navigation: { params: { title: '我的数据' } } } }),
  })
  assert.equal(titleFromParams, '我的数据', 'an explicit opener title wins')
  assert.equal(typeof registered.tabs[0].component, 'function', 'the resource tab body is registered')
}

// The harness settings page must stay free of a 统计分析 page: the knobs live
// in the panel's own menu now, and two copies of one value is how a user ends
// up editing the wrong one.
const bundleSource = readFileSync(join(root, 'client.js'), 'utf8')
assert.ok(!bundleSource.includes("inject('settings.section'"), 'no page is registered in the harness settings')
// A refused write leaves a mark in the status bar, because a toast that faded
// five seconds ago cannot answer "did somebody overwrite my data".
assert.match(bundleSource, /ap-status-conflicts/, 'the status bar can show a conflict count')
// The right panel's guide entry wears the same outline glyph as the left row.
const tabIcon = registered.tabs[0].guide[0].icon({ size: 16 })
assert.equal(tabIcon.props.viewBox, '0 0 16 16', 'the sidebar guide icon is 16-unit line art too')
assert.equal(tabIcon.props.fill, 'none')
assert.equal(tabIcon.props.stroke, 'currentColor')
// A refused write is a question, not a lost edit: the three answers and the
// force-retry they need must all be in the bundle.
assert.match(bundleSource, /覆盖：仍然写入我这次修改（会盖掉对方刚写的内容）/, 'the dialog offers to write anyway, and says what that costs')
assert.match(bundleSource, /重载：丢弃我的修改/, 'the dialog offers to drop the edit')
assert.match(bundleSource, /关闭（放弃这次修改）/, 'closing is the do-nothing exit, and the footer says so')
assert.match(bundleSource, /error\.retry = \(\) => apiRequest\(scope, path/, 'the force retry re-sends the same request')

const hooks = globalThis.__AP_TEST_HOOKS__

// 工具栏图标里的点是 <circle>。坐标曾经算成 NaN —— Chromium 把 cx/cy 判成非法
// 长度、点从来没画出来过，而 jsdom 不校验 SVG 数值，所以纯 jsdom 套件一直绿。
// 浏览器那一层由 test/e2e.mjs 兜；这一条让 unit job 也能立刻变红。
{
  const counts = { labels: 1, descriptives: 3, correlation: 3, regression: 3 }
  const dots = []
  for (const [name, wanted] of Object.entries(counts)) {
    const icon = hooks.apIcon(name)
    assert.equal(icon.type, 'svg', name + ' 图标不是 svg')
    const circles = (icon.props.children ?? []).filter((child) => child && child.type === 'circle')
    assert.equal(circles.length, wanted, name + ' 的点数是 ' + circles.length + '，应当是 ' + wanted)
    for (const circle of circles) {
      assert.equal(Number.isFinite(circle.props.cx), true, name + ' 的点 cx 是 ' + circle.props.cx)
      assert.equal(Number.isFinite(circle.props.cy), true, name + ' 的点 cy 是 ' + circle.props.cy)
    }
    dots.push(circles.map((circle) => [circle.props.cx, circle.props.cy]))
  }
  // 坐标就是图标表里写的那个点：换一种解析方式也要落在同一个位置。
  assert.deepEqual(dots[0], [[5.4, 5.6]], '标签图标的点坐标变了')
  assert.deepEqual(dots[1], [[2.2, 4.4], [2.2, 8], [2.2, 11.6]], '描述图标的三个点坐标变了')
}

// The file dialog is the one place the panel sees raw host paths. On Windows
// they are 'C:\data\x.sav' with backslashes and a drive letter; a '/' split
// made '.. 上级目录' reopen the same folder and built children like
// 'C:\data\x.sav/y.sav'.
assert.equal(hooks.pathDirname('C:\\psppdata\\中文目录\\保存.sav'), 'C:\\psppdata\\中文目录')
assert.equal(hooks.pathDirname('C:\\psppdata\\保存.sav'), 'C:\\psppdata')
assert.equal(hooks.pathDirname('C:\\'), 'C:\\', 'a drive root stays itself')
assert.equal(hooks.pathDirname('/tmp/SPSS数据文件/a.sav'), '/tmp/SPSS数据文件')
assert.equal(hooks.pathDirname('/a.sav'), '/', 'a file at the root has the root as parent')
assert.equal(hooks.pathJoin('C:\\psppdata\\中文目录', 'new.sav'), 'C:\\psppdata\\中文目录\\new.sav')
assert.equal(hooks.pathJoin('C:\\', 'a.sav'), 'C:\\a.sav', 'joining at a drive root keeps one separator')
assert.equal(hooks.pathJoin('/tmp/数据', 'a.sav'), '/tmp/数据/a.sav')

// Agent preset (0.47.0): the panel works without the 统计分析 preset, but the
// agent cannot see the pspp_* tools, so the panel says so. The only source is the host projection; anything it
// cannot answer is "unknown" and must change nothing.
assert.equal(hooks.sessionPreset({ sessions: { projectionValues: () => ({ agentPreset: 'analytics' }) } }, 's1'), 'analytics')
assert.equal(hooks.sessionPreset({ sessions: { projectionValues: () => ({}) } }, 's1'), null,
  'a projection without agentPreset is unknown')
assert.equal(hooks.sessionPreset({ sessions: { projectionValues: () => { throw new Error('x') } } }, 's1'), null,
  'a throwing service is unknown, not fatal')
assert.equal(hooks.sessionPreset({ sessions: { projectionValues: () => ({ agentPreset: '' }) } }, 's1'), null,
  'an empty preset id is unknown')
assert.equal(hooks.sessionPreset(undefined, 's1'), null, 'no ctx is unknown')
assert.equal(hooks.sessionPreset({}, 's1'), null, 'no ctx.sessions is unknown')
// Cordis refuses `ctx.sessions` for a plugin that did not inject it, so the
// real host is reached through `ctx.get('sessions')`; without this the banner
// would be dead code in the browser while every unit test still passed.
// The real client service has NO `projectionValues` of its own: the preset
// picker reads the list snapshot, so both shapes have to work.
assert.equal(
  hooks.sessionPreset({
    get: (name) => (name === 'sessions'
      ? { list: { getSnapshot: () => ({ ids: ['s1'], byId: { s1: { projectionValues: { agentPreset: 'other' } } } }) } }
      : undefined),
  }, 's1'),
  'other',
  'the unguarded ctx.get reader finds the projection through the list snapshot',
)
assert.equal(
  hooks.sessionPreset({
    get: () => ({ manager: { projectionValues: () => ({ agentPreset: 'analytics' }) } }),
  }, 's1'),
  'analytics',
  'the manager behind the service answers projectionValues(id) too',
)
assert.equal(
  hooks.sessionPreset({ get: () => ({ list: { getSnapshot: () => ({ byId: {} }) } }) }, 's1'),
  null,
  'a session the snapshot does not know yet is unknown, not fatal',
)
assert.equal(
  hooks.sessionPreset({
    get: () => undefined,
    sessions: { projectionValues: () => ({ agentPreset: 'analytics' }) },
  }, 's1'),
  'analytics',
  'a host that hands the service over still works',
)
assert.equal(
  hooks.sessionPreset({ get: () => ({ projectionValues: () => { throw new Error('boom') } }) }, 's1'),
  null,
  'a throwing projection service through ctx.get is unknown, not fatal',
)

const tabDefinition = registered.tabs[0]
assert.equal(typeof tabDefinition.guide[0].title, 'function')
assert.equal(tabDefinition.guide[0].title(), '统计分析')
assert.equal(tabDefinition.title('dsh-resource://file/session/s1/%E6%95%B0%E6%8D%AE.sav'), '数据.sav')

// The right-sidebar router ranks candidates by pattern length. dsh-better-sidebar
// claims every file with its 22-character `dsh-resource://file/**`, so the
// analytics type needs a longer whole-address pattern for data files to win.
// The host tests whole-address patterns with picomatch {nocase:true,dot:true}
// (dsh-client-ui-sidebar-right matcherFor). This model reproduces the syntax
// the plugin relies on: **, *, ?, braces, escaped \\? and the (**) extglob.
{
  function expandBraces(pattern) {
    const match = /\{([^{}]+)\}/.exec(pattern)
    if (!match) return [pattern]
    const before = pattern.slice(0, match.index)
    const after = pattern.slice(match.index + match[0].length)
    return match[1].split(',').flatMap((part) => expandBraces(before + part + after))
  }
  function globToRegExp(glob) {
    let out = ''
    const escapeLiteral = (char) => '\\^$.*+?()[]{}|'.includes(char) ? '\\' + char : char
    for (let index = 0; index < glob.length; index += 1) {
      const char = glob[index]
      if (char === '\\' && index + 1 < glob.length) {
        index += 1
        out += escapeLiteral(glob[index])
      } else if (char === '(' && glob.slice(index, index + 4) === '(**)') {
        out += '.*'
        index += 3
      } else if (char === '*') {
        if (glob[index + 1] === '*') {
          index += 1
          if (glob[index + 1] === '/') { index += 1; out += '(?:.*/)?' }
          else out += '.*'
        } else out += '[^/]*'
      } else if (char === '?') out += '[^/]'
      else out += escapeLiteral(char)
    }
    return new RegExp('^' + out + '$', 'i')
  }
  function hostPatternMatches(pattern, address) {
    const whole = pattern.includes(':')
    let candidate = address
    if (!whole) {
      try { candidate = new URL(address).pathname } catch { return false }
      candidate = candidate.slice(candidate.lastIndexOf('/') + 1)
    }
    return expandBraces(pattern).some((expanded) => globToRegExp(expanded).test(candidate))
  }
  function bestPatternLength(patterns, address) {
    let best = -1
    for (const pattern of patterns) {
      if (hostPatternMatches(pattern, address)) best = Math.max(best, pattern.length)
    }
    return best
  }
  const analyticsPatterns = registered.tabs[0].patterns
  const betterSidebarPatterns = ['dsh-resource://file/**']
  for (const pattern of analyticsPatterns) {
    assert.ok(pattern.length > betterSidebarPatterns[0].length, `analytics pattern must outrank better-sidebar: ${pattern}`)
  }
  const dataAddresses = [
    'dsh-resource://file/session/s1/data.sav',
    'dsh-resource://file/session/s1/nested/dir/%E7%AC%AC7%E9%A2%98_%E7%9B%B8%E5%85%B3%E4%B8%8E%E7%BA%BF%E6%80%A7%E5%9B%9E%E5%BD%92.SAV',
    'dsh-resource://file/absolute/home/me/~/nested/x.por',
    'dsh-resource://file/absolute/C:/Users/%E7%94%A8%E6%88%B7/Desktop/y.sys',
    'dsh-resource://file/session/s1/nested/z.dta',
    'dsh-resource://file/session/s1/data.sav?x=1',
    'dsh-resource://file/session/s1/data.sav#L1',
    'dsh-resource://file/session/s1/data.sav?path=a/b#L2',
    'dsh-resource://file/session/s1/data.SAV?x=1#L1',
  ]
  for (const address of dataAddresses) {
    const analytics = bestPatternLength(analyticsPatterns, address)
    const betterSidebar = bestPatternLength(betterSidebarPatterns, address)
    assert.ok(analytics > betterSidebar, `analytics must outrank better-sidebar for ${address} (${analytics} vs ${betterSidebar})`)
    assert.equal(tabDefinition.canOpen(address), true, `canOpen accepts ${address}`)
  }
  const nonDataAddresses = [
    'dsh-resource://file/session/s1/readme.md',
    'dsh-resource://file/session/s1/data.sav.bak',
    'dsh-resource://file/session/s1/data.sav/readme.md',
    'dsh-resource://file/session/s1/notes.txt',
    'dsh-resource://file/absolute/home/me/data.csv',
    'dsh-resource://other/session/s1/data.sav',
    'dsh-resource://file/session/s1/data.sav.bak?x=1',
    'dsh-resource://file/session/s1/data.sav/readme.md?x=1',
    'dsh-resource://file/session/s1/readme.md?x=1',
  ]
  for (const address of nonDataAddresses) {
    assert.equal(bestPatternLength(analyticsPatterns, address), -1, `analytics patterns must not match ${address}`)
    assert.equal(tabDefinition.canOpen(address), false, `canOpen rejects ${address}`)
  }
}

// A browser drop of a data file anywhere in the right sidebar opens an analytics
// tab, including over an open right-bar panel: the host has no OS-file-drop-to-tab
// path, so file drags are claimed in the capture phase before the panel's own
// onDrop, and the tab bar's onDragOver/onDrop cannot swallow it.
{
  const dropService = ctx.get('sidebarRight')
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const savedOpenResource = dropService.openResource
  const savedMounted = dropService.mounted
  const uploads = []
  const opened = []
  let uploadMode = 'ok'
  let uploadGate = null
  const dropPanelState = {
    id: 'session-drop', version: '1.2.3',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 }, locale: 'zh',
    signal: { id: 'session-drop', items: 0 },
  }
  window.fetch = async (url, options) => {
    const target = String(url)
    if (target.includes('api/upload')) {
      const body = JSON.parse(String(options?.body ?? '{}'))
      uploads.push(body)
      if (uploadGate) await uploadGate
      if (uploadMode === 'error' || (uploadMode === 'fail-bad' && body.name === 'bad.sav')) {
        return { ok: false, status: 500, text: async () => JSON.stringify({ ok: false, error: '磁盘已满' }) }
      }
      if (uploadMode === 'no-path') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { name: body.name } }) }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, result: { path: '/work/uploads/1234567890-' + body.name, name: body.name, bytes: 5 } }),
      }
    }
    if (target.includes('api/heartbeat')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, signal: dropPanelState.signal }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: dropPanelState, result: {} }) }
  }
  globalThis.fetch = window.fetch
  dropService.openResource = (address, options) => { opened.push({ address, options }) }
  let mountedSession = 'session-drop'
  dropService.mounted = { getSnapshot: () => mountedSession }

  const rightbar = window.document.createElement('div')
  rightbar.setAttribute('data-sidebar-right-session', 'session-drop')
  const zone = window.document.createElement('div')
  rightbar.appendChild(zone)
  const mid = window.document.createElement('div')
  const midZone = window.document.createElement('div')
  mid.appendChild(midZone)
  rightbar.appendChild(mid)
  let midSawDrop = 0
  let midSawDragOver = 0
  mid.addEventListener('dragover', (event) => { midSawDragOver += 1; event.preventDefault(); event.stopPropagation() })
  mid.addEventListener('drop', (event) => { midSawDrop += 1; event.preventDefault(); event.stopPropagation() })
  const apRoot = window.document.createElement('div')
  apRoot.className = 'ap-root'
  const apInner = window.document.createElement('div')
  apRoot.appendChild(apInner)
  rightbar.appendChild(apRoot)

  const panelOnly = window.document.createElement('div')
  panelOnly.setAttribute('data-sidebar-right-panel', 'push')
  const panelZone = window.document.createElement('div')
  panelOnly.appendChild(panelZone)
  const colOnly = window.document.createElement('div')
  colOnly.setAttribute('data-rightbar-col', '')
  const colZone = window.document.createElement('div')
  colOnly.appendChild(colZone)

  const anchor = window.document.createElement('a')
  anchor.href = '#target'
  const input = window.document.createElement('input')
  const editable = window.document.createElement('div')
  editable.setAttribute('contenteditable', 'true')
  const filesPage = window.document.createElement('div')
  filesPage.setAttribute('data-files-page', '')
  const filesPageInner = window.document.createElement('div')
  filesPage.appendChild(filesPageInner)
  const filesNavigator = window.document.createElement('div')
  filesNavigator.setAttribute('data-files-navigator', 'pane')
  const filesNavigatorInner = window.document.createElement('div')
  filesNavigator.appendChild(filesNavigatorInner)
  const sidebarFiles = window.document.createElement('div')
  sidebarFiles.setAttribute('data-sidebar-surface', 'files')
  const sidebarFilesInner = window.document.createElement('div')
  sidebarFiles.appendChild(sidebarFilesInner)
  rightbar.append(anchor, input, editable, filesPage, filesNavigator, sidebarFiles)

  const outside = window.document.createElement('div')
  const outsidePanel = window.document.createElement('div')
  outsidePanel.className = 'ap-root'
  const outsidePanelInner = window.document.createElement('div')
  outsidePanel.appendChild(outsidePanelInner)
  outside.appendChild(outsidePanel)
  window.document.body.append(rightbar, panelOnly, colOnly, outside)

  const makeFile = (name, text = 'hello') => ({
    name,
    async arrayBuffer() { return Uint8Array.from(Buffer.from(text)).buffer },
  })
  const dropEvent = (type, files, types = ['Files']) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    const transfer = { files, types, dropEffect: 'none', items: [] }
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    return { event, transfer }
  }
  const flush = () => new Promise((resolve) => setTimeout(resolve, 30))
  const toastText = () => window.document.querySelector('.ap-drop-toast')?.textContent ?? ''
  try {
    const provisional = dropEvent('dragover', [])
    zone.dispatchEvent(provisional.event)
    assert.equal(provisional.event.defaultPrevented, true, 'a real OS file drag over the right bar is accepted even with no files yet')
    assert.equal(provisional.transfer.dropEffect, 'copy', 'dragover promises a copy')

    const over = dropEvent('dragover', [makeFile('第7题_相关与线性回归.sav')])
    zone.dispatchEvent(over.event)
    assert.equal(over.event.defaultPrevented, true, 'dragover inside the right bar accepts a data file')
    assert.equal(over.transfer.dropEffect, 'copy', 'dragover sets dropEffect=copy')
    assert.equal(uploads.length, 0, 'dragover only advertises the drop')

    const txtOver = dropEvent('dragover', [makeFile('notes.txt')])
    zone.dispatchEvent(txtOver.event)
    assert.equal(txtOver.event.defaultPrevented, true, 'dragover does not promise extension filtering: any file drag is accepted')
    assert.equal(txtOver.transfer.dropEffect, 'copy', 'a non-data file drag still gets the copy cursor')
    assert.equal(uploads.length, 0)

    const textDragOver = dropEvent('dragover', [], ['text/plain'])
    zone.dispatchEvent(textDragOver.event)
    assert.equal(textDragOver.event.defaultPrevented, false, 'a text drag is not a file drag and is left alone')
    assert.equal(textDragOver.transfer.dropEffect, 'none')
    const emptyDragOver = dropEvent('dragover', [], [])
    zone.dispatchEvent(emptyDragOver.event)
    assert.equal(emptyDragOver.event.defaultPrevented, false, 'a drag with no types is left alone')

    const drop = dropEvent('drop', [makeFile('第7题_相关与线性回归.sav', 'hello')])
    midZone.dispatchEvent(drop.event)
    assert.equal(drop.event.defaultPrevented, true, 'drop inside the right bar is claimed')
    assert.equal(midSawDrop, 0, 'the claimed drop is stopped before an intermediate stopPropagation handler')
    await flush()
    assert.equal(uploads.length, 1, 'the dropped file was uploaded once')
    assert.equal(uploads[0].sessionId, 'session-drop', 'upload targets the right bar session')
    assert.equal(uploads[0].name, '第7题_相关与线性回归.sav')
    assert.equal(Buffer.from(uploads[0].data, 'base64').toString('utf8'), 'hello', 'the bytes travel through api/upload')
    assert.equal(opened.length, 1, 'the uploaded copy is opened in an analytics tab')
    assert.equal(opened[0].options?.kind, 'analytics', 'openResource names the analytics kind')
    assert.equal(opened[0].options?.params?.title, '第7题_相关与线性回归.sav')
    assert.match(opened[0].address, /^dsh-resource:\/\/file\/session\/session-drop\//, 'the tab uses a session file address')
    assert.equal(decodeURIComponent(opened[0].address).endsWith('1234567890-第7题_相关与线性回归.sav'), true, 'the opened address points at the uploaded copy')
    const toast = window.document.querySelector('.ap-drop-toast')
    assert.ok(toast, 'the drop leaves a visible notice')
    assert.match(toast.textContent, /已拖入 第7题_相关与线性回归\.sav/, 'the notice names the dropped file')

    const midDragOver = dropEvent('dragover', [])
    midZone.dispatchEvent(midDragOver.event)
    assert.equal(midDragOver.event.defaultPrevented, true, 'dragover under an intermediate stopPropagation handler is still claimed')
    assert.equal(midDragOver.transfer.dropEffect, 'copy')
    assert.equal(midSawDragOver, 0, 'the intermediate dragover handler never sees the claimed event')

    const txtDrop = dropEvent('drop', [makeFile('notes.txt')])
    zone.dispatchEvent(txtDrop.event)
    await flush()
    assert.equal(txtDrop.event.defaultPrevented, true, 'a non-data drop is prevented so the browser does not navigate')
    assert.equal(uploads.length, 1, 'a non-data file is not uploaded')
    assert.equal(opened.length, 1, 'a non-data file opens no tab')
    assert.match(toastText(), /只支持 \.sav \/ \.por \/ \.sys \/ \.dta 数据文件/, 'a non-data drop explains which files are accepted')

    const outsideDrop = dropEvent('drop', [makeFile('outside.sav')])
    outside.dispatchEvent(outsideDrop.event)
    await flush()
    assert.equal(outsideDrop.event.defaultPrevented, false, 'a drop outside the right bar is not intercepted')
    assert.equal(uploads.length, 1)
    const outsideOver = dropEvent('dragover', [makeFile('outside.sav')])
    outside.dispatchEvent(outsideOver.event)
    assert.equal(outsideOver.event.defaultPrevented, false)
    assert.equal(outsideOver.transfer.dropEffect, 'none')

    const leftPanelDrop = dropEvent('drop', [makeFile('left-panel.sav')])
    outsidePanelInner.dispatchEvent(leftPanelDrop.event)
    await flush()
    assert.equal(leftPanelDrop.event.defaultPrevented, false, 'a left standalone .ap-root panel keeps its own onDrop')
    assert.equal(uploads.length, 1)

    const panelDrop = dropEvent('drop', [makeFile('panel.sav')])
    apInner.dispatchEvent(panelDrop.event)
    await flush()
    assert.equal(panelDrop.event.defaultPrevented, true, 'a right-bar panel drop is claimed to open a new tab')
    assert.equal(uploads.length, 2, 'the drop uploads once')
    assert.equal(uploads[1].sessionId, 'session-drop')
    assert.equal(opened.length, 2, 'the open right-bar panel gets a new analytics tab')

    for (const [label, element] of [
      ['anchor', anchor],
      ['input', input],
      ['contenteditable', editable],
      ['data-files-page', filesPageInner],
      ['data-files-navigator', filesNavigatorInner],
      ['data-sidebar-surface="files"', sidebarFilesInner],
    ]) {
      const skipOver = dropEvent('dragover', [])
      element.dispatchEvent(skipOver.event)
      assert.equal(skipOver.event.defaultPrevented, false, label + ' inside the right bar is skipped on dragover')
      const skipDrop = dropEvent('drop', [makeFile('skip.sav')])
      element.dispatchEvent(skipDrop.event)
      await flush()
      assert.equal(skipDrop.event.defaultPrevented, false, label + ' inside the right bar is skipped on drop')
      assert.equal(uploads.length, 2, label + ' drop does not upload')
      assert.equal(opened.length, 2, label + ' drop opens no tab')
    }

    const upperDrop = dropEvent('drop', [makeFile('DATA.SAV')])
    zone.dispatchEvent(upperDrop.event)
    await flush()
    assert.equal(upperDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 3, 'an upper-case .SAV is accepted')
    assert.equal(opened.length, 3, 'an upper-case .SAV opens a tab')

    const multiDrop = dropEvent('drop', [makeFile('a.sav'), makeFile('b.por')])
    zone.dispatchEvent(multiDrop.event)
    await flush()
    assert.equal(multiDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 5, 'every data file in a multi-file drop is uploaded')
    assert.deepEqual(uploads.slice(3).map((item) => item.name), ['a.sav', 'b.por'], 'files are uploaded in order')
    assert.equal(opened.length, 5, 'every uploaded data file opens a tab')
    assert.deepEqual(opened.slice(3).map((item) => item.options?.params?.title), ['a.sav', 'b.por'])

    uploadMode = 'no-path'
    const noPathDrop = dropEvent('drop', [makeFile('nopath.sav')])
    zone.dispatchEvent(noPathDrop.event)
    await flush()
    assert.equal(noPathDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 6, 'the upload was attempted')
    assert.equal(opened.length, 5, 'an upload without a path opens no tab')
    assert.match(toastText(), /上传失败：上传没有返回文件路径/, 'a missing upload path shows a failure notice')

    uploadMode = 'error'
    const failedDrop = dropEvent('drop', [makeFile('fail.sav')])
    zone.dispatchEvent(failedDrop.event)
    await flush()
    assert.equal(failedDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 7)
    assert.equal(opened.length, 5, 'a failed upload opens no tab')
    assert.match(toastText(), /上传失败：磁盘已满/, 'an upload error shows the host message')
    uploadMode = 'ok'

    mountedSession = 'session-mounted'
    const panelOver = dropEvent('dragover', [])
    panelZone.dispatchEvent(panelOver.event)
    assert.equal(panelOver.event.defaultPrevented, true, 'data-sidebar-right-panel is a drop container')
    const panelContainerDrop = dropEvent('drop', [makeFile('container.sav')])
    panelZone.dispatchEvent(panelContainerDrop.event)
    await flush()
    assert.equal(panelContainerDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 8)
    assert.equal(uploads[7].sessionId, 'session-mounted', 'the mounted SnapshotStore supplies the session when the container has none')
    assert.equal(opened.length, 6)

    const colOver = dropEvent('dragover', [])
    colZone.dispatchEvent(colOver.event)
    assert.equal(colOver.event.defaultPrevented, true, 'data-rightbar-col is a drop container')
    const colDrop = dropEvent('drop', [makeFile('column.por')])
    colZone.dispatchEvent(colDrop.event)
    await flush()
    assert.equal(colDrop.event.defaultPrevented, true)
    assert.equal(uploads.length, 9)
    assert.equal(uploads[8].sessionId, 'session-mounted', 'the mounted fallback also serves data-rightbar-col')
    assert.equal(opened.length, 7)
    mountedSession = 'session-drop'

    const preventedDrop = dropEvent('drop', [makeFile('blocked.sav')])
    preventedDrop.event.preventDefault()
    zone.dispatchEvent(preventedDrop.event)
    await flush()
    assert.equal(uploads.length, 9, 'an already-prevented drop is left alone')
    assert.equal(opened.length, 7)
    assert.equal(preventedDrop.event.cancelBubble, false, 'an already-prevented drop is not stopped again')

    const mountedHost = window.document.createElement('div')
    rightbar.appendChild(mountedHost)
    const mountedRoot = createRoot(mountedHost)
    await act(async () => {
      mountedRoot.render(React.createElement(tabDefinition.component, {
        ...props,
        ctx,
        scope: { sessionId: 'session-drop', cwd: '/tmp' },
        tab: { id: 'analytics', type: 'analytics', title: '统计分析', meta: {} },
      }))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    const realPanel = mountedHost.querySelector('.ap-root')
    assert.ok(realPanel, 'a real analytics panel mounts inside the right bar')
    const panelInput = window.document.createElement('input')
    realPanel.appendChild(panelInput)
    await act(async () => {
      panelInput.dispatchEvent(dropEvent('dragenter', [makeFile('syntax.sps')]).event)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.equal(realPanel.querySelector('.ap-drop'), null, 'a drag over a skipped child of a right-bar panel does not arm the panel overlay')
    panelInput.remove()
    await act(async () => {
      realPanel.dispatchEvent(dropEvent('dragenter', [makeFile('syntax.sps')]).event)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.equal(realPanel.querySelector('.ap-drop'), null, 'the panel does not show its own drop overlay inside the right bar')
    const spsDrop = dropEvent('drop', [makeFile('syntax.sps')])
    await act(async () => {
      realPanel.dispatchEvent(spsDrop.event)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.equal(spsDrop.event.defaultPrevented, true, 'the right-bar handler still claims the .sps drop')
    assert.equal(uploads.length, 9, 'an .sps drop in the right bar is not uploaded as a dataset')
    assert.equal(realPanel.querySelector('.ap-drop'), null, 'the blue drop overlay does not stick after a rejected .sps drop')
    assert.match(toastText(), /只支持 \.sav \/ \.por \/ \.sys \/ \.dta 数据文件/)

    // F-06: a visible dialog blocks the right-bar drop; closing restores it;
    // a hidden keepMounted dialog does not block.
    const openSettingsDialog = async (label) => {
      const menu = [...mountedHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '设置')
      assert.ok(menu, 'the mounted right-bar panel has a 设置 menu')
      await act(async () => { menu.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
      const item = [...mountedHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === label)
      assert.ok(item, 'the 设置 menu offers ' + label)
      await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 40)) })
    }
    await openSettingsDialog('反馈…')
    const mask = mountedHost.querySelector('.ap-modal-mask')
    assert.ok(mask, 'the feedback dialog is mounted inside the right-bar panel')
    const uploadsAtModal = uploads.length
    const openedAtModal = opened.length
    const maskEnter = dropEvent('dragenter', [makeFile('behind.sav')])
    await act(async () => { mask.dispatchEvent(maskEnter.event); await new Promise((resolve) => setTimeout(resolve, 20)) })
    assert.equal(maskEnter.event.defaultPrevented, false, 'a file drag over a visible modal is not claimed by the panel')
    assert.equal(mountedHost.querySelector('.ap-drop'), null, 'the modal does not arm the panel overlay')
    const maskDrop = dropEvent('drop', [makeFile('behind.sav')])
    await act(async () => { mask.dispatchEvent(maskDrop.event); await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(maskDrop.event.defaultPrevented, false, 'a file drop on a visible modal is left to the host guard')
    assert.equal(uploads.length, uploadsAtModal, 'a modal blocks the right-bar upload')
    assert.equal(opened.length, openedAtModal, 'a modal opens no tab')
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    assert.equal(mountedHost.querySelector('.ap-modal-mask'), null, 'Escape closes the feedback dialog')
    const restoredDrop = dropEvent('drop', [makeFile('recovered.sav')])
    zone.dispatchEvent(restoredDrop.event)
    await flush()
    assert.equal(restoredDrop.event.defaultPrevented, true, 'the same drop is claimed again after closing the dialog')
    assert.equal(uploads.length, uploadsAtModal + 1, 'the drop uploads after closing the dialog')
    assert.equal(opened.length, openedAtModal + 1, 'the drop opens a tab after closing the dialog')
    await openSettingsDialog('关于本插件…')
    assert.ok(mountedHost.querySelector('.ap-modal-mask'), 'the about dialog is open')
    const uploadsAtHidden = uploads.length
    const openedAtHidden = opened.length
    mountedHost.hidden = true
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    const hiddenModalDrop = dropEvent('drop', [makeFile('while-hidden.sav')])
    zone.dispatchEvent(hiddenModalDrop.event)
    await flush()
    assert.equal(hiddenModalDrop.event.defaultPrevented, true, 'a hidden keepMounted dialog does not block a drop')
    assert.equal(uploads.length, uploadsAtHidden + 1, 'the drop uploads while the old dialog is hidden')
    assert.equal(opened.length, openedAtHidden + 1, 'the drop opens a tab while the old dialog is hidden')
    mountedHost.hidden = false
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    assert.equal(mountedHost.querySelector('.ap-modal-mask'), null, 'the restored dialog closes normally')
    await act(async () => { mountedRoot.unmount() })
    mountedHost.remove()

    const openResourceFn = dropService.openResource
    delete dropService.openResource
    const noServiceDrop = dropEvent('drop', [makeFile('no-service.sav')])
    zone.dispatchEvent(noServiceDrop.event)
    await flush()
    assert.equal(noServiceDrop.event.defaultPrevented, false, 'without sidebarRight the drop is not claimed')
    assert.equal(uploads.length, uploadsAtHidden + 1)
    dropService.openResource = openResourceFn

    // F-05: mixed drops and multi-file failures surface every outcome in one
    // summary; consecutive drops keep independent notices and timers.
    window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
    const uploadsBeforeMixed = uploads.length
    const openedBeforeMixed = opened.length
    const mixedDrop = dropEvent('drop', [makeFile('a.sav'), makeFile('notes.txt')])
    zone.dispatchEvent(mixedDrop.event)
    await flush()
    assert.equal(uploads.length, uploadsBeforeMixed + 1, 'only the data file of a mixed drop is uploaded')
    assert.equal(opened.length, openedBeforeMixed + 1, 'the data file opens a tab')
    assert.match(toastText(), /a\.sav/, 'the mixed summary names the imported file')
    assert.match(toastText(), /notes\.txt/, 'the mixed summary names the skipped file')
    assert.match(toastText(), /已跳过 notes\.txt/, 'the mixed summary says the file was skipped')
    assert.match(toastText(), /只支持 \.sav \/ \.por \/ \.sys \/ \.dta 数据文件/, 'the mixed summary keeps the supported-format hint')
    assert.equal(window.document.querySelectorAll('.ap-drop-toast').length, 1, 'a mixed drop leaves one combined notice and no empty toast')

    uploadMode = 'fail-bad'
    const uploadsBeforePartial = uploads.length
    const openedBeforePartial = opened.length
    const partialDrop = dropEvent('drop', [makeFile('bad.sav'), makeFile('good.sav')])
    zone.dispatchEvent(partialDrop.event)
    await flush()
    assert.equal(uploads.length, uploadsBeforePartial + 2, 'every data file is attempted')
    assert.equal(opened.length, openedBeforePartial + 1, 'the later file still opens after an earlier failure')
    assert.match(toastText(), /上传失败/, 'the summary shows the failure')
    assert.match(toastText(), /磁盘已满/, 'the failure carries the host message')
    assert.match(toastText(), /bad\.sav/, 'the failure names the failed file')
    assert.match(toastText(), /good\.sav/, 'the summary still names the opened file')
    uploadMode = 'ok'

    window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
    // L-01: a Files drag with no files claims the drop but leaves no empty notice.
    const uploadsBeforeEmpty = uploads.length
    const openedBeforeEmpty = opened.length
    const emptyFilesDrop = dropEvent('drop', [], ['Files'])
    zone.dispatchEvent(emptyFilesDrop.event)
    await flush()
    assert.equal(emptyFilesDrop.event.defaultPrevented, true, 'an empty Files drop is still claimed')
    assert.equal(uploads.length, uploadsBeforeEmpty, 'an empty Files drop uploads nothing')
    assert.equal(opened.length, openedBeforeEmpty, 'an empty Files drop opens no tab')
    assert.equal(window.document.querySelectorAll('.ap-drop-toast').length, 0, 'an empty Files drop leaves no empty notice')
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    let fakeTimerId = 900000
    const longTimers = new Map()
    globalThis.setTimeout = (fn, ms, ...rest) => {
      if (ms === 5000) {
        const id = fakeTimerId += 1
        longTimers.set(id, fn)
        return id
      }
      return realSetTimeout(fn, ms, ...rest)
    }
    globalThis.clearTimeout = (id) => {
      if (longTimers.has(id)) longTimers.delete(id)
      else realClearTimeout(id)
    }
    try {
      const dropOne = dropEvent('drop', [makeFile('one.sav')])
      zone.dispatchEvent(dropOne.event)
      await flush()
      const nodeOne = window.document.querySelector('.ap-drop-toast')
      assert.match(nodeOne?.textContent ?? '', /one\.sav/, 'the first drop names its own file')
      assert.equal((nodeOne?.textContent ?? '').includes('two.sav'), false, 'the first drop does not mention the next one')
      const dropTwo = dropEvent('drop', [makeFile('two.sav')])
      zone.dispatchEvent(dropTwo.event)
      await flush()
      const nodes = [...window.document.querySelectorAll('.ap-drop-toast')]
      assert.equal(nodes.length, 2, 'two consecutive drops keep independent notices')
      assert.match(nodes[0].textContent, /two\.sav/, 'the newest notice is shown first')
      assert.equal(nodes[0].textContent.includes('one.sav'), false, 'the newest notice does not inherit the old text')
      assert.match(nodes[1].textContent, /one\.sav/, 'the older notice keeps its own text')
      const firstEntry = [...longTimers.values()][0]
      assert.ok(firstEntry, 'the old toast registered its own timer')
      firstEntry()
      assert.equal(window.document.querySelectorAll('.ap-drop-toast').length, 1, 'the old timer removes only its own notice')
      assert.match(window.document.querySelector('.ap-drop-toast')?.textContent ?? '', /two\.sav/, 'the old timer leaves the newer notice in place')
    } finally {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
    }

    // L-02: stacked notices use the measured height of the notice below them.
    const toastProto = window.HTMLElement.prototype
    const originalGetRect = toastProto.getBoundingClientRect
    const hadOwnGetRect = Object.prototype.hasOwnProperty.call(toastProto, 'getBoundingClientRect')
    toastProto.getBoundingClientRect = function () {
      return { height: (this.textContent ?? '').includes('long-summary') ? 132 : 0 }
    }
    try {
      const olderDrop = dropEvent('drop', [makeFile('older.sav')])
      zone.dispatchEvent(olderDrop.event)
      await flush()
      const longDrop = dropEvent('drop', [makeFile('long-summary-name-with-many-details.sav')])
      zone.dispatchEvent(longDrop.event)
      await flush()
      const stacked = [...window.document.querySelectorAll('.ap-drop-toast')]
      assert.equal(stacked.length, 2, 'two notices are visible at once')
      assert.match(stacked[0].textContent, /long-summary/, 'the newest notice is the long one')
      assert.equal(parseFloat(stacked[0].style.bottom), 24, 'the newest notice sits at the base offset')
      assert.equal(parseFloat(stacked[1].style.bottom), 24 + 132 + 10, 'the older notice is lifted by the measured height of the newer one')
    } finally {
      if (hadOwnGetRect) toastProto.getBoundingClientRect = originalGetRect
      else delete toastProto.getBoundingClientRect
      window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
    }

    // F-04: a drop captures the session (and its cwd); a session switch during
    // the upload must not open the tab in the other session.
    ctx.sessions = {
      list: {
        getSnapshot: () => ({
          byId: {
            'session-drop': { cwd: '/work/drop-cwd' },
            'session-B': { cwd: '/work/b-cwd' },
            'session-other': { cwd: '/work/other-cwd' },
          },
        }),
      },
    }
    const otherHost = window.document.createElement('div')
    otherHost.hidden = true
    window.document.body.appendChild(otherHost)
    const otherRoot = createRoot(otherHost)
    await act(async () => {
      otherRoot.render(React.createElement(tabDefinition.component, {
        ...props, ctx, scope: { sessionId: 'session-other', cwd: '/work/other-cwd' }, tab: null,
      }))
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    let releaseSlow
    uploadGate = new Promise((resolve) => { releaseSlow = resolve })
    const uploadsBeforeSlow = uploads.length
    const openedBeforeSlow = opened.length
    const slowDrop = dropEvent('drop', [makeFile('slow.sav')])
    zone.dispatchEvent(slowDrop.event)
    await flush()
    assert.equal(uploads.length, uploadsBeforeSlow + 1, 'the slow upload started')
    assert.equal(uploads.at(-1).sessionId, 'session-drop', 'the upload targets the captured session')
    assert.equal(uploads.at(-1).cwd, '/work/drop-cwd', 'the upload carries the captured session cwd, not another hidden panel cwd')
    assert.equal(opened.length, openedBeforeSlow, 'the tab waits for the upload')
    mountedSession = 'session-B'
    releaseSlow()
    uploadGate = null
    await flush()
    assert.equal(opened.length, openedBeforeSlow, 'a switched session does not receive the old tab')
    assert.match(toastText(), /slow\.sav/, 'the notice names the uploaded file')
    assert.match(toastText(), /已上传保存，但未打开标签页/, 'the notice says the file was saved but not opened')
    assert.match(toastText(), /当前会话已切换/, 'the notice says the session changed')
    mountedSession = 'session-drop'
    const normalDrop = dropEvent('drop', [makeFile('normal.sav')])
    zone.dispatchEvent(normalDrop.event)
    await flush()
    assert.equal(opened.length, openedBeforeSlow + 1, 'the drop opens normally while still in the captured session')
    assert.match(decodeURIComponent(opened.at(-1).address), /normal\.sav$/, 'the opened tab points at the uploaded copy')
    mountedSession = ''
    const uploadsBeforeUnknown = uploads.length
    const openedBeforeUnknown = opened.length
    const unknownDrop = dropEvent('drop', [makeFile('unknown-session.sav')])
    zone.dispatchEvent(unknownDrop.event)
    await flush()
    assert.equal(uploads.length, uploadsBeforeUnknown + 1, 'an unconfirmed session still uploads to the captured session')
    assert.equal(uploads.at(-1).sessionId, 'session-drop', 'the upload keeps the captured session id')
    assert.equal(uploads.at(-1).cwd, '/work/drop-cwd', 'the upload keeps the captured cwd')
    assert.equal(opened.length, openedBeforeUnknown, 'an empty mounted snapshot does not open a tab in the captured session')
    assert.match(toastText(), /unknown-session\.sav/, 'the notice names the saved file')
    assert.match(toastText(), /已上传保存，但未打开标签页/, 'the notice says the file was saved but not opened')
    assert.match(toastText(), /无法确认当前会话/, 'the notice says the current session could not be confirmed')
    mountedSession = 'session-drop'
    const uploadsBeforeThrow = uploads.length
    const openedBeforeThrow = opened.length
    const realOpenResource = dropService.openResource
    dropService.openResource = () => { throw new Error('宿主 require 失败') }
    try {
      const throwDrop = dropEvent('drop', [makeFile('open-throws.sav')])
      zone.dispatchEvent(throwDrop.event)
      await flush()
      assert.equal(uploads.length, uploadsBeforeThrow + 1, 'the upload succeeded before openResource threw')
      assert.equal(opened.length, openedBeforeThrow, 'a throwing openResource opens no tab')
      assert.match(toastText(), /已上传保存，但未打开标签页/, 'a post-upload open error is saved, not an upload failure')
      assert.match(toastText(), /open-throws\.sav/, 'the notice names the file whose tab failed to open')
      assert.match(toastText(), /宿主 require 失败/, 'the open error reason is kept')
      assert.equal(/上传失败/.test(toastText()), false, 'a post-upload open error is not reported as an upload failure')
    } finally {
      dropService.openResource = realOpenResource
    }
    await act(async () => { otherRoot.unmount() })
    otherHost.remove()

    assert.ok(ctx.__testEffects.length >= 1, 'the drop listeners are installed through an effect')
    assert.ok(window.document.querySelectorAll('.ap-drop-toast').length > 0, 'active drop notices exist before dispose')
    const uploadsAtDispose = uploads.length
    const openedAtDispose = opened.length
    let releaseInflight
    uploadGate = new Promise((resolve) => { releaseInflight = resolve })
    const disposeSetTimeout = globalThis.setTimeout
    const disposeClearTimeout = globalThis.clearTimeout
    let disposeTimerId = 910000
    const disposeTimers = new Map()
    globalThis.setTimeout = (fn, ms, ...rest) => {
      if (ms === 5000) {
        const id = disposeTimerId += 1
        disposeTimers.set(id, fn)
        return id
      }
      return disposeSetTimeout(fn, ms, ...rest)
    }
    globalThis.clearTimeout = (id) => {
      if (disposeTimers.has(id)) disposeTimers.delete(id)
      else disposeClearTimeout(id)
    }
    try {
      const inflightDrop = dropEvent('drop', [makeFile('inflight.sav')])
      zone.dispatchEvent(inflightDrop.event)
      await flush()
      assert.equal(uploads.length, uploadsAtDispose + 1, 'the in-flight upload started before dispose')
      assert.ok(disposeTimers.size > 0, 'the in-flight notice registered a timer')
      for (const dispose of ctx.__testEffects.splice(0)) dispose()
      assert.equal(window.document.querySelectorAll('.ap-drop-toast').length, 0, 'dispose removes every active drop notice')
      assert.equal(disposeTimers.size, 0, 'dispose clears every active drop notice timer')
      releaseInflight()
      uploadGate = null
      await flush()
      assert.equal(opened.length, openedAtDispose, 'dispose stops an in-flight drop from opening a tab')
      assert.equal(window.document.querySelectorAll('.ap-drop-toast').length, 0, 'resolving after dispose does not recreate a notice')
      assert.equal(toastText(), '', 'no saved-copy notice is left after dispose')
    } finally {
      globalThis.setTimeout = disposeSetTimeout
      globalThis.clearTimeout = disposeClearTimeout
    }
    const disposedOver = dropEvent('dragover', [makeFile('gone.sav')])
    zone.dispatchEvent(disposedOver.event)
    assert.equal(disposedOver.event.defaultPrevented, false, 'dispose removes the capture dragover listener')
    const disposedDrop = dropEvent('drop', [makeFile('gone.sav')])
    zone.dispatchEvent(disposedDrop.event)
    await flush()
    assert.equal(disposedDrop.event.defaultPrevented, false, 'dispose removes the capture drop listener')
    assert.equal(uploads.length, uploadsAtDispose + 1, 'a drop after dispose is not uploaded')
    assert.equal(opened.length, openedAtDispose)
  } finally {
    if (savedOpenResource === undefined) delete dropService.openResource
    else dropService.openResource = savedOpenResource
    if (savedMounted === undefined) delete dropService.mounted
    else dropService.mounted = savedMounted
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
    rightbar.remove()
    panelOnly.remove()
    colOnly.remove()
    outside.remove()
    window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
  }
}

// The notice bar: present (and still a working panel) on another preset, absent
// under the right one, and dismissible for good.
const mountWithPreset = async (preset) => {
  const panelCtx = makeContext()
  // null stands for a host that cannot answer at all: no ctx.sessions.
  if (preset !== null) panelCtx.sessions = { projectionValues: () => ({ agentPreset: preset }) }
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(React.createElement(tabDefinition.component, { ...props, ctx: panelCtx }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return { host, root }
}

const otherPreset = await mountWithPreset('other')
const presetBar = otherPreset.host.querySelector('.ap-preset-bar')
assert.ok(presetBar, 'a session on another preset gets the notice bar, not a blank panel')
assert.match(presetBar.textContent, /统计分析/, 'the notice names the preset')
assert.match(presetBar.textContent, /pspp_\*/, 'and says what the agent loses')
assert.match(otherPreset.host.textContent, /分析/, 'the panel itself still renders')
await act(async () => { presetBar.querySelector('.ap-preset-bar-close').click() })
assert.equal(otherPreset.host.querySelector('.ap-preset-bar'), null, 'the dismiss button hides the bar')
assert.equal(window.localStorage.getItem('ap.hidePresetBanner'), '1', 'and remembers the choice')
await act(async () => { otherPreset.root.unmount() })
otherPreset.host.remove()
window.localStorage.removeItem('ap.hidePresetBanner')

const rightPreset = await mountWithPreset('analytics')
assert.equal(rightPreset.host.querySelector('.ap-preset-bar'), null, 'the right preset gets no notice')
await act(async () => { rightPreset.root.unmount() })
rightPreset.host.remove()

const unknownPreset = await mountWithPreset(null)
assert.equal(unknownPreset.host.querySelector('.ap-preset-bar'), null, 'an unknown preset (old host) says nothing')
await act(async () => { unknownPreset.root.unmount() })
unknownPreset.host.remove()
console.log('ok  the session preset drives the notice bar and the + menu availability')


// Table layout edits: three-line tables need a wider first column, a rewritten
// header and the note line under the table.
const edited = hooks.matrixHtml(
  [['', 'Mean', 'SD'], ['score', '14.05', '2.69']],
  'ap-tbl-three',
  { headers: ['变量', '均数', '标准差'], widths: [120, 0, 0], footnote: '注：数据以均数±标准差表示' },
)
assert.match(edited, /<colgroup><col style="width:120px"><col><col><\/colgroup>/, 'only the given column is pinned')
assert.match(edited, /<th>变量<\/th>/, 'the header wording is replaced')
assert.match(edited, /<td>14.05<\/td>/, 'the numbers are untouched')
assert.match(edited, /<tfoot><tr><td colspan="3" class="ap-footnote">注：/, 'the footnote spans the table')
assert.equal(hooks.matrixHtml([['', 'Mean']], '', null).includes('<colgroup>'), false, 'no edits means no colgroup')

// Value-label import: both shapes a user pastes, and the reversed column order.
const pasted = hooks.parseValueLabelLines("1,男\n2,女")
assert.deepEqual(pasted.labels, { 1: '男', 2: '女' })
assert.equal(pasted.problems.length, 0)
const reversed = hooks.parseValueLabelLines("男,1\n女,2")
assert.deepEqual(reversed.labels, { 1: '男', 2: '女' }, 'label,value order is recognised')
const fromSyntax = hooks.parseValueLabelLines("VALUE LABELS sex 1 '男' 2 '女'.")
assert.deepEqual(fromSyntax.labels, { 1: '男', 2: '女' })
assert.equal(hooks.parseValueLabelLines('garbage').problems.length, 1)

// Syntax completion: variables while typing an operand, commands by prefix.
const script = 'FREQUENCIES /VARIABLES=sc'
const candidates = hooks.completionCandidates(script, script.length, ['score', 'gender'])
assert.equal(candidates[0].name, 'score', 'the dataset variable comes first')
const command = hooks.completionCandidates('FREQ', 4, [])
assert.ok(command.some((item) => item.name === 'FREQUENCIES'), 'a command prefix completes to the command')
assert.deepEqual(hooks.completionCandidates('* comment sco', 12, ['score']), [], 'no completion inside a comment')
// A "/" starts a subcommand, "=" or "," starts an option keyword.
const subs = hooks.completionCandidates('FREQUENCIES /VA', 15, ['score'])
assert.ok(subs.length > 0 && subs.every((item) => item.kind === '子命令'), 'after a slash only subcommands are offered')
assert.ok(subs.some((item) => item.name === 'VARIABLES'), 'VARIABLES completes from a subcommand prefix')
const keys = hooks.completionCandidates('DESCRIPTIVES /STATISTICS=ME', 28, ['score'])
assert.ok(keys.length > 0 && keys.every((item) => item.kind === '选项'), 'after "=" only keywords are offered')
assert.ok(keys.some((item) => item.name === 'MEAN'), 'MEAN completes from a keyword prefix')


// Output outline summaries: the numbers a reader looks for first.
const anova = hooks.summarizeTable({
  matrix: [
    ['', 'Sum of Squares', 'df', 'Mean Square', 'F', 'Sig.'],
    ['Between Groups', '80.08', '2', '40.04', '139.28', '.000'],
    ['Within Groups', '6.04', '21', '.29', '', ''],
  ],
})
assert.equal(anova, 'F=139.28 · df=2 · p=.000', `summary of an ANOVA table: ${anova}`)
const descriptives = hooks.summarizeTable({
  matrix: [
    ['', 'N', 'Mean', 'Std. Deviation'],
    ['score', '60', '59.3450', '9.07276'],
  ],
})
assert.equal(descriptives, 'N=60 · 均值=59.3450 · SD=9.07276', `summary of a descriptives table: ${descriptives}`)
assert.equal(hooks.summarizeTable({ matrix: [['a', 'b'], ['1', '2']] }), '', 'a table without known headers gets no summary')
assert.equal(hooks.summarizeTable(undefined), '', 'a missing table gets no summary')


/** The variable view formats and parses missing codes in the bundle itself. */
const clientSource = readFileSync(join(root, 'client.js'), 'utf8')
const missingStart = clientSource.indexOf('    function missingToText')
const missingEnd = clientSource.indexOf('    function parseValueLabelLines')
assert.ok(missingStart > 0 && missingEnd > missingStart, 'the missing-value helpers are in the bundle')
const missingHelpers = new Function(
  clientSource.slice(missingStart, missingEnd) + '; return { missingToText, parseMissingInput }',
)()

// A THRU range used to show as [object Object] and blur without a keystroke
// cleared it (`Number("[object Object]")` is NaN, filtered out).
assert.equal(missingHelpers.missingToText([{ lo: 90, hi: 99 }, 999]), '90 THRU 99 999')
assert.equal(missingHelpers.missingToText([]), '')
const rangeText = missingHelpers.missingToText([{ lo: 90, hi: 99 }])
assert.deepEqual(missingHelpers.parseMissingInput(rangeText, 'numeric'), [{ lo: 90, hi: 99 }])
assert.deepEqual(missingHelpers.parseMissingInput('90 THRU 99, 999', 'numeric'), [{ lo: 90, hi: 99 }, 999])
assert.deepEqual(missingHelpers.parseMissingInput('1 2 3', 'numeric'), [1, 2, 3])
assert.deepEqual(missingHelpers.parseMissingInput("'a' 'b'", 'string'), ['a', 'b'])
// A string range keeps its shape: splitting it into two codes rewrote the
// field on blur.
const stringRange = [{ lo: 'AA', hi: 'ZZ', text: true }]
assert.equal(missingHelpers.missingToText(stringRange), 'AA THRU ZZ')
assert.deepEqual(missingHelpers.parseMissingInput('AA THRU ZZ', 'string'), [{ lo: 'AA', hi: 'ZZ', text: true }])
console.log('ok  missing-value field shows and parses THRU ranges')

console.log('ok  client bundle: tab + viewer registration, menu bar, empty strip hidden, handoff closes its tab, label import, completion, outline summary')

{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  let stateCalls = 0
  const state = {
    id: 'session-poll', version: '0.57.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 }, locale: 'zh',
    signal: { id: 'session-poll', items: 0 },
  }
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/state')) {
      stateCalls += 1
      if (stateCalls > 1) return new Promise(() => {})
      return answer({ ok: true, state })
    }
    if (target.includes('api/heartbeat')) return answer({ ok: true, signal: state.signal })
    if (target.includes('api/rows')) return answer({ ok: true, page: { rows: [], total: 0, offset: 0 } })
    return answer({ ok: true, state })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-poll', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 120))
  })
  assert.equal(stateCalls, 1, 'the initial refresh runs once and does not restart on re-render')
  await act(async () => { root.unmount() })
  host.remove()
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
}

{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const renderWithSaveError = async (lastSaveError) => {
    const state = {
      id: 'session-save-error', version: '0.57.0',
      engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: null, items: [], mrSets: [], splitBy: [],
      history: { undo: 0, redo: 0 }, locale: 'zh',
      signal: { id: 'session-save-error', items: 0 },
      lastSaveError,
    }
    window.fetch = async (url) => {
      const target = String(url)
      if (target.includes('api/heartbeat')) return answer({ ok: true, signal: state.signal })
      if (target.includes('api/rows')) return answer({ ok: true, page: { rows: [], total: 0, offset: 0 } })
      if (target.includes('api/update')) return answer({ ok: true, latest: '0.57.0', newer: false, url: '' })
      return answer({ ok: true, state })
    }
    globalThis.fetch = window.fetch
    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-save-error', cwd: '/tmp' }, tab: null }))
      await new Promise((resolve) => setTimeout(resolve, 120))
    })
    return { host, root }
  }
  const failed = await renderWithSaveError({ at: 1, where: 'outputs', file: '/tmp/sess/outputs.json', message: 'ENOSPC: no space left on device' })
  const banner = failed.host.querySelector('.ap-save-error')
  assert.ok(banner, 'a background save failure is shown on the panel')
  assert.equal(banner.getAttribute('role'), 'alert', 'the save failure is announced')
  assert.match(banner.textContent, /\/tmp\/sess\/outputs\.json/, 'the save failure names the path')
  assert.match(banner.textContent, /ENOSPC: no space left on device/, 'the save failure gives the reason')
  await act(async () => { failed.root.unmount() })
  failed.host.remove()
  const clean = await renderWithSaveError(null)
  assert.ok(!clean.host.querySelector('.ap-save-error'), 'no save failure banner without an error')
  await act(async () => { clean.root.unmount() })
  clean.host.remove()
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
}

// Right-clicking a cell in the data sheet opens the cell menu; the cell's
// variable name heads it, and a command that needs a variable is hidden when
// the cell has none. This broke silently once (the menu was never mounted), so
// it is asserted through the rendered DOM rather than the source.
{
  const apiCalls = []
  const sheetCtx = makeContext()
  const sheetRoot = createRoot(container)
  window.fetch = async (url, options) => {
    apiCalls.push(String(url))
    const body = options?.body ? JSON.parse(options.body) : null
    if (String(url).includes('api/state')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(globalThis.__sheetPayload ??= {
          ok: true,
          state: {
            id: 'session-test',
            engine: { source: 'bundled', bin: '/x/pspp' },
            cwd: '/tmp',
            dataset: {
              sourcePath: '/tmp/a.sav',
              caseCount: 3,
              dirty: false,
              temporary: false,
              name: 'a.sav',
              variables: [
                { name: 'score', label: '得分', position: 1, type: 'numeric', width: 8, decimals: 2, format: 'F8.2', measure: 'scale', alignment: 'right', missing: [], valueLabels: {} },
                { name: 'note', label: '', position: 2, type: 'string', width: 8, decimals: 0, format: 'A8', measure: 'nominal', alignment: 'left', missing: [], valueLabels: {} },
              ],
              history: { undo: 0, redo: 0 },
            },
            items: [{
              kind: 'table',
              id: 'run-1-0',
              runId: 1,
              title: 'ANOVA',
              table: { caption: 'ANOVA', matrix: [['', '平方和'], ['组间', '12.5']], html: '' },
              pairwise: { group: 'gender', variables: ['score'] },
              roc: { by: 'gender', variables: ['score'] },
            }, {
              // A chart is an output entry too; it has to offer the same
              // single-entry export, not just the batch one.
              kind: 'image',
              id: 'chart-1-0',
              runId: 1,
              title: 'score 的直方图',
              artifactUrl: '/analytics/api/artifact?runId=1&name=chart.svg',
              alt: 'score 的直方图',
            }],
            splitBy: ['gender'],
            weightBy: 'freq',
            filterBy: null,
            selectIf: null,
          },
        }),
      }
    }
    if (String(url).includes('api/rows')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, page: { rows: [[1, 'a'], [2, 'b'], [3, 'c']], total: 3, offset: 0 } }),
      }
    }
    // The export dialog opens a file browser, which lists a directory first.
    if (String(url).includes('api/dir')) {
      return {
        ok: true,
        status: 200,
        text: async () => {
          // Echo the requested path back: the browser lists a directory and
          // keeps the name the caller typed, so the test can assert on it.
          const asked = decodeURIComponent(String(url).split('path=')[1] ?? '')
          return JSON.stringify({ ok: true, path: asked || '/tmp', entries: [{ name: 'out.xlsx', dir: false, size: 0 }], pick: null })
        },
      }
    }
    if (String(url).includes('api/run')) globalThis.__lastRunBody = body
    if (String(url).includes('api/paste')) {
      globalThis.__lastPasteBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { addedCases: 0, addedVariables: 0 }, state: globalThis.__sheetPayload?.state ?? null }) }
    }
    if (String(url).includes('api/partial')) {
      if (body) globalThis.__lastPartialBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { matrix: [['变量对'], ['age × score']], notes: [] }, state: globalThis.__sheetPayload?.state ?? null }) }
    }
    if (String(url).includes('api/exportOffice')) {
      if (body) globalThis.__lastOfficeBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { path: '/tmp/out.xlsx', format: 'xlsx', bytes: 1234, tables: 1, images: 0 } }) }
    }
    if (String(url).includes('api/chart')) {
      if (body) globalThis.__lastChartBody = body
      // The real route answers with the whole state; the panel keeps polling,
      // so a null state here would tear the sheet down mid-test.
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: globalThis.__sheetPayload?.state ?? null }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: null, ...(body ? {} : {}) }) }
  }
  // The panel calls the bare global `fetch`, not `window.fetch`.
  globalThis.fetch = window.fetch
  await act(async () => {
    sheetRoot.render(React.createElement(registered.tabs[0].component, { ...props, ctx: sheetCtx }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const cell = container.querySelector('td[data-row="0"][data-column="0"]')
  assert.ok(cell, 'the data sheet renders a cell')
  await act(async () => {
    cell.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  const menu = () => container.querySelector('.ap-var-menu')
  assert.ok(menu(), 'right-clicking a cell opens the cell menu')
  const items = [...menu().querySelectorAll('.ap-var-item')].map((node) => node.textContent)
  assert.equal(menu().querySelector('.ap-menu-label').textContent, 'score · 第 1 行', 'the menu names the cell it came from')
  assert.ok(items.includes('复制这个值'), 'the copy command is offered')
  assert.ok(items.includes('清空这个格子'), 'the clear command is offered for a real variable')
  assert.ok(items.includes('删除第 1 个个案'), 'case commands are offered')
  assert.ok(items.includes('设为系统缺失值'), 'a numeric cell can be marked missing')
  await act(async () => {
    window.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  assert.equal(menu(), null, 'clicking outside closes the cell menu')

  // A run that came from the ANOVA dialog carries its variable and group, so
  // the result can offer the pairwise table without asking for them again.
  const outputTab = [...container.querySelectorAll('.ap-view-tab')].find((tab) => tab.textContent.includes('输出'))
  assert.ok(outputTab, 'the output view has a tab')
  await act(async () => {
    outputTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const pairwiseButton = [...container.querySelectorAll('.ap-tool')].find((button) => button.textContent === '两两比较')
  assert.ok(pairwiseButton, 'an ANOVA result offers a pairwise comparison button')

  // A logistic result carries its outcome and predictors; the head offers a ROC
  // curve pre-filled with them instead of asking for both variables again.
  const rocButton = [...container.querySelectorAll('.ap-tool')].find((button) => button.textContent === 'ROC 曲线…')
  assert.ok(rocButton, 'a logistic result offers a ROC curve button')
  await act(async () => {
    rocButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const rocDialog = [...container.querySelectorAll('.ap-modal')].find((node) => node.offsetParent !== null || node.textContent.includes('ROC 曲线'))
  assert.ok(rocDialog, 'clicking the button opens the ROC dialog')
  assert.match(rocDialog.textContent, /检验变量/, 'the ROC dialog is the one the spec declares')
  assert.match(rocDialog.textContent, /score|gender/, 'the ROC dialog arrives pre-filled from the model')

  // A picture can be bound to one output table at draw time. The dialog lists
  // the tables already in the output and sends the chosen id, which is what the
  // Word/Excel exporter uses instead of guessing from titles.
  const rocCancel = [...rocDialog.querySelectorAll('.ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    rocCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const graphicsButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '图形')
  assert.ok(graphicsButton, 'the menu bar has a graphics menu')
  await act(async () => {
    graphicsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const histogramItem = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '直方图…')
  assert.ok(histogramItem, 'the graphics menu offers a histogram')
  await act(async () => {
    histogramItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const chartDialog = [...container.querySelectorAll('.ap-modal')].filter((node) => String(node.className).includes('ap-modal')).at(-1)
  assert.ok(chartDialog, 'the histogram dialog opens')
  assert.match(chartDialog.textContent, /导出时图表归属/, 'the dialog asks which table the picture belongs to')
  const ownerSelect = [...chartDialog.querySelectorAll('select')]
    .find((node) => [...node.options].some((option) => option.value === 'run-1-0'))
  assert.ok(ownerSelect, 'the tables in the output are offered by id')
  assert.ok([...ownerSelect.options].some((option) => option.textContent === 'ANOVA'), 'the option is labelled with the table title')
  const scoreBox = [...chartDialog.querySelectorAll('.ap-dlg-var')].find((node) => node.textContent.trim().startsWith('score'))?.querySelector('input')
  assert.ok(scoreBox, 'the variable list offers score')
  await act(async () => {
    scoreBox.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(ownerSelect, 'run-1-0')
    ownerSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const chartOk = [...chartDialog.querySelectorAll('.ap-tool')].find((button) => button.textContent === '确定')
  await act(async () => {
    chartOk.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(globalThis.__lastChartBody?.options?.tableId, 'run-1-0', 'the chosen table id travels with the chart request')

  // The choice is remembered: drawing a second picture for the same table
  // should not ask the same question again.
  assert.equal(window.localStorage.getItem('ap.chartTarget'), 'run-1-0', 'the chosen table id is remembered')
  await act(async () => {
    graphicsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const histogramAgain = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '直方图…')
  await act(async () => {
    histogramAgain.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const secondDialog = [...container.querySelectorAll('.ap-modal')].filter((node) => String(node.className).includes('ap-modal')).at(-1)
  const rememberedSelect = [...secondDialog.querySelectorAll('select')]
    .find((node) => [...node.options].some((option) => option.value === 'run-1-0'))
  assert.equal(rememberedSelect?.value, 'run-1-0', 'the remembered table is preselected')
  const secondCancel = [...secondDialog.querySelectorAll('.ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    secondCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // The Excel writer can be asked for plain numbers; the dialog has to expose
  // that, and the flag has to reach the route.
  const fileButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '文件')
  await act(async () => {
    fileButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const excelItem = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '导出输出为 Excel（.xlsx）…')
  assert.ok(excelItem, 'the file menu offers an Excel export')
  await act(async () => {
    excelItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const exportDialog = [...container.querySelectorAll('.ap-modal')].filter((node) => String(node.className).includes('ap-modal')).at(-1)
  assert.match(exportDialog.textContent, /写入 Excel 公式/, 'the export dialog offers the formula switch')
  const formulaBox = [...exportDialog.querySelectorAll('input[type=checkbox]')]
    .find((box) => box.parentElement?.textContent?.includes('写入 Excel 公式'))
  assert.equal(formulaBox?.checked, true, 'formulas are on by default')
  // The raw-data sheet is opt-in, so a report of sensitive cases never grows an
  // extra copy of the data unless the exporter asked for it.
  assert.match(exportDialog.textContent, /附带原始数据页/, 'the export dialog offers the raw data sheet')
  const dataBox = [...exportDialog.querySelectorAll('input[type=checkbox]')]
    .find((box) => box.parentElement?.textContent?.includes('附带原始数据页'))
  assert.equal(dataBox?.checked, false, 'the data sheet starts off')
  const exportCancel = [...exportDialog.querySelectorAll('.ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    exportCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // A single table can go straight to a file, which is the SPSS "export the
  // selected output" habit without a scope dropdown first.
  const singleButton = [...container.querySelectorAll('.ap-item .ap-tool')].find((button) => button.textContent === '单独导出…')
  assert.ok(singleButton, 'every table offers a one-table export')
  const chartItem = [...container.querySelectorAll('.ap-item')]
    .find((node) => node.getAttribute('data-item-id') === 'chart-1-0')
  assert.ok(chartItem, 'the mock output has a chart entry')
  const chartExport = [...chartItem.querySelectorAll('.ap-tool')]
    .find((button) => button.textContent === '单独导出…')
  assert.ok(chartExport, 'a chart offers the same single-entry export as a table')
  let singleBody = null
  await act(async () => {
    singleButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const singleDialog = [...container.querySelectorAll('.ap-modal')].filter((node) => String(node.className).includes('ap-modal')).at(-1)
    const singleInputValue = singleDialog.querySelector('input')?.value ?? ''
  assert.match(singleInputValue, /\.xlsx$/, 'the path is prefilled with an .xlsx name')
  const singleInput = singleDialog.querySelector('input')
  assert.match(singleDialog.textContent, /只导出/, 'the dialog says which table it will write')

  const singleOk = [...singleDialog.querySelectorAll('.ap-tool')].find((button) => button.textContent === '选择路径')
  await act(async () => {
    singleOk.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  singleBody = globalThis.__lastOfficeBody
  assert.ok(Array.isArray(singleBody?.items) && singleBody.items.length === 1, 'only that table travels with the request')

  // Partial correlation is computed by the plugin (PSPP has no PARTIAL CORR),
  // so its menu entry must open a dialog rather than a "not supported" notice.
  const analysisButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '分析')
  await act(async () => {
    analysisButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const partialEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent.startsWith('偏相关'))
  assert.ok(partialEntry, 'the analysis menu offers a partial correlation entry')
  assert.ok(!partialEntry.disabled, 'it is enabled whenever a dataset is open')
  await act(async () => {
    partialEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const partialDialog = [...container.querySelectorAll('.ap-modal')].find((node) => /偏相关/.test(node.textContent))
  assert.ok(partialDialog, 'clicking it opens the partial correlation dialog')
  assert.match(partialDialog.textContent, /分析变量/, 'the dialog names the analysis variables box')
  assert.match(partialDialog.textContent, /控制变量/, 'the dialog names the control box')
  // With fewer than two numeric variables the run button stays disabled, which
  // is the guard the dialog is built around (the request itself is covered by
  // test/routes.mjs, which has a dataset with two numeric variables).
  const partialChips = [...partialDialog.querySelectorAll('.ap-dlg-left .ap-chip')]
  assert.ok(partialChips.length >= 1, 'the numeric variables are offered as chips')
  const partialOk = [...partialDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '确定')
  assert.ok(partialOk, 'the dialog has an OK button')
  assert.equal(partialOk.disabled, partialChips.length < 2, 'two variables are needed before it can run')
  const partialCancel = [...partialDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    partialCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // Transposing silently throws away every string column in PSPP, so the panel
  // has to stop and ask before it sends the request at all.
  const dataButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '数据')
  await act(async () => {
    dataButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const flipEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '转置')
  assert.ok(flipEntry, 'the data menu offers transpose')
  await act(async () => {
    flipEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const flipDialog = [...container.querySelectorAll('.ap-modal')].find((node) => /转置数据/.test(node.textContent))
  assert.ok(flipDialog, 'a dataset with string columns opens the transpose confirmation')
  assert.match(flipDialog.textContent, /note/, 'the dialog names the string columns it would lose')
  const flipOk = [...flipDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '仍然转置')
  assert.ok(flipOk && flipOk.disabled === true, 'transposing stays blocked until the loss is acknowledged')
  const flipBox = [...flipDialog.querySelectorAll('input[type=checkbox]')][0]
  await act(async () => {
    flipBox.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const flipOkAfter = [...flipDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '仍然转置')
  assert.equal(flipOkAfter.disabled, false, 'acknowledging the loss enables the button')
  const flipCancel = [...flipDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    flipCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // 数据 → 重构: PSPP 2.1.3 has neither CASESTOVARS nor VARSTOCASES, so both
  // entries must open a dialog that collects the boxes the plugin needs rather
  // than pasting a program PSPP would reject.
  await act(async () => {
    dataButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const restructureEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '个案转变量…')
  assert.ok(restructureEntry, 'the data menu offers cases to variables')
  await act(async () => {
    restructureEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const caseDialog = [...container.querySelectorAll('.ap-modal')].find((node) => /个案转变量/.test(node.textContent))
  assert.ok(caseDialog, 'clicking it opens the pivot dialog')
  assert.match(caseDialog.textContent, /标识变量/, 'the dialog asks for the identifier boxes')
  assert.match(caseDialog.textContent, /索引变量/, 'and for the index variable whose values become columns')
  assert.match(caseDialog.textContent, /要展开的变量/, 'and for the variables to spread')
  const caseHelp = [...caseDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '帮助')
  assert.ok(caseHelp, 'the pivot dialog keeps the 帮助 button')
  await act(async () => {
    caseHelp.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.match(caseDialog.textContent, /先把左边必填的变量选上/, 'the help panel explains what is missing before it can run')
  const caseOk = [...caseDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '确定')
  assert.equal(caseOk.disabled, true, 'the pivot cannot run before an index and a variable are chosen')
  const caseCancel = [...caseDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    caseCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  await act(async () => {
    dataButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const stackEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '变量转个案…')
  assert.ok(stackEntry, 'the data menu offers variables to cases')
  await act(async () => {
    stackEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const stackDialog = [...container.querySelectorAll('.ap-modal')].find((node) => /变量转个案/.test(node.textContent))
  assert.ok(stackDialog, 'the inverse pivot opens its own dialog')
  assert.match(stackDialog.textContent, /要堆叠的变量/, 'it names the stack box')
  assert.match(stackDialog.textContent, /索引列名/, 'and the index column name')
  const stackCancel = [...stackDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    stackCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // 编辑 has the clipboard entries SPSS has, and 转到变量 opens a picker instead
  // of doing nothing (the grid keeps its own selection, so the menu routes
  // through a command table the grid publishes).
  const editButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '编辑')
  await act(async () => {
    editButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const editLabels = [...container.querySelectorAll('.ap-menu-pop button')].map((button) => button.textContent)
  // menuLabel renders the key hint as its own span, so textContent is
  // "剪切Ctrl+X" rather than "剪切（Ctrl+X）".
  for (const wanted of ['剪切', '复制', '粘贴', '清除', '粘贴变量…', '转到个案…', '转到变量…']) {
    assert.ok(editLabels.some((label) => label.startsWith(wanted)), `the edit menu offers ${wanted}`)
  }
  const gotoVariable = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent === '转到变量…')
  await act(async () => {
    gotoVariable.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const gotoDialog = [...container.querySelectorAll('.ap-modal')].find((node) => /转到变量/.test(node.textContent))
  assert.ok(gotoDialog, '转到变量 opens a picker')
  assert.ok(gotoDialog.querySelector('datalist#ap-goto-variables'), 'the picker lists every variable it knows')
  const gotoCancel = [...gotoDialog.querySelectorAll('.ap-modal-foot .ap-tool')].find((button) => button.textContent === '取消')
  await act(async () => {
    gotoCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // 视图 → 网格线 / 工具栏 are display toggles with a check mark that survives
  // reopening the menu.
  // The grid only exists on the data view; an earlier case left the panel on
  // another tab, so switch back before asserting on the rendering.
  const dataTab = [...container.querySelectorAll('.ap-view-tab')].find((tab) => tab.textContent === '数据视图')
  if (dataTab) {
    await act(async () => {
      dataTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }
  const viewButton = [...container.querySelectorAll('.ap-menu-button')].find((button) => button.textContent === '视图')
  await act(async () => {
    viewButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const gridEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent.trim() === '✓ 网格线')
  assert.ok(gridEntry, 'the view menu shows gridlines as on')
  assert.ok([...container.querySelectorAll('.ap-menu-pop button')].some((button) => button.textContent.trim() === '✓ 工具栏'), 'and the toolbar as on')
  await act(async () => {
    gridEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.ok(container.querySelector('.ap-grid.ap-nogrid'), 'turning gridlines off drops the ruling but keeps the table')
  await act(async () => {
    viewButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  // The grid publishes its command table once at mount, so it has to forward
  // to the newest closures: a stale one would make 复制/清除 silently do
  // nothing after the second render (which is what the menu always sees).
  // 交叉表统计量：对话框要能把整套 PSPP /STATISTICS 关键字发出去，不只卡方。
  // 走「帮助」而不是「确定」：帮助里显示的就是确定会跑的语法，而且不需要宿主。
  {
    const analysisButton = [...container.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '分析')
    await act(async () => { analysisButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const crosstabsItem = [...container.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '交叉表…')
    await act(async () => { crosstabsItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const dialog = container.querySelector('.ap-modal')
    const boxes = [...dialog.querySelectorAll('.ap-dlg-box')]
    const captionOf = (node) => node.querySelector('.ap-dlg-caption')?.textContent.trim()
    const labels = [...dialog.querySelectorAll('.ap-dlg-var')]
    assert.ok(labels.length >= 2, 'the variable list is filled')
    const pick = async (box, variable) => {
      await act(async () => { box.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 10)) })
      const label = labels.find((node) => node.textContent.trim().startsWith(variable))
      await act(async () => { label.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
    const firstName = labels[0].textContent.trim().split(/\s+/)[0]
    const secondName = labels[1].textContent.trim().split(/\s+/)[0]
    await pick(boxes.find((node) => captionOf(node) === '行变量'), firstName)
    await pick(boxes.find((node) => captionOf(node) === '列变量'), secondName)
    const statsButton = [...dialog.querySelectorAll('button')].find((node) => node.textContent.trim().startsWith('统计量'))
    await act(async () => { statsButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const sheet = [...container.querySelectorAll('.ap-modal')].at(-1)
    const sheetLabels = [...sheet.querySelectorAll('.ap-check')].map((node) => node.textContent.trim())
    for (const wanted of ["Somers' d", 'Eta', '风险估计（2×2）', '不确定性系数', 'Kendall tau-b', '精确卡方 p']) {
      assert.ok(sheetLabels.some((text) => text.includes(wanted)), `the statistics sheet offers ${wanted}`)
    }
    for (const wanted of ["Somers' d", 'Eta']) {
      const label = [...sheet.querySelectorAll('.ap-check')].find((node) => node.textContent.trim().includes(wanted))
      await act(async () => { label.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
    // The exact chi-square p is a flag too: it must not leak into /STATISTICS
    // as a keyword PSPP would reject.
    {
      const label = [...sheet.querySelectorAll('.ap-check')].find((node) => node.textContent.trim().includes('精确卡方 p'))
      await act(async () => { label.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
    const cont = [...sheet.querySelectorAll('button')].find((node) => node.textContent.trim() === '继续')
    await act(async () => { cont.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const help = [...dialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '帮助')
    await act(async () => { help.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const syntax = dialog.querySelector('.ap-dlg-help-code')?.textContent ?? ''
    assert.match(syntax, new RegExp(`CROSSTABS /TABLES=${firstName} BY ${secondName}`))
    assert.match(syntax, /\/STATISTICS=.*CHISQ/)
    assert.match(syntax, /\/STATISTICS=.*\bD\b/, "Somers' d travels as D")
    assert.match(syntax, /\/STATISTICS=.*ETA/)
    assert.ok(!/EXACTCHI/.test(syntax), 'the exact chi-square flag stays out of the syntax')
    const cancel = [...dialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
    await act(async () => { cancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    assert.equal(container.querySelector('.ap-modal'), null, 'the dialog closes again')
    // The clear/blank checks below expect the 视图 menu to be the open one.
    await act(async () => { viewButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
  }

  // 下拉框的三种写法都要能显示：元组 [value, label] 此前渲染成空白项，
  // 连带 ciLevel / ntiles / posthoc / 百分位带都没法选（0.42.0 修）。
  {
    const openMenu = async (label) => {
      const button = [...container.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === label)
      await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    }
    const clickItem = async (text) => {
      const item = [...container.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === text)
      await act(async () => { item.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    }
    const clickButton = async (dialog, text) => {
      const button = [...dialog.querySelectorAll('button')].find((node) => node.textContent.trim().startsWith(text))
      await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    }
    const optionText = (select) => [...select.querySelectorAll('option')].map((node) => node.textContent.trim())
    const optionValue = (select) => [...select.querySelectorAll('option')].map((node) => node.value)

    // 标识异常个案 → 选项 → 界值下拉应该有四挡，而且能选中非默认值。
    await openMenu('数据')
    await clickItem('标识异常个案…')
    const outliers = container.querySelector('.ap-modal')
    assert.ok(outliers, 'the outlier dialog opens')
    await clickButton(outliers, '选项')
    const outlierSheet = [...container.querySelectorAll('.ap-modal')].at(-1)
    const band = outlierSheet.querySelector('select')
    assert.ok(band, 'the band is a select, not free text')
    assert.deepEqual(optionValue(band), ['5,95', '10,90', '2.5,97.5', '1,99'], 'the band offers four choices')
    assert.ok(optionText(band)[1].includes('第 10 与第 90 百分位'), `the second choice has a label, got ${JSON.stringify(optionText(band))}`)
    await act(async () => {
      band.value = '10,90'
      band.dispatchEvent(new window.Event('change', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await clickButton(outlierSheet, '继续')
    await clickButton(outliers, '帮助')
    const outlierHelp = outliers.querySelector('.ap-dlg-help')?.textContent ?? ''
    assert.ok(outlierHelp.includes('在插件里计算'), `the outlier dialog says the work is local, got ${outlierHelp}`)
    assert.equal(outliers.querySelector('.ap-dlg-help-code'), null, 'there is no engine syntax to preview')
    await clickButton(outliers, '取消')
    const outlierBuild = hooks.ANALYSIS_SPECS.outliers.build({ variables: ['score'] }, { options: { percentiles: '10,90', indicators: false } })
    assert.deepEqual(outlierBuild.outliers.percentiles, [10, 90], 'the picked band survives the sheet')

    // 线性回归 → 选项 → 置信区间水平：元组标签 90% / 95% / 99%。
    await openMenu('分析')
    const regressionItem = [...container.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '线性…')
    await act(async () => { regressionItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const regression = container.querySelector('.ap-modal')
    await clickButton(regression, '选项')
    const regressionSheet = [...container.querySelectorAll('.ap-modal')].at(-1)
    const level = regressionSheet.querySelector('select')
    assert.deepEqual(optionValue(level), ['90', '95', '99'], 'the confidence level offers three choices')
    assert.deepEqual(optionText(level), ['90%', '95%', '99%'], `the confidence level has visible labels, got ${JSON.stringify(optionText(level))}`)
    await clickButton(regressionSheet, '继续')
    await clickButton(regression, '取消')
    // Leave the 视图 menu open again: the gridline toggles below read from it.
    await openMenu('视图')
  }

  const gridWrap = container.querySelector('.ap-grid-wrap')
  assert.ok(gridWrap, 'the data grid is on screen')
  await act(async () => {
    gridWrap.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const editMenuForClear = [...container.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
  await act(async () => {
    editMenuForClear.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const clearEntry = [...container.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '清除')
  assert.ok(clearEntry, 'the edit menu offers 清除')
  await act(async () => {
    clearEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const pasteBody = globalThis.__lastPasteBody
  assert.ok(pasteBody && Array.isArray(pasteBody.cells) && pasteBody.cells.length > 0, 'clearing goes through api/paste')
  assert.ok(pasteBody.cells.every((cell) => cell.value === null), 'every cleared cell is sent as null')
  // The host answers with state only, so the panel has to patch the rows it is
  // showing; otherwise the sheet keeps the old numbers until the next reload.
  const firstCell = container.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
  assert.ok(firstCell, 'the first cell is on screen')
  assert.equal(firstCell.textContent.trim(), '', 'the cleared cell goes blank without a reload')

  await act(async () => {
    const viewMenu = [...container.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '视图')
    viewMenu.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const gridEntryOff = [...container.querySelectorAll('.ap-menu-pop button')].find((button) => button.textContent.trim() === '网格线')
  assert.ok(gridEntryOff, 'reopening shows it off')
  await act(async () => {
    gridEntryOff.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // Session settings are invisible in the grid, so they get permanent chips:
  // a SPLIT or WEIGHT left behind changes every number without any other sign.
  assert.match(text(), /拆分：gender/, 'an active SPLIT FILE is shown in the status bar')
  assert.match(text(), /加权：freq/, 'an active WEIGHT is shown in the status bar')
  const chipClose = [...container.querySelectorAll('.ap-chip')]
    .find((chip) => chip.textContent.includes('拆分：gender'))
    ?.querySelector('.ap-chip-x')
  assert.ok(chipClose, 'the split chip offers a way to turn it off')
  await act(async () => {
    chipClose.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const lastRun = globalThis.__lastRunBody
  assert.ok(lastRun && /SPLIT FILE OFF/.test(lastRun.syntax || ''), 'clicking the chip clears the split with SPLIT FILE OFF')
  await act(async () => { sheetRoot.unmount() })
}

// Closing a dataset with unsaved edits must ask first: api/close used to be
// called straight away and the only copy of those edits was work.sav.
{
  const calls = []
  const dirtyCtx = makeContext()
  const dirtyRoot = createRoot(container)
  globalThis.__sheetPayload.state.dataset.dirty = true
  window.fetch = async (url) => {
    calls.push(String(url))
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(globalThis.__sheetPayload ?? {}),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    dirtyRoot.render(React.createElement(registered.tabs[0].component, { ...props, ctx: dirtyCtx }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const fileButton = [...container.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === '文件')
  assert.ok(fileButton, 'the menu bar has a 文件 menu')
  await act(async () => {
    fileButton.click()
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  const closeItem = [...container.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent === '关闭数据集')
  assert.ok(closeItem, 'the file menu offers 关闭数据集')
  await act(async () => {
    closeItem.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const modal = container.querySelector('.ap-modal')
  assert.ok(modal, 'closing a dirty dataset opens a confirmation')
  assert.ok(modal.textContent.includes('未保存'), 'the confirmation says the edits are unsaved')
  assert.equal(calls.filter((url) => url.includes('api/close')).length, 0, 'nothing is closed before the user answers')
  await act(async () => { dirtyRoot.unmount() })
  globalThis.__sheetPayload.state.dataset.dirty = false
}


// Help → 检查更新. Three outcomes have to be visible, and the one that matters is
// "the check itself failed": silence there reads as "you are up to date".
{
  const updateHost = window.document.createElement('div')
  window.document.body.appendChild(updateHost)
  const updateRoot = createRoot(updateHost)
  let answer = { ok: true, current: '0.56.3', latest: '0.57.0', newer: true, url: 'https://example/release' }
  window.fetch = async (url) => {
    const text = String(url).includes('api/update')
      ? JSON.stringify(globalThis.__updateAnswer ?? answer)
      : JSON.stringify({ ok: true, state: { id: 'session-u', version: '0.56.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 } } })
    return { ok: true, status: 200, text: async () => text }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    updateRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const askHelp = async () => {
    const help = [...updateHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
    assert.ok(help, 'the menu bar has a 帮助 menu')
    await act(async () => { help.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const item = [...updateHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '检查更新…')
    assert.ok(item, 'the help menu offers 检查更新…')
    await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 60)) })
    const toast = updateHost.querySelector('.ap-toast')
    return toast ? toast.textContent : ''
  }
  const newer = await askHelp()
  assert.match(newer, /0\.57\.0/, `a newer release is named: ${newer}`)
  assert.match(newer, /https:\/\/example\/release/, 'the release page is offered')
  globalThis.__updateAnswer = { ok: true, current: '0.56.3', latest: '0.56.3', newer: false }
  const same = await askHelp()
  assert.match(same, /已是最新版本/, `being current says so: ${same}`)
  globalThis.__updateAnswer = { ok: true, current: '0.56.3', latest: null, newer: false, error: 'GitHub 返回 403' }
  const failed = await askHelp()
  assert.match(failed, /检查更新失败/, `a failed check is not silence: ${failed}`)
  assert.match(failed, /403/, 'the reason is carried through')
  await act(async () => { updateRoot.unmount() })
  delete globalThis.__updateAnswer
}

// 设置 → 反馈… / 关于本插件…：两个入口都开对话框，旧 toast 不再出现；
// 反馈对话框给诊断信息与 GitHub 链接，复制走剪贴板；关于对话框给安装更新命令、
// 5 个链接与检查更新。jsdom 不点链接，只断言属性。
{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const dlgHost = window.document.createElement('div')
  window.document.body.appendChild(dlgHost)
  const dlgRoot = createRoot(dlgHost)
  const dlgState = {
    id: 'session-dlg', version: '0.57.0',
    engine: { version: '2.1.3', source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], importNotes: [], log: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 }, tableStyle: 'three-line', maxRows: null, maxExportRows: null,
    locale: 'zh', signal: { id: 'session-dlg', items: 0 },
  }
  const fetchCalls = []
  let updateDeferred = false
  let finishUpdate = null
  window.fetch = async (url) => {
    const target = String(url)
    fetchCalls.push(target)
    if (target.includes('api/update')) {
      if (updateDeferred) await new Promise((resolve) => { finishUpdate = resolve })
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ ok: true, current: '0.57.0', latest: '0.58.0', newer: true, url: 'https://example/release' }),
      }
    }
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: dlgState.signal } : { ok: true, state: dlgState }),
    }
  }
  globalThis.fetch = window.fetch
  const savedClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
  const savedPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
  let copied = null
  let clipboardFail = null
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { if (clipboardFail) throw clipboardFail; copied = text } },
  })
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  try {
    await act(async () => {
      dlgRoot.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId: 'session-dlg', cwd: '/tmp' }, tab: null,
      }))
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
    const openSetting = async (label) => {
      const button = [...dlgHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '设置')
      assert.ok(button, 'the menu bar has a 设置 menu')
      await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
      const pop = dlgHost.querySelector('.ap-menu-pop')
      const item = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim() === label)
      assert.ok(item, 'the 设置 menu offers ' + label + ': ' + pop.textContent)
      await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 40)) })
    }
    const dialog = () => [...dlgHost.querySelectorAll('.ap-modal')].at(-1)
    const pressEscape = async () => {
      await act(async () => {
        window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
    }

    // 反馈对话框
    const callsBefore = fetchCalls.length
    await openSetting('反馈…')
    let dlg = dialog()
    assert.ok(dlg, '反馈… opens a dialog')
    assert.equal(dlg.querySelector('.ap-modal-title').textContent.trim(), '反馈')
    assert.deepEqual([...dlg.querySelectorAll('.ap-modal-foot button')].map((node) => node.textContent.trim()), ['关闭'], 'the feedback dialog offers only one close button')
    assert.equal(fetchCalls.length, callsBefore, 'opening the feedback dialog sends no request')
    assert.match(dlg.textContent, /遇到问题或有功能建议，请在 GitHub 上反馈/)
    assert.match(dlg.textContent, /不会自动上传任何数据/)
    const feedbackLinks = [...dlg.querySelectorAll('a[href]')]
    assert.equal(feedbackLinks.length, 2, 'the feedback dialog has two GitHub links')
    assert.deepEqual(feedbackLinks.map((node) => node.getAttribute('href')), [
      'https://github.com/qzhengpyuan/dsh-analytics/issues/new/choose',
      'https://github.com/qzhengpyuan/dsh-analytics/issues',
    ])
    for (const link of feedbackLinks) {
      assert.equal(link.getAttribute('target'), '_blank')
      assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
    }
    assert.deepEqual(feedbackLinks.map((node) => node.textContent.trim()), ['新建 Issue', '查看已有问题'])
    assert.ok(window.document.activeElement === feedbackLinks[0], 'focus lands on the first link when the feedback dialog opens')
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.ok(dlg.contains(window.document.activeElement) && window.document.activeElement !== feedbackLinks[0], 'Shift+Tab wraps from the first link into the dialog controls')
    const diag = dlg.querySelector('pre.ap-feedback-diag')
    assert.ok(diag, 'the feedback dialog shows the diagnostics block')
    const diagText = diag.textContent
    assert.match(diagText, /版本 0\.57\.0/)
    assert.match(diagText, /引擎版本：2\.1\.3/)
    assert.match(diagText, /引擎来源：bundled/)
    assert.match(diagText, /系统平台：Linux x86_64/)
    assert.match(diagText, /界面语言：zh/)
    assert.match(diagText, /数据目录：~\/\.dsh\/analytics/)
    const copyDiag = [...dlg.querySelectorAll('button')].find((node) => node.textContent.trim() === '复制诊断信息')
    assert.ok(copyDiag, 'the feedback dialog has 复制诊断信息')
    await act(async () => { copyDiag.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    assert.equal(copied, diagText, 'copying writes the diagnostics to the clipboard')
    assert.equal(dlgHost.querySelector('.ap-toast')?.textContent, '已复制到剪贴板')
    assert.equal(fetchCalls.length, callsBefore, 'copying diagnostics sends no request')
    clipboardFail = new Error('denied')
    await act(async () => { copyDiag.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    assert.match(dlgHost.querySelector('.ap-toast')?.textContent ?? '', /复制失败：denied/)
    clipboardFail = null
    await pressEscape()
    assert.equal(dlgHost.querySelectorAll('.ap-modal').length, 0, 'Escape closes the feedback dialog')

    // 关于对话框
    await openSetting('关于本插件…')
    dlg = dialog()
    assert.ok(dlg, '关于本插件… opens the about dialog')
    assert.equal(dlg.querySelector('.ap-modal-title').textContent.trim(), '关于 PSPP 分析')
    assert.deepEqual([...dlg.querySelectorAll('.ap-modal-foot button')].map((node) => node.textContent.trim()), ['检查更新', '关闭'], 'the about dialog offers the update and one close button, no cancel')
    assert.equal((dlgHost.querySelector('.ap-toast')?.textContent ?? '').includes('内置 PSPP 引擎'), false, 'the old about toast is gone')
    assert.match(dlg.textContent, /统计过程由内置 GNU PSPP 执行/)
    const codes = [...dlg.querySelectorAll('.ap-about-code')].map((node) => node.textContent.trim())
    assert.deepEqual(codes, ['dsh plugin --profile web add dsh-analytics-pspp@latest'])
    assert.equal(dlg.textContent.includes('github:qzhengpyuan'), false, 'the source install command is gone')
    assert.match(dlg.textContent, /安装或更新都跑这一条/)
    const cmdButtons = [...dlg.querySelectorAll('.ap-about-cmd button')]
    assert.equal(cmdButtons.length, 1)
    copied = null
    await act(async () => { cmdButtons[0].click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    assert.equal(copied, codes[0], 'the install command copy button copies the latest command')
    assert.equal(dlgHost.querySelector('.ap-toast')?.textContent, '已复制到剪贴板')
    const aboutLinks = [...dlg.querySelectorAll('.ap-about-links a[href]')]
    assert.deepEqual(aboutLinks.map((node) => node.getAttribute('href')), [
      'https://dshmarket.com/p/qzhengpyuan/dsh-analytics',
      'https://github.com/qzhengpyuan/dsh-analytics',
      'https://www.npmjs.com/package/dsh-analytics-pspp',
      'https://github.com/qzhengpyuan/dsh-analytics/releases',
      'https://github.com/qzhengpyuan/dsh-analytics/issues',
    ])
    for (const link of aboutLinks) {
      assert.equal(link.getAttribute('target'), '_blank')
      assert.equal(link.getAttribute('rel'), 'noopener noreferrer')
    }
    assert.deepEqual(aboutLinks.map((node) => node.textContent.trim()), ['插件市场', 'GitHub 仓库', 'npm 包', 'Releases', '问题反馈'])
    // 检查更新：请求期间按钮禁用，结果从 toast 出来（z-index 60 高于弹层 50）。
    const updateButton = [...dlg.querySelectorAll('.ap-modal-foot button')].find((node) => node.textContent.trim() === '检查更新')
    assert.ok(updateButton, 'the about dialog offers 检查更新')
    updateDeferred = true
    const updateCallsBefore = fetchCalls.filter((entry) => entry.includes('api/update')).length
    await act(async () => { updateButton.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    assert.equal(updateButton.disabled, true, 'the button is disabled while the check is running')
    assert.equal(updateButton.textContent.trim(), '正在检查更新…')
    assert.equal(fetchCalls.filter((entry) => entry.includes('api/update')).length, updateCallsBefore + 1)
    updateDeferred = false
    await act(async () => { finishUpdate?.(); await new Promise((resolve) => setTimeout(resolve, 40)) })
    assert.equal(updateButton.disabled, false, 'the button re-enables after the check')
    assert.match(dlgHost.querySelector('.ap-toast')?.textContent ?? '', /有新版本 0\.58\.0/)
    // 链接也进焦点环：Tab 从最后一个可聚焦控件回到第一个。
    const focusables = [...dlg.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]:not([tabindex="-1"])')]
    assert.ok(focusables.some((node) => node.matches('a[href]')), 'the links are part of the focus ring')
    focusables.at(-1).focus()
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.ok(window.document.activeElement === focusables[0], 'Tab wraps onto the first control in the about dialog')
    await pressEscape()
    assert.equal(dlgHost.querySelectorAll('.ap-modal').length, 0, 'Escape closes the about dialog')
  } finally {
    if (savedPlatform) Object.defineProperty(window.navigator, 'platform', savedPlatform)
    else delete window.navigator.platform
    if (savedClipboard) Object.defineProperty(window.navigator, 'clipboard', savedClipboard)
    else delete window.navigator.clipboard
    await act(async () => { dlgRoot.unmount() })
    dlgHost.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
}

// 英文界面下 设置 → Feedback… / About this plugin… 也必须全英文，不留中文或全角标点。
{
  const savedWindowFetch2 = window.fetch
  const savedGlobalFetch2 = globalThis.fetch
  const enHost = window.document.createElement('div')
  window.document.body.appendChild(enHost)
  const enRoot = createRoot(enHost)
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const enState = {
    id: 'session-fb-en', version: '0.57.0',
    engine: { version: '2.1.3', source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], importNotes: [], log: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 }, tableStyle: 'three-line', maxRows: null, maxExportRows: null,
    locale: 'en', signal: { id: 'session-fb-en', items: 0 },
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    }
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: enState.signal } : { ok: true, state: enState }),
    }
  }
  globalThis.fetch = window.fetch
  try {
    await act(async () => {
      enRoot.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId: 'session-fb-en', cwd: '/tmp' }, tab: null,
      }))
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    const settings = [...enHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === 'Settings')
    assert.ok(settings, 'the menu bar is English')
    const openEn = async (label) => {
      await act(async () => { settings.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
      const pop = enHost.querySelector('.ap-menu-pop')
      const item = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim() === label)
      assert.ok(item, 'Settings offers ' + label + ': ' + pop.textContent)
      await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 40)) })
      return [...enHost.querySelectorAll('.ap-modal')].at(-1)
    }
    const closeEn = async (dlg) => {
      const close = [...dlg.querySelectorAll('.ap-modal-foot button')].find((node) => node.textContent.trim() === 'Close')
      assert.ok(close, 'the dialog offers Close')
      await act(async () => { close.click(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    }
    let dlg = await openEn('Feedback…')
    assert.equal(dlg.querySelector('.ap-modal-title').textContent.trim(), 'Feedback')
    assert.match(dlg.textContent, /Report it on GitHub/)
    assert.match(dlg.textContent, /Copy diagnostics/)
    assert.equal(/[\u4e00-\u9fff]/.test(dlg.textContent), false, 'feedback dialog is English: ' + dlg.textContent.slice(0, 300))
    assert.equal(/[（）「」，。；：]/.test(dlg.textContent), false, 'feedback dialog leaves no full-width punctuation')
    await closeEn(dlg)
    dlg = await openEn('About this plugin…')
    assert.equal(dlg.querySelector('.ap-modal-title').textContent.trim(), 'About PSPP analysis')
    assert.match(dlg.textContent, /Install and update/)
    assert.match(dlg.textContent, /Links/)
    assert.match(dlg.textContent, /Plugin marketplace/)
    assert.match(dlg.textContent, /Check for updates/)
    assert.equal(/[\u4e00-\u9fff]/.test(dlg.textContent), false, 'about dialog is English: ' + dlg.textContent.slice(0, 300))
    assert.equal(/[（）「」，。；：]/.test(dlg.textContent), false, 'about dialog leaves no full-width punctuation')
    await closeEn(dlg)
  } finally {
    await act(async () => { enRoot.unmount() })
    enHost.remove()
    window.fetch = savedWindowFetch2
    globalThis.fetch = savedGlobalFetch2
  }
}

// Help → 打开示例数据…：新装好插件的人不用先找数据；这里钉住「点了会请求、
// 会切到输出视图、会报一句带例数的提示」。
{
  const sampleHost = window.document.createElement('div')
  window.document.body.appendChild(sampleHost)
  const sampleRoot = createRoot(sampleHost)
  let sampleCalls = 0
  const sampleState = {
    id: 'session-s', version: '0.114.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { name: '示例数据（员工）', variables: [{ name: 'salary', type: 'numeric' }], caseCount: 60 },
    items: [{ id: 't1', kind: 'table', title: '描述统计', table: { caption: '描述统计', matrix: [['', 'N', 'Mean'], ['salary', '60', '8000']] } }],
    log: [], history: { undo: 0, redo: 0 }, locale: 'zh',
  }
  let sampleBody = null
  window.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('api/sample')) {
      sampleCalls += 1
      sampleBody = JSON.parse(init.body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { cases: 60, variables: 8, tables: 8, charts: 3 }, state: sampleState }) }
    }
    if (target.includes('api/rows')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, page: { rows: [[1, 2]], total: 60 } }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: sampleState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    sampleRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const help = [...sampleHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
  assert.ok(help, 'the menu bar has a 帮助 menu')
  await act(async () => { help.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const item = [...sampleHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '打开示例数据…')
  assert.ok(item, 'the help menu offers 打开示例数据…')
  await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  // 已经打开的这份数据会被换掉，而且不能撤销：先弹确认，发请求前必须问过。
  assert.equal(sampleCalls, 0, 'an open dataset is not replaced without asking')
  assert.match(sampleHost.textContent, /会把它换掉/, sampleHost.textContent.slice(-300))
  const replaceButton = [...sampleHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '替换并打开')
  assert.ok(replaceButton, 'the confirmation offers 「替换并打开」')
  await act(async () => { replaceButton.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.equal(sampleCalls, 1, 'the sample is requested once')
  assert.equal(sampleBody.replace, true, 'the replacement is sent explicitly')
  const toast = sampleHost.querySelector('.ap-toast')
  assert.ok(toast, 'the user is told what happened')
  assert.match(toast.textContent, /60 例、8 个变量，跑了 8 张表/, toast.textContent)
  // 只断言请求与文案是不够的：删掉 setView('output') 时这条必须变红（复验 N5）。
  assert.ok(sampleHost.querySelector('.ap-output'), '打开示例数据后应该停在输出视图')
  await act(async () => { sampleRoot.unmount() })
}

// 没有打开数据时「打开示例数据…」不该弹确认：那是多一次点击。
{
  const freshHost = window.document.createElement('div')
  window.document.body.appendChild(freshHost)
  const freshRoot = createRoot(freshHost)
  let freshCalls = 0
  let freshBody = null
  const emptyState = { id: 'session-f', version: '0.118.1', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' }
  const filledState = { ...emptyState, dataset: { name: '示例数据（员工）', variables: [{ name: 'salary', type: 'numeric' }], caseCount: 60 } }
  window.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('api/sample')) {
      freshCalls += 1
      freshBody = JSON.parse(init.body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { cases: 60, variables: 8, tables: 8, charts: 3 }, state: filledState }) }
    }
    if (target.includes('api/rows')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, page: { rows: [[1, 2]], total: 60 } }) }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: emptyState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    freshRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const help = [...freshHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
  await act(async () => { help.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const item = [...freshHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '打开示例数据…')
  await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.equal(freshCalls, 1, 'with no dataset the sample opens straight away')
  assert.equal(freshBody.replace, false, 'no replacement flag is sent when there is nothing to replace')
  assert.equal(freshHost.querySelectorAll('.ap-modal').length, 0, 'no confirmation when nothing would be lost')
  await act(async () => { freshRoot.unmount() })
}

// 数据 → 数据体检… / 分析 → 方法建议… / 文件 → 导出复现包…：这三条入口原来只
// 有给 agent 用的工具，面板里没有；断言落在「点开就有内容、失败有话说」上。
{
  const insHost = window.document.createElement('div')
  window.document.body.appendChild(insHost)
  const insRoot = createRoot(insHost)
  const profileAnswer = {
    ok: true,
    result: {
      item: { id: 'profile-1', kind: 'table', title: '数据体检' },
      profile: { variableCount: 3, counts: { error: 1, warn: 2, info: 0 } },
      table: {
        caption: '数据体检',
        matrix: [
          ['变量', '类型', '个案', '缺失'],
          ['id', '数值', '20', '0'],
          ['score', '数值', '18', '2'],
        ],
        notes: ['必须先处理：id 像编号', '要注意：score 缺失 2 / 20'],
      },
    },
  }
  const adviseAnswer = {
    ok: true,
    result: {
      item: { id: 'advise-1', kind: 'table', title: '方法建议' },
      outcome: 'score',
      group: 'arm',
      recommendations: [
        { analysis: '独立样本 t 检验', why: '分组有两个水平', how: { tool: 'pspp_analyze', params: {} }, caveats: [], runnable: true },
        { analysis: '导出成册', why: '结果要成文', how: { tool: 'pspp_report_book', params: {} }, caveats: [], runnable: false },
      ],
      notes: ['数据：arm 缺失 0'],
      table: {
        caption: '方法建议',
        matrix: [
          ['顺序', '建议用的过程', '为什么', '怎么做'],
          ['1', '独立样本 t 检验', '分组有两个水平', 'pspp_analyze'],
          ['2', '导出成册', '结果要成文', 'pspp_report_book'],
        ],
        notes: ['要注意：先看方差齐性'],
      },
    },
  }
  const adviseRuns = []
  window.fetch = async (url, init) => {
    const target = String(url)
    const emptyState = { id: 'session-i', version: '0.112.0', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' }
    if (target.includes('api/advise/run')) {
      adviseRuns.push(JSON.parse(init?.body ?? '{}'))
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          result: { index: 0, analysis: '独立样本 t 检验', tool: 'pspp_analyze' },
          state: emptyState,
        }),
      }
    }
    const text = target.includes('api/profile') ? JSON.stringify(profileAnswer)
      : target.includes('api/advise') ? JSON.stringify(adviseAnswer)
        : JSON.stringify({ ok: true, state: emptyState })
    return { ok: true, status: 200, text: async () => text }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    insRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const openFrom = async (menuName, itemName) => {
    const button = [...insHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === menuName)
    assert.ok(button, `the menu bar has ${menuName}`)
    await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const item = [...insHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === itemName)
    assert.ok(item, `${menuName} offers ${itemName}`)
    await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  }
  await openFrom('数据', '数据体检…')
  assert.match(insHost.textContent, /3 个变量：1 条必须先处理、2 条要注意/, insHost.textContent.slice(0, 200))
  assert.match(insHost.textContent, /id 像编号/, 'notes are rendered')
  assert.equal(insHost.querySelectorAll('.ap-ins-table tbody tr').length, 2, 'profile table rows')
  const copy = [...insHost.querySelectorAll('.ap-ins-copy')][0]
  assert.ok(copy, 'the table can be copied')
  await act(async () => { copy.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  await act(async () => {
    const close = [...insHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '关闭')
    close.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  await openFrom('分析', '方法建议…')
  assert.match(insHost.textContent, /2 条建议/, insHost.textContent.slice(0, 200))
  assert.match(insHost.textContent, /独立样本 t 检验/, 'the recommendation is on screen')
  // 一键运行：只有 runnable 的建议给按钮，发出去的只是序号。
  const runButtons = [...insHost.querySelectorAll('.ap-ins-table button')].filter((node) => node.textContent.trim() === '运行')
  assert.equal(runButtons.length, 1, '两条建议里只有可执行的那条有按钮')
  assert.match(insHost.textContent, /让 agent 跑/, '跑不了的建议要说清找谁，而不是留一个死按钮')
  await act(async () => {
    runButtons[0].click()
    await new Promise((resolve) => setTimeout(resolve, 80))
  })
  assert.equal(adviseRuns.length, 1, '点一次只发一个请求')
  assert.equal(adviseRuns[0].index, 0, '客户端只发序号，参数由宿主重算')
  assert.equal(adviseRuns[0].params, undefined, '客户端不能替宿主决定跑什么')
  assert.match(insHost.textContent, /已运行第 1 条建议/, '跑完要说清跑了哪条')
  assert.equal(insHost.querySelector('.ap-ins-table'), null, '跑完关掉建议，切到输出')
  await act(async () => {
    const close = [...insHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '关闭')
    if (close) close.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  // 导出复现包：空目录先被拦下，填了目录才发请求。
  let reproCalls = 0
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/repro')) {
      reproCalls += 1
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { path: '/tmp/bundle', files: ['README.md', 'dataset.json'], runs: 2, cases: 20 } }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: { id: 'session-i', version: '0.112.0', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' } }) }
  }
  globalThis.fetch = window.fetch
  await openFrom('文件', '导出复现包…')
  assert.ok(insHost.querySelector('.ap-repro'), 'the bundle dialog opens')
  await act(async () => {
    const ok = [...insHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '导出')
    ok.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(reproCalls, 0, 'an empty directory is refused before the request')
  assert.match(insHost.textContent, /要填一个目录/, 'and says why')
  const input = insHost.querySelector('.ap-repro input[type="text"]')
  await act(async () => {
    // 受控输入必须走原型上的 setter，否则 React 收不到变化（直接改 .value 无效）。
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '/tmp/bundle')
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  await act(async () => {
    const ok = [...insHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '导出')
    ok.click()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.equal(reproCalls, 1, 'a directory is sent once')
  assert.match(insHost.textContent, /复现包写到/, insHost.textContent.slice(-200))
  await act(async () => { insRoot.unmount() })
}

// 分析 → 功效与样本量…：PSPP 里根本没有这个功能，全在插件里算；面板这条入口
// 以前只在工具里，普通人点不到。
{
  const powerHost = window.document.createElement('div')
  window.document.body.appendChild(powerHost)
  const powerRoot = createRoot(powerHost)
  let powerBody = null
  const idleState = { id: 'session-p', version: '0.117.0', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' }
  window.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('api/power')) {
      powerBody = JSON.parse(init.body)
      const text = JSON.stringify({
        ok: true,
        result: {
          method: 'ttest-two', mode: 'sample', alpha: 0.05, effect: 0.5, groups: 2,
          nPerGroup: 64, total: 128, power: 0.8014,
          note: '按 α = 0.05、双侧、目标把握度 0.8 估算',
          suggestion: '取每组 70 例（多留 6 例余地）',
        },
        state: idleState,
      })
      return { ok: true, status: 200, text: async () => text }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: idleState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    powerRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const openFrom = async (menuName, itemName) => {
    const button = [...powerHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === menuName)
    assert.ok(button, `the menu bar has ${menuName}`)
    await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
    const item = [...powerHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === itemName)
    assert.ok(item, `${menuName} offers ${itemName}`)
    await act(async () => { item.click(); await new Promise((resolve) => setTimeout(resolve, 60)) })
  }
  await openFrom('分析', '功效与样本量…（引擎里没有，插件已补）')
  assert.ok(powerHost.querySelector('.ap-modal'), 'the power dialog opens')
  assert.match(powerHost.textContent, /求样本量/, 'it defaults to solving for a sample size')
  const clickOk = async (label) => {
    await act(async () => {
      const ok = [...powerHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === label)
      assert.ok(ok, `the dialog has a ${label} button`)
      ok.click()
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
  }
  await clickOk('确定')
  assert.ok(powerBody, 'the dialog sends a request')
  assert.equal(powerBody.options.method, 'ttest-two', 'method travels as the engine-free method id')
  assert.equal(powerBody.options.mode, 'sample')
  assert.equal(powerBody.options.effect, 0.5, 'the effect size is a number, not a string')
  assert.equal(powerBody.options.power, 0.8, 'the target power is sent')
  assert.match(powerHost.textContent, /每组 64 例/, powerHost.textContent.slice(-200))
  // 换成「求把握度」时应该改问每组例数，并且不再发目标把握度。
  await openFrom('分析', '功效与样本量…（引擎里没有，插件已补）')
  const modeSelect = [...powerHost.querySelectorAll('.ap-modal select')][1]
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(modeSelect, 'power')
    modeSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.match(powerHost.textContent, /每组例数/, 'asking for power switches the field')
  powerBody = null
  await clickOk('确定')
  assert.equal(powerBody.options.mode, 'power')
  assert.equal(powerBody.options.n, 30, 'the cases per group is sent')
  assert.equal(powerBody.options.power, undefined, 'the target power is not sent when solving for power')
  await act(async () => { powerRoot.unmount() })
}

// 帮助 → 跟着做一遍…：清单与执行都在宿主半，面板只显示；每点一步要真跑一次，
// 跑完把「结果句子」摆出来。
{
  const guideHost = window.document.createElement('div')
  window.document.body.appendChild(guideHost)
  const guideRoot = createRoot(guideHost)
  const idleState = { id: 'session-g', version: '0.117.0', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' }
  let runBody = null
  let listCalls = 0
  const steps = [
    { id: 'open-sample', kind: 'sample', title: '打开示例数据（员工 60 例）', why: '不用先准备数据', look: '数据视图里出现 8 个变量', syntax: null },
    { id: 'describe', kind: 'syntax', title: '描述统计', why: '先看量纲', look: '每行一个变量', syntax: 'DESCRIPTIVES salary.' },
  ]
  window.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('api/guide/run')) {
      runBody = JSON.parse(init.body)
      const text = JSON.stringify({
        ok: true,
        result: {
          step: steps[0],
          items: [],
          sentences: [{ kind: 'descriptives', table: 'Descriptive Statistics', text: '月薪（元）：n = 60，M = 10568.8333' }],
          skipped: [],
          note: '已打开示例数据：60 例、8 个变量',
        },
        state: idleState,
      })
      return { ok: true, status: 200, text: async () => text }
    }
    if (target.includes('api/guide')) {
      listCalls += 1
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { steps, total: steps.length }, state: idleState }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: idleState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    guideRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const helpButton = [...guideHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
  await act(async () => { helpButton.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const guideItem = [...guideHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '跟着做一遍…（示例数据，九步）')
  assert.ok(guideItem, 'the help menu offers the walkthrough')
  await act(async () => { guideItem.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.equal(listCalls, 1, 'the plan is fetched once')
  assert.match(guideHost.textContent, /共 2 步，已完成 0 步/, guideHost.textContent.slice(0, 300))
  assert.match(guideHost.textContent, /不用先准备数据/, 'each step explains why')
  const runButton = [...guideHost.querySelectorAll('.ap-guide-step button')][0]
  assert.equal(runButton.textContent.trim(), '做这一步')
  await act(async () => { runButton.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.equal(runBody.options.id, 'open-sample', 'the step id travels, the syntax does not')
  assert.match(guideHost.textContent, /月薪（元）：n = 60/, 'the plain-Chinese sentence is shown')
  assert.match(guideHost.textContent, /已打开示例数据：60 例、8 个变量/, 'the note is shown')
  assert.equal([...guideHost.querySelectorAll('.ap-guide-step button')][0].textContent.trim(), '重做', 'a finished step says so')
  assert.match(guideHost.textContent, /已完成 1 步/, guideHost.textContent.slice(0, 300))
  await act(async () => { guideRoot.unmount() })
}

// 已经打开数据集时，引导第 1 步会把它换掉：先内联确认，确认后才带 replace 下发。
{
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root2 = createRoot(host)
  const busyState = {
    id: 'session-g2', version: '0.118.1',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { name: '我的数据', variables: [{ name: 'x', type: 'numeric' }], caseCount: 3 },
    items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh',
  }
  let guideRunBody = null
  let guideRunCalls = 0
  window.fetch = async (url, init) => {
    const target = String(url)
    if (target.includes('api/guide/run')) {
      guideRunCalls += 1
      guideRunBody = JSON.parse(init.body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { step: { id: 'open-sample' }, items: [], sentences: [], skipped: [], note: '已打开示例数据：60 例、8 个变量' }, state: busyState }) }
    }
    if (target.includes('api/guide')) {
      const steps = [{ id: 'open-sample', kind: 'sample', title: '打开示例数据（员工 60 例）', why: '不用先准备数据', look: '数据视图里出现 8 个变量', syntax: null }]
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { steps, total: 1 }, state: busyState }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: busyState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    root2.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const help = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
  await act(async () => { help.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const entry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '跟着做一遍…（示例数据，九步）')
  await act(async () => { entry.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  const step = [...host.querySelectorAll('.ap-guide-step button')][0]
  await act(async () => { step.click(); await new Promise((resolve) => setTimeout(resolve, 60)) })
  assert.equal(guideRunCalls, 0, 'a step that replaces the data does not run unasked')
  assert.match(host.textContent, /这一步会把它换掉/, host.textContent.slice(-300))
  const go = [...host.querySelectorAll('.ap-guide-step button')].find((node) => node.textContent.trim() === '替换并继续')
  assert.ok(go, 'the inline confirmation offers 「替换并继续」')
  await act(async () => { go.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.equal(guideRunCalls, 1)
  assert.equal(guideRunBody.options.replace, true, 'the confirmed replacement is sent')
  await act(async () => { root2.unmount() })
}

// 英文界面下「复制表格」必须复制译过的表头：表格渲染走了 tr()，复制曾直接把
// 中文表头拼进 TSV（复验 O1）。正文是数据，必须原样。
{
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const enHost = window.document.createElement('div')
  window.document.body.appendChild(enHost)
  const enRoot = createRoot(enHost)
  const enState = {
    id: 'session-ins-en',
    version: '0.116.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null,
    items: [],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    maxRows: null,
    maxExportRows: null,
    locale: 'en',
    signal: { id: 'session-ins-en', items: 0 },
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    }
    if (target.includes('api/profile')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          result: {
            item: { id: 'profile-en', kind: 'table', title: '数据体检' },
            profile: { variableCount: 2, counts: { error: 0, warn: 1, info: 0 } },
            table: {
              caption: '数据体检',
              matrix: [['变量', '最小', '最大'], ['score', '3', '9']],
              notes: [],
            },
          },
        }),
      }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: enState.signal } : { ok: true, state: enState }),
    }
  }
  globalThis.fetch = window.fetch
  let copied = null
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => { copied = text } },
  })
  await act(async () => {
    enRoot.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-ins-en', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 250))
  })
  const dataButton = [...enHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === 'Data')
  assert.ok(dataButton, 'the menu bar is English')
  await act(async () => { dataButton.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const screening = [...enHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === 'Data checkup…')
  assert.ok(screening, 'Data offers Data checkup…')
  await act(async () => { screening.click(); await new Promise((resolve) => setTimeout(resolve, 120)) })
  const headerCells = [...enHost.querySelectorAll('.ap-ins-table thead th')].map((node) => node.textContent.trim())
  assert.deepEqual(headerCells, ['Variable', 'Minimum', 'Maximum'], JSON.stringify(headerCells))
  await act(async () => {
    enHost.querySelector('.ap-ins-copy').click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.ok(copied, 'the copy button writes to the clipboard')
  assert.match(copied, /^Variable\tMinimum\tMaximum/, JSON.stringify(copied))
  assert.match(copied, /\n?score\t3\t9/, 'data cells are not translated')

  // 竖排键值表（功效与样本量）的第一列也是标签，必须跟着翻；普通表只翻表头，
  // 因为正文里的变量名与类别值撞上词典键时不能动（复验 01170 的 P2-3）。
  const kvHost = window.document.createElement('div')
  window.document.body.appendChild(kvHost)
  const kvRoot = createRoot(kvHost)
  const kvState = {
    ...enState,
    items: [{
      id: 'power-1', kind: 'table', plugin: true, title: '功效与样本量',
      table: {
        caption: '功效与样本量',
        keyValue: true,
        matrix: [['项目', '值'], ['方法', '独立样本 t 检验（每组相同）'], ['每组例数', '64']],
      },
      notes: [],
    }],
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: enState.signal } : { ok: true, state: kvState }),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    kvRoot.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-ins-en', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 250))
  })
  const kvOut = [...kvHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === 'Output')
  assert.ok(kvOut, 'the view tabs are English')
  await act(async () => { kvOut.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  const kvText = kvHost.textContent
  assert.match(kvText, /Power and sample size/, kvText.slice(0, 300))
  assert.match(kvText, /Method/, 'the key column is translated')
  assert.match(kvText, /Cases per group/, 'and so is every label in it')
  await act(async () => { kvRoot.unmount() })
  await act(async () => { enRoot.unmount() })
}

// View → 结果句子…: the panel has to show the sentences the tool would produce,
// and each one has to be copyable. The interesting failure is "the dialog opens
// and stays empty", which a source-level assertion would not catch.
{
  const sentHost = window.document.createElement('div')
  window.document.body.appendChild(sentHost)
  const sentRoot = createRoot(sentHost)
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/sentences')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          result: {
            language: 'zh',
            sentences: [
              { kind: 'descriptives', table: 'Descriptive Statistics', values: { variable: 'y', n: 20, mean: 19.5 }, text: 'y：n = 20，M = 19.5000，SD = 5.77。' },
              { kind: 'ttest-independent', table: 'Independent Samples Test', values: { t: -2.83, p: 0.106 }, text: '独立样本 t 检验（y）：差异不显著，t(2.00) = -2.83，p = 0.106。' },
            ],
            apa: {
              language: 'zh',
              lines: [
                { kind: 'ttest-independent', table: 'Independent Samples Test', text: '独立样本 t 检验（y）：t(2) = -2.83, p = .106' },
              ],
              skipped: ['descriptives'],
            },
            skipped: ['Ranks'],
          },
        }),
      }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, state: { id: 'session-s', version: '0.110.0', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true }, dataset: null, items: [], log: [], history: { undo: 0, redo: 0 }, locale: 'zh' } }),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    sentRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const view = [...sentHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '视图')
  assert.ok(view, 'the menu bar has a 视图 menu')
  await act(async () => { view.click(); await new Promise((resolve) => setTimeout(resolve, 20)) })
  const entry = [...sentHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '结果句子…')
  assert.ok(entry, 'the view menu offers 结果句子…')
  await act(async () => { entry.click(); await new Promise((resolve) => setTimeout(resolve, 80)) })
  const lists = [...sentHost.querySelectorAll('.ap-sent-list')]
  assert.equal(lists.length, 2, '句子一段、APA 一段')
  assert.equal(lists[0].querySelectorAll('.ap-sent-row').length, 2, `每句一行：${sentHost.textContent.slice(0, 200)}`)
  assert.match(sentHost.textContent, /独立样本 t 检验/, '句子正文要真的渲染出来')
  assert.match(sentHost.textContent, /APA 写法：1 行/, 'APA 段要说明有几种写法')
  assert.equal(lists[1].querySelectorAll('.ap-sent-row').length, 1, 'APA 一行')
  assert.match(sentHost.textContent, /t\(2\) = -2\.83, p = \.106/, 'APA 串原样渲染')
  assert.match(sentHost.textContent, /还有 1 张表认不出来/, '认不出的表要列出来')
  const copyButtons = [...sentHost.querySelectorAll('.ap-sent-copy')]
  assert.ok(copyButtons.length >= 5, `两段各自「全部复制」+ 每行一个复制：${copyButtons.length}`)
  const close = [...sentHost.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '关闭')
  assert.ok(close, 'the dialog closes with 关闭')
  await act(async () => { close.click(); await new Promise((resolve) => setTimeout(resolve, 40)) })
  assert.equal(sentHost.querySelectorAll('.ap-sent-row').length, 0, '关闭之后对话框要消失')
  await act(async () => { sentRoot.unmount() })
}

// Provenance chip and the import-rename list: the panel has to say which data a
// table came from, and keep the rename notes after the toast is gone.
{
  const stateHost = window.document.createElement('div')
  window.document.body.appendChild(stateHost)
  const stateRoot = createRoot(stateHost)
  const payload = {
    ok: true,
    state: {
      id: 'session-test',
      version: '0.25.0',
      engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: {
        sourcePath: '/tmp/a.sav',
        name: 'a.sav',
        caseCount: 5,
        variables: [{ name: 'age', label: '年龄', type: 'numeric', format: 'F8.0', alignment: 'right', measure: 'scale', width: 8, decimals: 0, missing: [], valueLabels: {} }],
      },
      items: [{
        id: 'run-1-0',
        kind: 'table',
        title: '年龄',
        table: { caption: '年龄', matrix: [['', 'N'], ['年龄', '5']] },
        runId: 1,
        provenance: { sessionId: 'session-test', sourcePath: '/tmp/a.sav', name: 'a.sav', caseCount: 5, varCount: 1, openedAt: 1794740000000, at: 1794740000001 },
      }],
      importNotes: ['第 1 列的表头「年龄」没有可用的 ASCII 字符，变量名改为「V1」，原表头保留为标签'],
      log: [],
      mrSets: [],
      splitBy: [],
      history: { undo: 0, redo: 0 },
    },
    signal: { id: 'session-test', items: 1, dataset: { caseCount: 5, vars: 'abc' } },
  }
  window.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })
  globalThis.fetch = window.fetch
  await act(async () => {
    stateRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  // Output items live in the 输出 view; the panel opens on 数据视图.
  const outTab = [...stateHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  assert.ok(outTab, 'the panel has an 输出 tab')
  await act(async () => {
    outTab.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const prov = stateHost.querySelector('.ap-prov')
  assert.ok(prov, 'a table carries a provenance chip')
  assert.match(prov.textContent, /a\.sav · 5 例 · 1 变量/, 'the chip names the file and the case count')
  assert.match(prov.getAttribute('title'), /来源路径：\/tmp\/a\.sav/, 'the tooltip has the full path')
  // One timestamp, one format: the panel used to say 2026/1/2 03:44:05 while the
  // exports of the same provenance said 2026-01-02 03:44, and stayed in the
  // zh-CN layout even when the panel was English.
  // The exact value, not just the shape: a helper that switched to UTC would keep
  // the format and silently move the stamp by the machine's offset, and the two
  // exits (panel chip, Word/Excel/HTML stamp) would disagree by that much.
  const expectedWhen = (() => {
    const date = new Date(1794740000000)
    const pad = (value) => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  })()
  assert.ok(prov.getAttribute('title').includes(`打开于 ${expectedWhen}`),
    `the panel writes the export's local timestamp: ${prov.getAttribute('title')} vs ${expectedWhen}`)
  // A provenance injected without a sessionId used to render the placeholder
  // itself ("Session: {0}"), because tr() leaves an argument-less {0} alone.
  assert.ok(!prov.getAttribute('title').includes('{0}'),
    `the tooltip never shows a raw placeholder: ${prov.getAttribute('title')}`)
  assert.ok(!/\d{1,2}:\d{2}:\d{2}/.test(prov.getAttribute('title')),
    `the panel keeps no seconds the export drops: ${prov.getAttribute('title')}`)
  const badge = [...stateHost.querySelectorAll('.ap-status button')].find((node) => /导入说明/.test(node.textContent))
  assert.ok(badge, 'the status bar keeps an import-notes entry')
  assert.match(badge.textContent, /导入说明 1/)
  await act(async () => {
    badge.click()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const noteModal = stateHost.querySelector('.ap-modal')
  assert.ok(noteModal && /原表头保留为标签/.test(noteModal.textContent), 'the dialog lists why each column was renamed')
  // Notes arrive from three different annotators and are appended, never
  // sorted: a table with three of them must read in the order they were added,
  // each carrying the prefix exactly once.
  payload.state.items[0].notes = ['甲：第一', '乙条不含冒号', '丙：第三']
  window.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })
  globalThis.fetch = window.fetch
  const noteHost = window.document.createElement('div')
  window.document.body.appendChild(noteHost)
  const noteRoot = createRoot(noteHost)
  await act(async () => {
    noteRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const noteTab = [...noteHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    noteTab.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const rendered = [...noteHost.querySelectorAll('.ap-note')].map((node) => node.textContent)
  assert.deepEqual(rendered, ['注：甲：第一', '注：乙条不含冒号', '注：丙：第三'],
    `three notes keep their order and get one prefix each: ${rendered.join(' | ')}`)
  await act(async () => { noteRoot.unmount() })
  await act(async () => { stateRoot.unmount() })

  // A dataset built in the panel has no file: the chip must not print its label
  // as if it were a path ("prov-probe · 3 例" read like a file name).
  payload.state.items[0].provenance = { sessionId: 'session-test', origin: 'new', sourcePath: null, name: 'prov-probe', caseCount: 3, varCount: 1, openedAt: null, at: 1794740000002 }
  // And one that arrives without it (an item injected straight into appendItems
  // keeps whatever provenance it was handed).
  payload.state.items[1] = {
    ...payload.state.items[0],
    id: 'run-1-1',
    title: '年龄（无会话）',
    provenance: { origin: 'new', sourcePath: null, name: 'prov-no-session', caseCount: 2, varCount: 1, openedAt: null, at: 1794740000003 },
  }
  window.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })
  globalThis.fetch = window.fetch
  const builtHost = window.document.createElement('div')
  window.document.body.appendChild(builtHost)
  const builtRoot = createRoot(builtHost)
  await act(async () => {
    builtRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const builtTab = [...builtHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    builtTab.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const builtChip = builtHost.querySelector('.ap-prov')
  assert.ok(builtChip, 'a table from a built dataset still carries a chip')
  // The second item's provenance has no sessionId at all; the tooltip must skip
  // that line instead of printing the template's {0}.
  const chips = [...builtHost.querySelectorAll('.ap-prov')]
  assert.equal(chips.length, 2, `both tables carry a chip: ${chips.length}`)
  // The title does not repeat the dataset name, so pick the second chip by order.
  assert.ok(!chips[1].getAttribute('title').includes('{0}'),
    `a provenance without a session prints no placeholder: ${chips[1].getAttribute('title')}`)
  assert.match(builtChip.textContent, /新建数据集（prov-probe，未保存） · 3 例 · 1 变量/, 'a built dataset is named as data, not as a file')
  assert.equal((builtChip.textContent.match(/prov-probe · /) ?? []).length, 0, 'the old file-looking label is gone')
  assert.match(builtChip.getAttribute('title'), /没有对应的磁盘文件/, 'the tooltip explains why there is no path')
  await act(async () => { builtRoot.unmount() })
  console.log('ok  provenance chip and import-notes list')
}

// The poll: heartbeat first, full state only when the signature moved. This is
// the contract the panel's "the agent changed something" behaviour rests on, so
// it is asserted against a stub instead of by hand in a browser.
{
  const pollHost = window.document.createElement('div')
  window.document.body.appendChild(pollHost)
  const pollRoot = createRoot(pollHost)
  const calls = []
  let signalChanged = false
  const baseSignal = { id: 'session-test', items: 1, dataset: { caseCount: 5, vars: 'abc' } }
  const state = {
    id: 'session-test',
    version: '0.25.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/a.sav', name: 'a.sav', caseCount: 5, variables: [] },
    items: [{
      id: 'run-1-0',
      kind: 'table',
      title: '年龄',
      table: { caption: '年龄', matrix: [['', 'N'], ['年龄', '5']] },
      // The caveats are part of the result: a panel that shows the table and
      // hides "variance is unequal" leaves the reader with half the finding.
      notes: ['方差齐性检验：p = 0.003，方差不齐'],
      runId: 1,
    }],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    // The 设置 page's table preset travels with the state; the panel must draw
    // the output tables with it instead of ignoring it (it used to be a knob
    // that wrote a file nothing read).
    tableStyle: 'grid',
    signal: baseSignal,
  }
  window.fetch = async (url) => {
    calls.push(String(url))
    if (String(url).includes('api/heartbeat')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, signal: signalChanged ? { ...baseSignal, items: 2 } : baseSignal }),
      }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    pollRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 120))
  })
  const stateCalls = () => calls.filter((url) => url.includes('api/state')).length
  const beatCalls = () => calls.filter((url) => url.includes('api/heartbeat')).length
  assert.equal(stateCalls(), 1, 'the mount reads the full state once')
  // The preset only matters where tables are drawn.
  const styleTab = [...pollHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    styleTab.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.ok(
    pollHost.querySelector('table.ap-tbl-grid'),
    'the table preset from the settings reaches the drawn table',
  )
  const shownNotes = [...pollHost.querySelectorAll('.ap-note')].map((node) => node.textContent)
  assert.equal(shownNotes.length, 1, 'the table note is drawn with the table')
  assert.match(shownNotes[0], /方差不齐/, 'the note keeps its own wording')
  // …and the same preset has to reach the HTML export, or the printed copy and
  // the screen disagree (the settings page used to claim it did, and it did not).
  const exportedFiles = []
  const realCreate = window.URL.createObjectURL
  const realGlobalUrl = globalThis.URL
  globalThis.URL = window.URL
  window.URL.createObjectURL = (blob) => {
    exportedFiles.push(blob)
    return 'blob:stub'
  }
  const downloads = []
  const realClick = window.HTMLAnchorElement.prototype.click
  window.HTMLAnchorElement.prototype.click = function noop() {
    downloads.push({ name: this.download })
  }
  const fileMenu = [...pollHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === '文件')
  await act(async () => {
    fileMenu.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const htmlEntry = [...pollHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent === '导出输出为 HTML…')
  assert.ok(htmlEntry, 'the file menu offers an HTML export')
  await act(async () => {
    htmlEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  window.URL.createObjectURL = realCreate
  globalThis.URL = realGlobalUrl
  window.HTMLAnchorElement.prototype.click = realClick
  assert.equal(exportedFiles.length, 1, 'the export produced one file')
  assert.equal(downloads.length, 1, 'the export clicked one download link')
  assert.equal(downloads[0].name, 'pspp-output.html', 'the export keeps its file name')
  assert.equal(exportedFiles[0].type, 'text/html;charset=utf-8', 'the export keeps its html content type')
  const exportedHtml = await exportedFiles[0].text()
  assert.match(exportedHtml, /<table[^>]*class="[^"]*ap-tbl-grid/, 'the exported table carries the preset class')
  assert.match(exportedHtml, /table\.ap-tbl-grid/, 'the exported stylesheet defines the preset')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 3400)) })
  assert.ok(beatCalls() >= 1, 'the open panel polls the heartbeat')
  assert.equal(stateCalls(), 1, 'an unchanged signature does not pull the full state again')
  signalChanged = true
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 3400)) })
  assert.ok(stateCalls() >= 2, 'a changed signature pulls the full state')
  await act(async () => { pollRoot.unmount() })
  console.log('ok  poll asks the heartbeat first and only pulls state on change')
}

// A frequency table of a categorical variable is one row per category, and
// people run those on 3000-case files: drawing every row made the panel slow and
// the page unreadably large. The first screenful is what anyone reads, so the
// panel draws 200 rows and offers the rest -- while CSV and exports stay whole.
{
  const bigHost = window.document.createElement('div')
  window.document.body.appendChild(bigHost)
  const bigRoot = createRoot(bigHost)
  const bigRows = [['', 'N', 'Percent']]
  for (let index = 1; index <= 300; index += 1) bigRows.push(['取值' + index, String(index), ((index / 300) * 100).toFixed(1)])
  const bigState = {
    id: 'session-test',
    version: '0.29.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/big.sav', name: 'big.sav', caseCount: 300, variables: [] },
    items: [{ id: 'run-1-0', kind: 'table', title: '大表', table: { caption: '大表', matrix: bigRows }, runId: 1 }],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    signal: { id: 'session-test', items: 1 },
  }
  window.fetch = async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: bigState.signal } : { ok: true, state: bigState }),
  })
  globalThis.fetch = window.fetch
  await act(async () => {
    bigRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  const outputTab = [...bigHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    outputTab.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const table = bigHost.querySelector('.ap-table-block table')
  assert.ok(table, 'the big table is drawn')
  const drawnRows = table.querySelectorAll('tr').length
  assert.equal(drawnRows, 201, 'a 300-row table draws 200 body rows plus the header, got ' + drawnRows)
  const note = bigHost.querySelector('.ap-table-more')
  assert.match(note.textContent, /共 300 行/, 'the note says how many rows the table really has')
  assert.match(note.textContent, /先画前 200 行/, 'and that the panel drew only the first screenful')
  const expand = [...note.querySelectorAll('button')].find((node) => node.textContent === '显示全部')
  assert.ok(expand, 'the rest is one click away')
  await act(async () => {
    expand.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const allRows = bigHost.querySelectorAll('.ap-table-block table tr').length
  assert.equal(allRows, 301, '显示全部 draws every row, got ' + allRows)
  const collapse = [...bigHost.querySelectorAll('.ap-table-more button')].find((node) => node.textContent === '只显示前 200 行')
  assert.ok(collapse, 'and there is a way back to the short table')
  await act(async () => {
    collapse.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(bigHost.querySelectorAll('.ap-table-block table tr').length, 201, 'collapsing goes back to 200 rows')
  assert.equal(Boolean(bigHost.querySelector('.ap-status .ap-chip')), false, 'a full dataset gets no truncation chip')
  await act(async () => { bigRoot.unmount() })
  console.log('ok  a big table draws 200 rows and offers the rest')

  // 显示全部 on a 3000-row table must not put 3000 rows in the DOM. jsdom has no
  // layout, so the windowed renderer cannot measure its box and has to fall back
  // to the whole table -- that fallback is the contract, and it is what the
  // client does in a panel that is hidden as well. The window math itself is
  // asserted directly below.
  {
    const rows = [['', 'N', 'Percent']]
    const body = []
    for (let index = 1; index <= 3000; index += 1) {
      rows.push(['取值' + index, String(index), ((index / 3000) * 100).toFixed(1)])
      body.push(`<tr><td>取值${index}</td><td>${index}</td><td>${((index / 3000) * 100).toFixed(1)}</td></tr>`)
    }
    const tableHtml = `<table><caption>大表</caption><tbody><tr><th></th><th>N</th><th>Percent</th></tr>${body.join('')}</tbody></table>`

    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    const bigRoot = createRoot(host)
    const state = {
      id: 'session-test',
      version: '0.48.0',
      engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: { sourcePath: '/tmp/huge.sav', name: 'huge.sav', caseCount: 3000, variables: [] },
      items: [{ id: 'run-1-0', kind: 'table', title: '大表', table: { caption: '大表', matrix: rows, html: tableHtml }, runId: 1 }],
      importNotes: [],
      log: [],
      mrSets: [],
      splitBy: [],
      history: { undo: 0, redo: 0 },
      tableStyle: 'three-line',
      maxExportRows: 5000,
      signal: { id: 'session-test', items: 1 },
    }
    window.fetch = async (url) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: state.signal } : { ok: true, state }),
    })
    globalThis.fetch = window.fetch
    await act(async () => {
      bigRoot.render(React.createElement(registered.tabs[0].component, props))
      await new Promise((resolve) => setTimeout(resolve, 150))
    })
    const outputTab = [...host.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
    await act(async () => {
      outputTab.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    // (a) the first paint is the 200-row preview, not the whole table.
    const firstRows = host.querySelectorAll('.ap-table-block table tr').length
    assert.equal(firstRows, 201, 'a 3000-row table first paints 200 body rows plus the header, got ' + firstRows)
    assert.ok(hooks.VIRT_TABLE_MIN === 200, 'the windowing threshold is 200 body rows')
    // The window math never asks for thousands of rows at once.
    const head = hooks.virtualWindow(3000, 0, 520, 26, 10)
    assert.ok(head.start === 0 && head.end - head.start < 100, 'a 520px viewport shows a screenful, got ' + (head.end - head.start))
    const deep = hooks.virtualWindow(3000, 26 * 2500, 520, 26, 10)
    assert.ok(deep.start > 2400 && deep.end - deep.start < 100, 'a scrolled window stays small and follows the offset')
    // Boundaries of the window itself: an empty table, a one-row table, a scroll
    // offset past the end, and a viewport the browser reports as 0 (a hidden
    // panel) must all stay inside [0, total] and never draw nothing.
    const bounds = [
      [0, 0, 520],
      [1, 0, 520],
      [1, 26 * 5, 520],
      [3000, 26 * 3000, 520],
      [3000, -50, 520],
      [3000, 0, 0],
      [3000, 0, 26],
    ]
    for (const [total, top, viewport] of bounds) {
      const window = hooks.virtualWindow(total, top, viewport)
      assert.ok(window.start >= 0 && window.start <= total,
        `start ${window.start} is inside [0, ${total}] at top=${top}`)
      assert.ok(window.end <= total, `end ${window.end} is inside [0, ${total}] at top=${top}`)
      // A table with no body rows draws nothing, and that is the answer: any
      // other total must yield at least one row.
      assert.equal(window.end > window.start, total > 0,
        `the window is ${total > 0 ? 'non-empty' : 'empty'} for ${total} rows at top=${top}`)
    }
    // A footnote is table furniture, not a body row: windowing must not count it
    // as data or drop it out of the drawn table.
    const footHtml = hooks.matrixHtml([['', 'N'], ['a', '1'], ['b', '2']], 'ap-tbl-three', { footnote: '注：示例' }, 0)
    const footSplit = hooks.splitTableHtml(footHtml)
    assert.equal(footSplit.body.length, 2, 'the footnote row is not counted as body data')
    assert.match(footSplit.tail, /<tfoot>/, 'the footnote stays pinned under the window')
    const expand = [...host.querySelectorAll('.ap-table-more button')].find((node) => node.textContent === '显示全部')
    assert.ok(expand, 'the rest is one click away')
    await act(async () => {
      expand.click()
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    // 硬要求：量不到容器高度（jsdom 没有布局）时退回整表，而不是画 0 行。
    assert.equal(
      host.querySelectorAll('.ap-table-block table tr').length,
      3001,
      'without a measurable box the whole table is drawn, never an empty window',
    )
    assert.equal(host.querySelectorAll('.ap-tbl-spacer').length, 0, 'the fallback has no spacer rows')
    assert.match(host.querySelector('.ap-table-more').textContent, /正在显示全部 3000 行/, 'the note still says all rows are shown')
    await act(async () => { bigRoot.unmount() })

    // With a measurable box the same table is drawn as a window, and the copy /
    // download / export paths still see all 3000 rows (they read the matrix and
    // the original html string, not this DOM).
    const realRect = window.Element.prototype.getBoundingClientRect
    window.Element.prototype.getBoundingClientRect = function measureRect() {
      if (this.classList?.contains('ap-tbl-vscroll')) {
        return { x: 0, y: 0, width: 600, height: 560, top: 0, left: 0, right: 600, bottom: 560, toJSON() {} }
      }
      return realRect.call(this)
    }
    const virtHost = window.document.createElement('div')
    window.document.body.appendChild(virtHost)
    const virtRoot = createRoot(virtHost)
    try {
      await act(async () => {
        virtRoot.render(React.createElement(registered.tabs[0].component, props))
        await new Promise((resolve) => setTimeout(resolve, 150))
      })
      const virtTab = [...virtHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
      await act(async () => {
        virtTab.click()
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
      const virtExpand = [...virtHost.querySelectorAll('.ap-table-more button')].find((node) => node.textContent === '显示全部')
      await act(async () => {
        virtExpand.click()
        await new Promise((resolve) => setTimeout(resolve, 60))
      })
      const scroller = virtHost.querySelector('.ap-tbl-vscroll')
      assert.ok(scroller, 'a measurable long table gets a scroller of its own')
      assert.equal(scroller.style.maxHeight, '520px', 'the scroller is capped at the viewport height')
      assert.ok(scroller.querySelector('table.ap-tbl-three'), 'the table preset class survives the windowed render')
      const windowRows = () => scroller.querySelectorAll('tbody tr').length
      assert.ok(windowRows() < 200, 'the expanded table draws a window, got ' + windowRows() + ' rows')
      // The drawn rows must be exactly what virtualWindow asks for, not merely
      // "fewer than the table": a renderer that hard-codes a different size would
      // still pass the loose check above.
      const drawnBody = [...scroller.querySelectorAll('tbody tr')]
        .filter((row) => !row.classList.contains('ap-tbl-spacer')).length - 1
      const expectedWindow = hooks.virtualWindow(3000, 0, 520, 26, 10)
      assert.equal(
        drawnBody,
        expectedWindow.end - expectedWindow.start,
        `the first window draws virtualWindow's rows (drawn ${drawnBody}, expected ${expectedWindow.end - expectedWindow.start})`,
      )

      // (b) the two spacer rows hold the scrollbar at the real length, and the
      // window follows the offset.
      Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => 26 * 2500, set: () => {} })
      await act(async () => {
        scroller.dispatchEvent(new window.Event('scroll', { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
      const spacers = [...scroller.querySelectorAll('tr.ap-tbl-spacer')]
      assert.equal(spacers.length, 2, 'a spacer row sits above and below the window')
      const spacerPx = (row) => Number(String(row.querySelector('td')?.getAttribute('style') ?? '').match(/height:(\d+)px/)?.[1] ?? 0)
      const topPx = spacerPx(spacers[0])
      const bottomPx = spacerPx(spacers[1])
      const drawnRows = scroller.querySelectorAll('tbody tr').length - 1 - 2
      assert.equal(
        topPx + drawnRows * 26 + bottomPx,
        3000 * 26,
        `spacers plus drawn rows must add up to the real row count (top ${topPx}, drawn ${drawnRows}, bottom ${bottomPx})`,
      )
      assert.ok(topPx > 60000 && bottomPx > 5000, 'the spacers cover the rows outside the window')
      const inner = scroller.querySelector('.ap-tbl-vbody').innerHTML
      assert.match(inner, /取值2[45]\d\d/, 'the window moved to the scrolled region')
      assert.equal(/<td>取值1<\/td>/.test(inner), false, 'the first row is no longer in the DOM')
      assert.equal(
        scroller.querySelectorAll('td.ap-num').length,
        drawnRows * 2,
        'the scrolled-in rows keep the numeric alignment class',
      )

      // (c) 复制 CSV / 下载 CSV still see every row.
      let copied = null
      Object.defineProperty(window.navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { copied = text } },
      })
      const copyButton = [...virtHost.querySelectorAll('.ap-tool')].find((node) => node.textContent === '复制 CSV')
      assert.ok(copyButton, 'the table still offers 复制 CSV')
      await act(async () => {
        copyButton.click()
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
      assert.ok(copied, '复制 CSV wrote to the clipboard')
      assert.equal(copied.split('\n').length, 3001, 'the copied CSV carries all 3000 body rows, got ' + copied.split('\n').length)
      assert.match(copied, /取值3000,3000,/, 'the last row is in the copied CSV')
      delete window.navigator.clipboard

      const downloaded = []
      const realCreate = window.URL.createObjectURL
      const realGlobalUrl = globalThis.URL
      globalThis.URL = window.URL
      window.URL.createObjectURL = (blob) => { downloaded.push(blob); return 'blob:stub-csv' }
      const realClick = window.HTMLAnchorElement.prototype.click
      window.HTMLAnchorElement.prototype.click = function noop() {}
      const downloadButton = [...virtHost.querySelectorAll('.ap-tool')].find((node) => node.textContent === '下载 CSV')
      await act(async () => {
        downloadButton.click()
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
      window.URL.createObjectURL = realCreate
      globalThis.URL = realGlobalUrl
      window.HTMLAnchorElement.prototype.click = realClick
      assert.equal(downloaded.length, 1, '下载 CSV produced one file')
      const downloadedCsv = await downloaded[0].text()
      assert.equal(downloadedCsv.split('\n').length, 3001, 'the downloaded CSV carries all 3000 body rows')

      // The HTML export reads item.table.html, not the window in the DOM.
      const exported = []
      globalThis.URL = window.URL
      window.URL.createObjectURL = (blob) => { exported.push(blob); return 'blob:stub-html' }
      window.HTMLAnchorElement.prototype.click = function noop() {}
      const fileMenu = [...virtHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === '文件')
      await act(async () => {
        fileMenu.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      const htmlEntry = [...virtHost.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent === '导出输出为 HTML…')
      await act(async () => {
        htmlEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      window.URL.createObjectURL = realCreate
      globalThis.URL = realGlobalUrl
      window.HTMLAnchorElement.prototype.click = realClick
      assert.equal(exported.length, 1, 'the HTML export produced one file')
      const exportedHtml = await exported[0].text()
      const exportedRows = (exportedHtml.match(/<tr\b/g) ?? []).length
      assert.equal(exportedRows, 3001, 'the exported HTML carries all 3000 body rows, got ' + exportedRows)
      assert.match(exportedHtml, /取值3000/, 'the last row is in the exported HTML')
      await act(async () => { virtRoot.unmount() })
    } finally {
      window.Element.prototype.getBoundingClientRect = realRect
    }
    console.log('ok  a 3000-row table renders as a window and CSV/export keep every row')
  }

  // (d) a table at or under the threshold keeps the plain whole-table render:
  // 150 rows are all drawn, with no scroller and no spacers around them.
  {
    const smallHost = window.document.createElement('div')
    window.document.body.appendChild(smallHost)
    const smallRoot = createRoot(smallHost)
    const rows = [['', 'N']]
    for (let index = 1; index <= 150; index += 1) rows.push(['取值' + index, String(index)])
    const state = {
      id: 'session-test',
      version: '0.48.0',
      engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: { sourcePath: '/tmp/small.sav', name: 'small.sav', caseCount: 150, variables: [] },
      items: [{
        id: 'run-1-0',
        kind: 'table',
        title: '小表',
        table: {
          caption: '小表',
          matrix: rows,
          html: `<table><tbody><tr><th></th><th>N</th></tr>${rows.slice(1).map((row) => `<tr><td>${row[0]}</td><td>${row[1]}</td></tr>`).join('')}</tbody></table>`,
        },
        runId: 1,
      }],
      importNotes: [],
      log: [],
      mrSets: [],
      splitBy: [],
      history: { undo: 0, redo: 0 },
      tableStyle: 'three-line',
      signal: { id: 'session-test', items: 1 },
    }
    window.fetch = async (url) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: state.signal } : { ok: true, state }),
    })
    globalThis.fetch = window.fetch
    await act(async () => {
      smallRoot.render(React.createElement(registered.tabs[0].component, props))
      await new Promise((resolve) => setTimeout(resolve, 150))
    })
    const smallTab = [...smallHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
    await act(async () => {
      smallTab.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    assert.equal(smallHost.querySelectorAll('.ap-table-block table tr').length, 151, 'a 150-row table is drawn whole')
    assert.equal(smallHost.querySelector('.ap-tbl-vscroll'), null, 'a small table gets no scroller')
    assert.equal(smallHost.querySelectorAll('.ap-tbl-spacer').length, 0, 'and no spacer rows')
    assert.equal(smallHost.querySelector('.ap-table-more'), null, 'and no 显示全部 button, because nothing is hidden')
    await act(async () => { smallRoot.unmount() })
    console.log('ok  a table under the windowing threshold still renders whole')
  }
}

// A truncated dataset (more cases than "数据视图最多载入个案数") looks exactly
// like a small one, so the panel has to say it, and say that the numbers below
// were computed on everything.
{
  const cutHost = window.document.createElement('div')
  window.document.body.appendChild(cutHost)
  const cutRoot = createRoot(cutHost)
  const cutState = {
    id: 'session-test',
    version: '0.31.2',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/huge.sav', name: 'huge.sav', caseCount: 200000, truncated: true, variables: [{ name: 'x', type: 'numeric' }] },
    items: [],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    signal: { id: 'session-test', items: 0 },
    cwd: '/tmp',
  }
  window.fetch = async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: cutState.signal } : { ok: true, state: cutState }),
  })
  globalThis.fetch = window.fetch
  await act(async () => {
    cutRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  const chip = cutHost.querySelector('.ap-status .ap-chip')
  assert.ok(chip, 'a truncated dataset gets a chip in the status bar')
  assert.match(chip.textContent, /截断显示 200000 例/, 'the chip says how many cases are on screen')
  assert.match(chip.title, /分析、保存与导出仍在完整数据上跑/, 'and that the analysis used everything')
  assert.match(chip.title, /设置 → 选项… 可改/, 'the chip points at the menu item that exists')
  assert.equal(chip.title.includes('统计分析'), false, 'the removed settings page is not named')
  await act(async () => { cutRoot.unmount() })
  console.log('ok  a truncated dataset says so in the status bar')
}

// The other half of the big-table cap: PSPP hands us the table as HTML, and it
// cannot be sliced by structure. Counting <tr starts and closing the table keeps
// the header, the colgroup and the widths, which is what makes it readable.
{
  const rows = []
  for (let index = 1; index <= 300; index += 1) rows.push(`<tr><td>取值${index}</td><td>${index}</td></tr>`)
  const html = `<table class="x"><colgroup><col style="width:120px"></colgroup>`
    + '<thead><tr><th>值</th><th>N</th></tr></thead><tbody>'
    + rows.join('')
    + '</tbody></table>'
  const cut = hooks.truncateTableHtml(html, 200)
  assert.equal(cut.total, 300, 'the note counts body rows, not the header')
  assert.equal(cut.shown, 200, 'the panel draws 200 of them')
  assert.equal((cut.html.match(/<tr\b/gi) ?? []).length, 201, 'header plus 200 body rows survive the cut')
  assert.ok(cut.html.trimEnd().endsWith('</table>'), 'the table is closed so the browser can parse it')
  assert.ok(cut.html.includes('<colgroup><col style="width:120px"></colgroup>'), 'the column widths are kept')
  assert.ok(cut.html.includes('<th>值</th>'), 'so is the header')
  assert.equal(cut.html.includes('取值201'), false, 'nothing past the limit leaks through')
  const whole = hooks.truncateTableHtml(html, 0)
  assert.equal(whole.total, 300, 'a zero limit means no cut')
  assert.equal((whole.html.match(/<tr\b/gi) ?? []).length, 301, 'the whole table comes back')
  const small = hooks.truncateTableHtml('<table><tr><th>a</th></tr><tr><td>1</td></tr></table>', 200)
  assert.equal(small.shown, 1, 'a small table is left alone')
  assert.equal(small.html.includes('</table>'), true)

  // PSPP's real shape: the header sits in <tbody> as the first row of <th>s.
  const psppRows = []
  for (let index = 1; index <= 301; index += 1) psppRows.push(`<tr><td>${index}</td><td>${index}</td></tr>`)
  const psppHtml = '<table> <caption>x</caption> <tbody> <tr> <th></th> <th></th> <th>Frequency</th> </tr>'
    + psppRows.join('') + ' </tbody> </table>'
  const psppCut = hooks.truncateTableHtml(psppHtml, 200)
  assert.equal(psppCut.total, 301, 'the header row is not counted as a body row')
  assert.equal((psppCut.html.match(/<tr\b/gi) ?? []).length, 201, 'the header row survives with 200 body rows')
  assert.ok(psppCut.html.includes('<caption>x</caption>'), 'the caption is above the cut and stays')

  // A table with no header row at all must not lose a data row.
  const bare = '<table><tbody>' + psppRows.join('') + '</tbody></table>'
  const bareCut = hooks.truncateTableHtml(bare, 200)
  assert.equal(bareCut.total, 301, 'no header means every row is a body row')
  assert.equal((bareCut.html.match(/<tr\b/gi) ?? []).length, 200, 'exactly the limit is drawn')

  // Two leading header rows (a crosstab's column groups) both stay.
  const twoHeads = '<table><tbody><tr><th>x</th><th>a</th><th>b</th></tr><tr><th></th><th>N</th><th>N</th></tr>'
    + psppRows.join('') + '</tbody></table>'
  const twoCut = hooks.truncateTableHtml(twoHeads, 200)
  assert.equal(twoCut.total, 301, 'both header rows are excluded from the count')
  assert.equal((twoCut.html.match(/<tr\b/gi) ?? []).length, 202, 'and both are drawn')
}

// The host wraps state as { ok, state }, but a stub (or a host that grows a
// different envelope) may hand the state itself. Refusing that shape painted an
// empty panel while the data sat right there in the response -- the Windows
// verifier hit exactly this and could not tell whether the panel was broken.
{
  const bareHost = window.document.createElement('div')
  window.document.body.appendChild(bareHost)
  const bareRoot = createRoot(bareHost)
  const bareState = {
    id: 'session-test',
    version: '0.31.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/bare.sav', name: 'bare.sav', caseCount: 7, variables: [
      { name: 'score', label: '得分', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right' },
    ] },
    items: [{ id: 'run-1-0', kind: 'table', title: '裸状态', table: { caption: '裸状态', matrix: [['', 'N'], ['score', '7']] }, runId: 1 }],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    signal: { id: 'session-test', items: 1 },
  }
  // No envelope at all: the state object is the whole body.
  window.fetch = async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: bareState.signal } : bareState),
  })
  globalThis.fetch = window.fetch
  await act(async () => {
    bareRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  assert.match(bareHost.textContent, /7 个个案/, 'a bare state object is accepted, not painted as an empty panel')
  assert.ok([...bareHost.querySelectorAll('.ap-grid thead th .ap-head-label')].some((node) => node.textContent === '得分'),
    'and its variables reach the header')
  // A body that is neither shape must fail loudly rather than silently empty.
  window.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) })
  globalThis.fetch = window.fetch
  assert.throws(() => hooks.stateOf({ ok: true }), /形状不认识/, 'an unrecognisable answer is reported')
  assert.equal(hooks.stateOf({ ok: true, state: bareState }).id, 'session-test', 'the wrapped shape still wins')
  await act(async () => { bareRoot.unmount() })
  console.log('ok  the state envelope is read either way and refuses anything else')
}

// SPSS's menu bar works without the mouse. Two Windows users hit this trying to
// drive the panel from a screenshot: there was no keyboard path into the menus
// at all, so a miscalculated click meant nothing happened.
{
  const menuHost = window.document.createElement('div')
  window.document.body.appendChild(menuHost)
  const menuRoot = createRoot(menuHost)
  const menuState = {
    id: 'session-test',
    version: '0.30.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/a.sav',
      name: 'a.sav',
      caseCount: 5,
      variables: [
        { name: 'x', label: '测试标签', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right' },
        { name: 'y', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right' },
      ],
    },
    items: [
      { id: 'run-1-0', kind: 'table', title: '第一张', table: { caption: '第一张', matrix: [['', 'N'], ['x', '5']] }, runId: 1 },
      { id: 'run-2-0', kind: 'table', title: '第二张', table: { caption: '第二张', matrix: [['', 'N'], ['y', '5']] }, runId: 2 },
    ],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    signal: { id: 'session-test', items: 2 },
  }
  window.fetch = async (url) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(String(url).includes('api/heartbeat') ? { ok: true, signal: menuState.signal } : { ok: true, state: menuState }),
  })
  globalThis.fetch = window.fetch
  await act(async () => {
    menuRoot.render(React.createElement(registered.tabs[0].component, props))
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  // SPSS prints the variable label under the name in the header; a sheet of
  // x/y means nothing without it.
  const headLabels = [...menuHost.querySelectorAll('.ap-grid thead th .ap-head-label')].map((node) => node.textContent)
  assert.deepEqual(headLabels, ['测试标签'], 'only the labelled variable gets a second header line')
  assert.ok([...menuHost.querySelectorAll('.ap-grid thead th .ap-head-name')].some((node) => node.textContent === 'x'),
    'the variable name stays on the first line')
  const key = (name, init = {}) => new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  await act(async () => {
    window.dispatchEvent(key('f', { altKey: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.ok(menuHost.querySelector('.ap-menu-pop'), 'Alt+F drops the 文件 menu')
  const firstItem = window.document.activeElement
  assert.ok(menuHost.querySelector('.ap-menu-pop')?.contains(firstItem), 'the first entry takes focus')
  await act(async () => {
    window.dispatchEvent(key('ArrowDown'))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.notEqual(window.document.activeElement, firstItem, 'ArrowDown moves through the entries')
  await act(async () => {
    window.dispatchEvent(key('Escape'))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(menuHost.querySelector('.ap-menu-pop'), null, 'Escape closes the menu')
  // Alt+V had no mnemonic, so the view menu was the one menu a keyboard could not
  // reach. The quick-chart group was a leaf: its five entries were defined under
  // `items`, which the renderer does not read, so they were unreachable too.
  await act(async () => {
    window.dispatchEvent(key('v', { altKey: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const viewMenu = menuHost.querySelector('.ap-menu-pop')
  assert.ok(viewMenu, 'Alt+V drops the 视图 menu')
  assert.match(viewMenu.textContent, /显示值标签/, 'the view menu really opened')
  await act(async () => {
    window.dispatchEvent(key('Escape'))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const chartButton = [...menuHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === '图形')
  await act(async () => {
    chartButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const chartPop = menuHost.querySelector('.ap-menu-pop')
  const quick = [...chartPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('快速图形'))
  await act(async () => {
    quick?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.deepEqual(
    [...(quick?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent),
    ['柱状图', '直方图', '箱线图', '饼图', '折线图'],
    'the quick-chart group opens and lists its five charts',
  )
  await act(async () => {
    window.dispatchEvent(key('Escape'))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const analyseButton = [...menuHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === '分析')
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop = menuHost.querySelector('.ap-menu-pop')
  const correlate = [...analysePop.querySelectorAll('button')].find((node) => node.textContent.startsWith('相关'))
  await act(async () => {
    correlate.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    correlate.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.ok([...analysePop.querySelectorAll('.ap-sub-pop button')].some((node) => node.textContent.startsWith('偏相关')),
    'partial correlation sits under 相关, where SPSS and the docs put it')
  const limits = [...analysePop.querySelectorAll('button')].find((node) => node.textContent.startsWith('受引擎限制的功能'))
  const limitsText = limits?.parentElement?.querySelector('.ap-sub-pop')?.textContent ?? ''
  assert.doesNotMatch(limitsText, /偏相关/, 'partial correlation is no longer listed as an engine limitation')
  // 生存分析这一组现在有两件：KM 由插件算曲线，Cox 由插件拟合偏似然。
  const survivalGroup = [...analysePop.querySelectorAll('button')].find((node) => node.textContent.startsWith('生存分析'))
  await act(async () => {
    survivalGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const survivalItems = [...(survivalGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent)
  assert.ok(survivalItems.some((text) => text.startsWith('Kaplan–Meier')), `the survival group lists Kaplan–Meier, got ${JSON.stringify(survivalItems)}`)
  assert.ok(survivalItems.some((text) => text.startsWith('Cox 回归')), `and Cox regression, got ${JSON.stringify(survivalItems)}`)
  assert.doesNotMatch(limitsText, /生存分析（KM \/ Cox）/, 'survival analysis is no longer advertised as an engine limitation')
  const coxItem = [...(survivalGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('Cox 回归'))
  await act(async () => {
    coxItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const coxDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(coxDialog, 'the Cox dialog opens from the menu')
  assert.match(coxDialog.textContent, /Cox 回归（比例风险）/, 'the dialog is titled like the procedure')
  assert.match(coxDialog.textContent, /生存时间（必选，数值）/, 'and asks for the survival time')
  assert.match(coxDialog.textContent, /事件指示（必选：0 = 删失，非 0 = 事件）/, 'and for the event indicator')
  assert.match(coxDialog.textContent, /分层（可留空）/, 'and offers a stratification box')
  assert.match(coxDialog.textContent, /（不分层）/, 'which defaults to no strata')
  assert.match(coxDialog.textContent, /分层让每一层有自己的基线风险/, 'and explains what stratifying buys you')
  const coxOk = [...coxDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(coxOk.disabled, true, 'nothing is fitted until the three choices are made')
  const coxCancel = [...coxDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    coxCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal([...menuHost.querySelectorAll('.ap-modal')].length, 0, 'and it closes again')
  assert.match(clientSource, /api\('api\/cox', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/cox')
  assert.match(clientSource, /covariates: chosen,[\s\S]{0,200}\.\.\.\(strata \? \{ strata \} : \{\}\)/, 'sending the three choices plus the optional strata')
  assert.match(clientSource, /\.\.\.\(start \? \{ start \} : \{\}\)/, 'and the optional interval start')
  // 竞争风险：同一组里第三件。状态变量用 0 表示删失，所以只要时间、状态与可选分组。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const survivalPop2 = menuHost.querySelector('.ap-menu-pop')
  const survivalGroup2 = [...survivalPop2.querySelectorAll('button')].find((node) => node.textContent.startsWith('生存分析'))
  await act(async () => {
    survivalGroup2?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const survivalItems2 = [...(survivalGroup2?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent)
  assert.ok(survivalItems2.some((text) => text.startsWith('竞争风险')), `the survival group lists competing risks, got ${JSON.stringify(survivalItems2)}`)
  const competingItem = [...(survivalGroup2?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('竞争风险'))
  await act(async () => {
    competingItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const competingDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(competingDialog, 'the competing-risks dialog opens from the menu')
  assert.match(competingDialog.textContent, /竞争风险（累积发生率）/, 'the dialog is titled like the procedure')
  assert.match(competingDialog.textContent, /随访时间（必选，数值）/, 'and asks for the follow-up time')
  assert.match(competingDialog.textContent, /状态（必选：0 = 删失，其他码 = 原因）/, 'and for the status variable')
  assert.match(competingDialog.textContent, /分组（可留空）/, 'and offers a grouping box')
  assert.match(competingDialog.textContent, /Aalen/, 'and names the estimator')
  assert.match(competingDialog.textContent, /不是 Gray 的次分布检验/, 'and says which test it is not')
  const competingOk = [...competingDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(competingOk.disabled, true, 'nothing runs until both required choices are made')
  const competingCancel = [...competingDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    competingCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal([...menuHost.querySelectorAll('.ap-modal')].length, 0, 'and it closes again')
  assert.match(clientSource, /api\('api\/competing', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/competing')
  // 生命表：同一组里第四件。PSPP 没有 SURVIVAL，整张表在插件里算，所以对话框
  // 只问时间、状态、可选分组与可选区间宽度。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const survivalPop3 = menuHost.querySelector('.ap-menu-pop')
  const survivalGroup3 = [...survivalPop3.querySelectorAll('button')].find((node) => node.textContent.startsWith('生存分析'))
  await act(async () => {
    survivalGroup3?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const lifeItem = [...(survivalGroup3?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('生命表'))
  assert.ok(lifeItem, 'the survival group lists life tables')
  await act(async () => {
    lifeItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const lifeDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(lifeDialog, 'the life-table dialog opens from the menu')
  assert.match(lifeDialog.textContent, /^生命表/, `the dialog is titled like the procedure: ${lifeDialog.textContent.slice(0, 40)}`)
  assert.match(lifeDialog.textContent, /随访时间（必选，数值）/, 'and asks for the follow-up time')
  assert.match(lifeDialog.textContent, /状态（必选：0 = 删失，其他 = 事件）/, 'and for the status variable')
  assert.match(lifeDialog.textContent, /区间宽度/, 'and offers an interval width')
  const lifeWidth = lifeDialog.querySelector('input[type="number"]')
  assert.ok(lifeWidth, 'the interval width is a number field')
  assert.equal(lifeWidth.getAttribute('placeholder'), '留空 = 自动', 'whose placeholder says what an empty box means')
  assert.match(lifeDialog.textContent, /生命表把区间内的删失按半个个案算/, 'and warns about the actuarial assumption')
  const lifeOk = [...lifeDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(lifeOk.disabled, true, 'nothing runs until the two required choices are made')
  const lifeCancel = [...lifeDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    lifeCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal([...menuHost.querySelectorAll('.ap-modal')].length, 0, 'and it closes again')
  assert.match(clientSource, /api\('api\/lifetable', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/lifetable')
  // 生存时间的均值与百分位：同一组菜单下的下一个过程，只出表不出图。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const meansPop = menuHost.querySelector('.ap-menu-pop')
  const meansGroup = [...meansPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('生存分析'))
  await act(async () => {
    meansGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const meansItem = [...(meansGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('均值与百分位'))
  assert.ok(meansItem, 'the survival group lists the means and percentiles procedure')
  await act(async () => {
    meansItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const meansDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(meansDialog, 'the means dialog opens from the menu')
  assert.match(meansDialog.textContent, /^生存时间的均值与中位数/, 'the dialog is titled like the SPSS table')
  assert.match(meansDialog.textContent, /事件（必选：0 = 删失，非 0 = 事件）/, 'it asks for the event indicator')
  assert.match(meansDialog.textContent, /均值是限制均值/, 'and says the mean is restricted')
  assert.match(meansDialog.textContent, /Klein–Moeschberger/, 'and names the variance formula')
  assert.match(meansDialog.textContent, /曲线没降到 25%/, 'and explains the not-reached percentiles')
  const meansOk = [...meansDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(meansOk.disabled, true, 'nothing runs before both variables are chosen')
  const meansCancel = [...meansDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    meansCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal([...menuHost.querySelectorAll('.ap-modal')].length, 0, 'and it closes again')
  assert.match(clientSource, /api\('api\/survivalMeans', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/survivalMeans')
  // Cox 的起始时间下拉：给了就是时依协变量，每行一个区间。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const coxIntervalPop = menuHost.querySelector('.ap-menu-pop')
  const coxIntervalGroup = [...coxIntervalPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('生存分析'))
  await act(async () => {
    coxIntervalGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const coxIntervalItem = [...(coxIntervalGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('Cox 回归'))
  assert.ok(coxIntervalItem, 'the survival group lists Cox regression')
  await act(async () => {
    coxIntervalItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const coxIntervalDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(coxIntervalDialog, 'the Cox dialog opens from the menu')
  assert.match(coxIntervalDialog.textContent, /起始时间（可留空，时依协变量）/, 'and offers the interval start')
  assert.match(coxIntervalDialog.textContent, /（固定协变量）/, 'whose empty choice says fixed covariates')
  assert.match(coxIntervalDialog.textContent, /每一行就是区间（起始时间, 生存时间】/, 'and explains the counting process')
  const coxIntervalCancel = [...coxIntervalDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    coxIntervalCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal([...menuHost.querySelectorAll('.ap-modal')].length, 0, 'and it closes again')
  // 判别分析：PSPP 没有 DISCRIMINANT，四张表由插件拟合，菜单位置对标 SPSS 的分类。
  // 关掉对话框之后菜单是重新渲染的，早先抓到的 pop 已经脱开文档，得再点开一次。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop2 = menuHost.querySelector('.ap-menu-pop')
  const classifyGroup = [...analysePop2.querySelectorAll('button')].find((node) => node.textContent.startsWith('分类'))
  await act(async () => {
    classifyGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const classifyItems = [...(classifyGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent)
  assert.ok(classifyItems.some((text) => text.startsWith('判别')), `the classify group lists discriminant analysis, got ${JSON.stringify(classifyItems)}`)
  const discriminantItem = [...(classifyGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('判别'))
  await act(async () => {
    discriminantItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const discriminantDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(discriminantDialog, 'the discriminant dialog opens from the menu')
  assert.match(discriminantDialog.textContent, /判别分析/, 'the dialog is titled like the procedure')
  assert.match(discriminantDialog.textContent, /先验概率/, 'and offers the prior rule')
  const discriminantOk = [...discriminantDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(discriminantOk.disabled, true, 'nothing is fitted until a group and a variable are chosen')
  const discriminantCancel = [...discriminantDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    discriminantCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/discriminant', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/discriminant')
  // 多项 Logistic：PSPP 只做二分类，拟合在宿主侧，对话框只描述模型形状。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop3 = menuHost.querySelector('.ap-menu-pop')
  const regressionGroup = [...analysePop3.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const regressionItems = [...(regressionGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent)
  assert.ok(regressionItems.some((text) => text.startsWith('多项 Logistic')), `the regression group lists multinomial logistic, got ${JSON.stringify(regressionItems)}`)
  const multinomialItem = [...(regressionGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('多项 Logistic'))
  await act(async () => {
    multinomialItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const multinomialDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(multinomialDialog, 'the multinomial dialog opens from the menu')
  assert.match(multinomialDialog.textContent, /多项 Logistic 回归/, 'the dialog is titled like the procedure')
  assert.match(multinomialDialog.textContent, /参照类别/, 'and offers the reference category')
  assert.match(multinomialDialog.textContent, /牛顿法/, 'the hint says who fits the model')
  const multinomialOk = [...multinomialDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(multinomialOk.disabled, true, 'nothing is fitted until a dependent and a predictor are chosen')
  const multinomialCancel = [...multinomialDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    multinomialCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/multinomial', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/multinomial')
  assert.match(clientSource, /reference: reference\.trim\(\) === '' \? undefined : reference\.trim\(\)/, 'an empty reference box stays out of the request')
  // 有序 Logistic：比例优势模型。同一个「回归」组里紧跟着多项 Logistic，
  // 两者共用牛顿法的骨架，但这里没有参照类别——阈值就是切点。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop4 = menuHost.querySelector('.ap-menu-pop')
  const regressionGroup2 = [...analysePop4.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroup2?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const ordinalItems = [...(regressionGroup2?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].map((node) => node.textContent)
  assert.ok(ordinalItems.some((text) => text.startsWith('有序 Logistic')), `the regression group lists ordinal logistic, got ${JSON.stringify(ordinalItems)}`)
  const ordinalItem = [...(regressionGroup2?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('有序 Logistic'))
  await act(async () => {
    ordinalItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const ordinalDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(ordinalDialog, 'the ordinal dialog opens from the menu')
  assert.match(ordinalDialog.textContent, /有序 Logistic 回归/, 'the dialog is titled like the procedure')
  assert.match(ordinalDialog.textContent, /平行线检验/, 'and says the parallel-lines test decides whether the assumption holds')
  assert.doesNotMatch(ordinalDialog.textContent, /参照类别/, 'the proportional-odds model has no reference category')
  const ordinalOk = [...ordinalDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(ordinalOk.disabled, true, 'nothing is fitted until a dependent and a predictor are chosen')
  const ordinalCancel = [...ordinalDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    ordinalCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/ordinal', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/ordinal')
  // 泊松回归：计数因变量的对数连接模型，同样在宿主侧拟合。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop5 = menuHost.querySelector('.ap-menu-pop')
  const regressionGroup3 = [...analysePop5.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroup3?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const poissonItem = [...(regressionGroup3?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('泊松回归'))
  assert.ok(poissonItem, 'the regression group lists Poisson regression')
  await act(async () => {
    poissonItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const poissonDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(poissonDialog, 'the Poisson dialog opens from the menu')
  assert.match(poissonDialog.textContent, /泊松回归/, 'the dialog is titled like the procedure')
  assert.match(poissonDialog.textContent, /离散参数/, 'the hint explains what the dispersion parameter means')
  const poissonOk = [...poissonDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(poissonOk.disabled, true, 'nothing is fitted until a dependent and a predictor are chosen')
  const poissonCancel = [...poissonDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    poissonCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/poisson', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/poisson')
  // 权重估计：与泊松同一个回归组，多一个权重变量下拉。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop6 = menuHost.querySelector('.ap-menu-pop')
  const regressionGroup4 = [...analysePop6.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroup4?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const wlsItem = [...(regressionGroup4?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('权重估计'))
  assert.ok(wlsItem, 'the regression group lists weight estimation')
  await act(async () => {
    wlsItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const wlsDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(wlsDialog?.textContent ?? '', /权重估计/, 'the dialog is titled like the procedure')
  assert.match(wlsDialog.textContent, /权重变量/, 'and asks for the weight column')
  assert.match(wlsDialog.textContent, /0 或负数会被剔除/, 'and says what happens to bad weights')
  const wlsOk = [...wlsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(wlsOk.disabled, true, 'three choices are required before it can run')
  const wlsCancel = [...wlsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    wlsCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/wls', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/wls')
  // 分布计算器：在「实用程序」里（不依赖数据集，所以不像分析过程那样在分析菜单）。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const utilityButton = [...menuHost.querySelectorAll('.ap-menu-button')]
    .find((node) => node.textContent.startsWith('实用程序'))
  assert.ok(utilityButton, 'the menu bar has a utility menu')
  await act(async () => {
    utilityButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const utilityPop = menuHost.querySelector('.ap-menu-pop')
  const distributionItem = [...utilityPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('分布计算器'))
  assert.ok(distributionItem, 'the utility menu lists the distribution calculator')
  await act(async () => {
    distributionItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const distributionDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(distributionDialog?.textContent ?? '', /分布计算器/, 'the dialog is titled like the procedure')
  assert.match(distributionDialog.textContent, /点 x/, 'and asks for the point to evaluate')
  assert.match(distributionDialog.textContent, /累积概率/, 'and offers the quantile lookup')
  assert.match(distributionDialog.textContent, /正态（z）/, 'the normal distribution is the starting choice')
  assert.match(distributionDialog.textContent, /真实分布不需要自由度/, 'the hint says which distributions need parameters')
  const distributionOk = [...distributionDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(distributionOk.disabled, false, 'a point with a default value is enough to run')
  const distributionCancel = [...distributionDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    distributionCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/distribution', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/distribution')
  // 对应分析：在「分析 → 降维」里，与因子、快速聚类同一组。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePopCa = menuHost.querySelector('.ap-menu-pop')
  const dimensionGroup = [...analysePopCa.querySelectorAll('button')].find((node) => node.textContent.startsWith('降维'))
  await act(async () => {
    dimensionGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const correspondenceItem = [...(dimensionGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('对应分析'))
  assert.ok(correspondenceItem, 'the dimension group lists correspondence analysis')
  await act(async () => {
    correspondenceItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const correspondenceDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(correspondenceDialog?.textContent ?? '', /对应分析/, 'the dialog is titled like the procedure')
  assert.match(correspondenceDialog.textContent, /行变量/, 'and asks for the row variable')
  assert.match(correspondenceDialog.textContent, /列变量/, 'and for the column variable')
  assert.match(correspondenceDialog.textContent, /惯量 = 卡方 \/ 个案数/, 'and explains what inertia is')
  const correspondenceOk = [...correspondenceDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(correspondenceOk.disabled, true, 'two variables are required before it can run')
  const correspondenceCancel = [...correspondenceDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    correspondenceCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/correspondence', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/correspondence')

  // 多重对应分析：同一组「降维」菜单里，勾两个以上分类变量才能确定。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePopMca = menuHost.querySelector('.ap-menu-pop')
  const dimensionGroupMca = [...analysePopMca.querySelectorAll('button')].find((node) => node.textContent.startsWith('降维'))
  await act(async () => {
    dimensionGroupMca?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const mcaItem = [...(dimensionGroupMca?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('多重对应分析'))
  assert.ok(mcaItem, 'the dimension group lists multiple correspondence analysis')
  await act(async () => {
    mcaItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const mcaDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(mcaDialog?.textContent ?? '', /多重对应分析/, 'the dialog is titled like the procedure')
  assert.match(mcaDialog.textContent, /分类变量（两个起）/, 'and asks for two or more categorical variables')
  assert.match(mcaDialog.textContent, /已选 0 个变量/, 'and counts what has been picked')
  const mcaOk = [...mcaDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(mcaOk.disabled, true, 'one variable is not enough')
  const chips = [...mcaDialog.querySelectorAll('.ap-chip')]
  assert.ok(chips.length >= 2, 'the dialog offers the categorical variables as chips')
  await act(async () => {
    chips[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(mcaOk.disabled, true, 'still not enough with one chip')
  await act(async () => {
    chips[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(mcaOk.disabled, false, 'two variables enable the run button')
  assert.match(mcaDialog.textContent, /已选 2 个变量/, 'and the counter agrees')
  const mcaCancel = [...mcaDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    mcaCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/mca', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/mca')

  // 曲线估计：11 个模型一次全勾，Logistic 的上界可以留空。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePopCurveFit = menuHost.querySelector('.ap-menu-pop')
  const regressionGroupFit = [...analysePopCurveFit.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroupFit?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const curveItemFit = [...(regressionGroupFit?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('曲线估计'))
  assert.ok(curveItemFit, 'the regression group lists curve estimation')
  await act(async () => {
    curveItemFit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const curveDialogFit = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(curveDialogFit?.textContent ?? '', /曲线估计/, 'the dialog is titled like the procedure')
  assert.match(curveDialogFit.textContent, /已选 11 个模型/, 'all eleven models start checked')
  assert.match(curveDialogFit.textContent, /Logistic 上界 u/, 'the logistic bound is offered')
  assert.match(curveDialogFit.textContent, /原始尺度 R²/, 'and the original-scale R² is explained')
  const curveOkFit = [...curveDialogFit.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(curveOkFit.disabled, false, 'two numeric variables are enough to run')
  const curveCancelFit = [...curveDialogFit.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    curveCancelFit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/curve', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/curve')

  // 多维标度：降维组里的第二张图（经典解，勾几个数值变量就是几个维度）。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePopMds = menuHost.querySelector('.ap-menu-pop')
  const dimensionGroupMds = [...analysePopMds.querySelectorAll('button')].find((node) => node.textContent.startsWith('降维'))
  await act(async () => {
    dimensionGroupMds?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const mdsItem = [...(dimensionGroupMds?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('多维标度'))
  assert.ok(mdsItem, 'the dimension group lists multidimensional scaling')
  await act(async () => {
    mdsItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const mdsDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(mdsDialog?.textContent ?? '', /多维标度/, 'the dialog is titled like the procedure')
  assert.match(mdsDialog.textContent, /距离测度/, 'and asks for a distance measure')
  assert.match(mdsDialog.textContent, /经典多维标度/, 'and says which algorithm it uses')
  assert.match(mdsDialog.textContent, /已选 2 个变量/, 'two numeric variables start selected')
  const mdsOk = [...mdsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(mdsOk.disabled, false, 'two variables are enough')
  const mdsCancel = [...mdsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    mdsCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/mds', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/mds')

  // 对数线性：分析菜单里独立的一组，勾两个分类变量就能确定。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePopLoglin = menuHost.querySelector('.ap-menu-pop')
  const loglinGroup = [...analysePopLoglin.querySelectorAll('button')].find((node) => node.textContent.startsWith('对数线性'))
  assert.ok(loglinGroup, 'the analyse menu has a loglinear group')
  await act(async () => {
    loglinGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const loglinItem = [...(loglinGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('一般对数线性'))
  assert.ok(loglinItem, 'and offers the general log-linear dialog')
  await act(async () => {
    loglinItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const loglinDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(loglinDialog?.textContent ?? '', /一般对数线性分析/, 'the dialog is titled like the procedure')
  assert.match(loglinDialog.textContent, /交互项/, 'and offers interactions')
  // 这份夹具的两个变量都是 scale，没有分类变量，所以对话框一个因子都给不出来，
  // 确定按钮必须不可点——这比让用户点下去再吃一个 400 强。
  assert.equal(loglinDialog.querySelectorAll('.ap-chip').length, 0, 'an all-numeric dataset offers no factors')
  assert.match(loglinDialog.textContent, /已选 0 个因子/, 'so nothing is selected')
  assert.match(loglinDialog.textContent, /勾两个以上因子后可以加交互项/, 'and it says why there are no interactions')
  const loglinOk = [...loglinDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(loglinOk.disabled, true, 'without two factors there is nothing to fit')
  const loglinCancel = [...loglinDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    loglinCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/loglinear', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/loglinear')



  // 二阶段最小二乘：工具数不足时确定按钮不可点（识别不足是代数问题）。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const analysePop7 = menuHost.querySelector('.ap-menu-pop')
  const regressionGroup5 = [...analysePop7.querySelectorAll('button')].find((node) => node.textContent.startsWith('回归'))
  await act(async () => {
    regressionGroup5?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const tslsItem = [...(regressionGroup5?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])].find((node) => node.textContent.startsWith('二阶段最小二乘'))
  assert.ok(tslsItem, 'the regression group lists two-stage least squares')
  await act(async () => {
    tslsItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const tslsDialog = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(tslsDialog?.textContent ?? '', /二阶段最小二乘/, 'the dialog is titled like the procedure')
  assert.match(tslsDialog.textContent, /内生自变量/, 'it separates endogenous regressors')
  assert.match(tslsDialog.textContent, /工具变量/, 'from the instruments')
  assert.match(tslsDialog.textContent, /识别不足/, 'and explains what happens when there are too few instruments')
  const tslsOk = [...tslsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
  assert.equal(tslsOk.disabled, true, 'nothing is fitted until the sets are chosen')
  const tslsCancel = [...tslsDialog.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
  await act(async () => {
    tslsCancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(clientSource, /api\('api\/twostage', \{ sessionId, options: payload \}\)/, 'the dialog posts to api/twostage')

  // 「受引擎限制」里的 CURVEFIT 现在指向插件自算的曲线估计对话框。
  await act(async () => {
    analyseButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const curveFitPop = menuHost.querySelector('.ap-menu-pop')
  const curveFitLimits = [...curveFitPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('受引擎限制的功能'))
  await act(async () => {
    curveFitLimits?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const curveFitItem = [...(curveFitLimits?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('曲线估计（CURVEFIT）'))
  assert.ok(curveFitItem, 'the engine-limits group lists CURVEFIT')
  await act(async () => {
    curveFitItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const curveFitToast = menuHost.querySelector('.ap-toast')?.textContent ?? ''
  assert.doesNotMatch(curveFitToast, /尚未实现/, 'CURVEFIT is no longer called unimplemented')
  assert.match(curveFitToast, /11 个模型/, 'the notice says the plugin computes 11 models itself')
  assert.match(curveFitToast, /分析 → 回归 → 曲线估计/, 'and points at the built-in Curve Estimation dialog')

  // 「查找过程」：整条菜单路径可搜，选中即执行。路径是唯一的区分手段，
  // 所以断言里连「分析 → 回归 →」这一段也要对。
  const commands = hooks.flattenCommands([
    { label: '分析', items: [
      { label: '回归', sub: [
        { label: '线性…', action: () => {} },
        { label: '泊松回归…（计数因变量）', action: () => {} },
      ] },
      { sep: true },
      { label: '描述统计', sub: [{ label: '频率…', action: () => {} }] },
    ] },
    { label: '帮助', items: [{ label: '关于', action: () => {}, disabled: true }] },
  ])
  assert.equal(commands.length, 4, JSON.stringify(commands.map((entry) => entry.path)))
  assert.equal(commands[1].path, '分析 → 回归 → 泊松回归…（计数因变量）', commands[1].path)
  assert.equal(commands[3].disabled, true, 'a disabled entry stays disabled')
  const helpButton = [...menuHost.querySelectorAll('.ap-menu-button')].find((button) => button.textContent.startsWith('帮助'))
  assert.ok(helpButton, `help menu button: ${[...menuHost.querySelectorAll('.ap-menu-button')].map((b) => b.textContent).join('|')}`)
  await act(async () => {
    helpButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const helpPop = [...menuHost.querySelectorAll('.ap-menu-pop')].at(-1)
  const finderItem = [...helpPop.querySelectorAll('button')].find((node) => node.textContent.startsWith('查找过程'))
  assert.ok(finderItem, 'the help menu lists the procedure finder')
  await act(async () => {
    finderItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const finder = [...menuHost.querySelectorAll('.ap-finder')].at(-1)
  assert.ok(finder, 'the finder dialog opens')
  const finderInput = finder.querySelector('.ap-finder-input')
  assert.ok(finderInput, 'the finder has a search box')
  const typeInto = (node, text) => {
    const proto = node.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, text)
    node.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  await act(async () => {
    typeInto(finderInput, '泊松')
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const finderLive = [...menuHost.querySelectorAll('.ap-finder')].at(-1)
  const paths = [...finderLive.querySelectorAll('.ap-finder-row')].map((node) => node.textContent)
  assert.ok(paths.length >= 1 && paths.every((path) => path.includes('泊松')), JSON.stringify(paths))
  assert.match(paths[0], /分析 → 回归 → 泊松回归/, paths[0])
  await act(async () => {
    finderLive.querySelector('.ap-finder-row').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const afterFinder = [...menuHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(afterFinder?.textContent ?? '', /泊松回归/, 'running a found command opens its dialog')

  const outTab = [...menuHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    outTab.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(menuHost.querySelector('.ap-outline')?.textContent ?? '', /运行 1/, 'the outline groups results under the run that produced them')
  assert.match(menuHost.querySelector('.ap-outline')?.textContent ?? '', /运行 2/, 'a second run gets its own heading')
  await act(async () => { menuRoot.unmount() })
  console.log('ok  the menu bar opens from the keyboard and the outline groups runs')
}

// 系统聚类：PSPP 只做 k-means，所以对话框只交矩阵变换的入参，树在宿主侧算。
{
  const specs = hooks.ANALYSIS_SPECS
  assert.ok(specs?.hierarchicalCluster?.build, 'the hierarchical cluster dialog exists')
  const built = specs.hierarchicalCluster.build(
    { variables: ['x', 'y'], clusters: '2' },
    { clusterOptions: { linkage: 'single', measure: 'cityblock', chart: true } },
  )
  assert.deepEqual(built.cluster, { variables: ['x', 'y'], clusters: 2, linkage: 'single', measure: 'cityblock' },
    `unexpected cluster request: ${JSON.stringify(built.cluster)}`)
  assert.equal(built.chart, 'dendrogram', 'the checkbox asks for the tree')
  const defaults = specs.hierarchicalCluster.build({ variables: ['x'] }, {})
  assert.equal(defaults.cluster.linkage, 'average', 'average linkage is the default')
  assert.equal(defaults.cluster.measure, 'euclidean', 'and Euclidean distance')
  assert.equal(defaults.cluster.clusters, 3, 'three groups unless the user says otherwise')
  assert.equal(defaults.chart, null, 'no tree unless it is asked for')
  // Ward on plain Euclidean distance would silently change the merge order.
  const ward = specs.hierarchicalCluster.build({ variables: ['x'] }, { clusterOptions: { linkage: 'ward', measure: 'euclidean' } })
  assert.match(ward.error, /欧氏距离平方/, `ward should be refused: ${JSON.stringify(ward)}`)
  assert.match(clientSource, /api\('api\/cluster', \{ sessionId, options \}\)/, 'the runner posts to api/cluster')
}

// 时间序列：拟合在宿主侧算，所以对话框只挑方法并把该方法的参数带上；
// 不该用到的参数不能混进请求体，否则界面会显示一个用户没填过的值。
{
  const specs = hooks.ANALYSIS_SPECS
  assert.ok(specs?.timeseries?.build, 'the time-series dialog exists')
  const moving = specs.timeseries.build({ variable: 'score', periods: '2' },
    { tsOptions: { method: 'ma', span: '3', alpha: '0.5', beta: '0.5', chart: true } })
  assert.deepEqual(moving.timeseries, { variable: 'score', method: 'ma', periods: 2, span: 3 },
    `unexpected smoothing request: ${JSON.stringify(moving.timeseries)}`)
  assert.equal(moving.chart, 'timeseries', 'the checkbox asks for the series chart')
  const holt = specs.timeseries.build({ variable: 'score' },
    { tsOptions: { method: 'des', span: '9', alpha: '0.4', beta: '0.1' } })
  assert.deepEqual(holt.timeseries, { variable: 'score', method: 'des', periods: 0, alpha: 0.4, beta: 0.1 },
    'Holt carries alpha and beta but never the moving-average window')
  const defaults = specs.timeseries.build({ variable: 'score' }, {})
  assert.equal(defaults.timeseries.method, 'ses', 'simple smoothing is the default')
  assert.equal(defaults.timeseries.periods, 0, 'and nothing is extrapolated unless asked')
  assert.equal(defaults.chart, null, 'no chart unless it is asked for')
  assert.match(clientSource, /api\('api\/timeseries', \{ sessionId, options \}\)/, 'the runner posts to api/timeseries')
}

// The settings page is what makes the knobs reachable without editing the
// profile patch, so it has to render the values it read, say where they live,
// and post a validated patch back.
{
  const posts = []
  const payload = {
    ok: true,
    settings: { maxRows: 5000, timeoutMs: 90000, safer: true, uiLanguage: 'zh', tableStyle: 'grid', allowedDirs: ['/data/allowed'] },
    defaults: { maxRows: 200000, timeoutMs: 120000, safer: false, uiLanguage: 'zh', tableStyle: 'three-line', allowedDirs: [] },
    path: '/home/someone/.dsh/analytics/settings.json',
    exists: true,
    problems: ['decimals 必须是整数，收到 "x"'],
    deploymentOnly: { registerTools: { value: false, note: '这个开关决定 pspp_* 工具是否进每个会话' } },
  }
  window.fetch = async (url, init) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(init.body))
      const patch = JSON.parse(init.body).patch ?? {}
      return { ok: true, status: 200, text: async () => JSON.stringify({ ...payload, settings: { ...payload.settings, ...patch } }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
  }
  globalThis.fetch = window.fetch
  const root = window.document.createElement('div')
  const reactRoot = createRoot(root)
  // 保存 lives in the dialog footer now (a tall form would hide its own buttons
  // below the fold), so the form hands its save function to whoever renders it.
  const saveRef = { current: null }
  await act(async () => {
    reactRoot.render(React.createElement(hooks.settingsForm, { onDone: () => {}, saveRef }))
    await new Promise((resolve) => setTimeout(resolve, 120))
  })
  const text = root.textContent
  assert.match(text, /设置文件：\/home\/someone\/\.dsh\/analytics\/settings\.json/, 'the page names the file it writes')
  assert.match(text, /下面这些值没被采用/, 'a broken field is reported instead of silently reverted')
  assert.match(text, /工具挂载（registerTools）：关/, 'the deployment-only switch is shown with its value')
  const numbers = [...root.querySelectorAll('input[type="number"]')].map((input) => input.value)
  assert.deepEqual(numbers, ['5000', '90', ''], 'cases and timeout (in seconds) come back from the file; the export cap shows the file value or blank')
  const checkbox = root.querySelector('input[type="checkbox"]')
  assert.equal(checkbox.checked, true)
  const selects = [...root.querySelectorAll('select')]
  assert.equal(selects[0].value, 'zh', 'the language select comes back from the file')
  assert.equal(selects[1].value, 'grid', 'the table style select comes back from the file')
  assert.equal(typeof saveRef.current, 'function', 'the form hands its save function to the dialog')
  await act(async () => { await saveRef.current(); await new Promise((resolve) => setTimeout(resolve, 60)) })
  assert.equal(posts.length, 1, 'saving posts once')
  const textarea = root.querySelector('textarea')
  assert.equal(textarea.value, '/data/allowed', 'the allowed directories come back one per line')
  assert.deepEqual(posts[0].patch, { maxRows: 5000, timeoutMs: 90000, safer: true, uiLanguage: 'zh', tableStyle: 'grid', allowedDirs: ['/data/allowed'] }, 'seconds go back as milliseconds and directories go back as a list')
  assert.match(root.textContent, /已保存/, 'the page says the save landed')
  await act(async () => { reactRoot.unmount() })
  console.log('ok  settings page reads the file, reports problems and posts a patch')
}

// The English UI is one wrapper over the element factory rather than a t() call
// at every one of ~750 strings, so two things have to be true: the wrapper
// translates text and the text props, and the panel actually fetches the
// dictionary when the host says the language changed.
{
  hooks.setDictionary({ 保存: 'Save', 尚未打开数据集: 'No dataset open', '{0} 个个案': '{0} cases' })
  assert.equal(hooks.tr('保存'), 'Save', 'an exact key is translated')
  assert.equal(hooks.tr('3000 个个案'), '3000 cases', 'a slot template is filled in')
  // The old fallback replaced every key found inside a sentence, which is how
  // `Homogeneity of variance test的 p < 0.001` happened. A sentence without a
  // template must stay whole.
  assert.equal(hooks.tr('方差齐性检验的 p < 0.001'), '方差齐性检验的 p < 0.001', 'no accidental glue')
  assert.equal(hooks.tr('✓未翻译'), '✓未翻译', 'the check mark is not a key')
  assert.equal(hooks.tr('✓ 保存'), '✓ Save', 'the check mark survives around a translated label')
  assert.equal(hooks.tr('/tmp/a.sav'), '/tmp/a.sav', 'a path is left alone')
  const node = hooks.h('button', { title: '保存', className: 'ap-tool' }, '保存')
  assert.equal(node.props.title, 'Save', 'the title prop is translated')
  assert.equal(node.props.className, 'ap-tool', 'other props are untouched')
  assert.equal(node.props.children, 'Save', 'a text child is translated')
  hooks.setDictionary(null)
  assert.equal(hooks.tr('保存'), '保存', 'clearing the dictionary falls back to Chinese')
  console.log('ok  the i18n wrapper translates text and props, and falls back to Chinese')
}

// A cell holds a value, not a caption: the dictionary has short Chinese keys
// such as 保存/缺失/总计, so running data through tr() turned 总计 into "Total"
// and a variable named 保存 into "Save" in the English panel.
{
  hooks.setDictionary({ 保存: 'Save', 缺失: 'Missing', 总计: 'Total', '{0} 个': '{0}' })
  const cell = hooks.h('td', { translate: false }, '总计')
  assert.equal(cell.props.children, '总计', 'a value marked as content stays verbatim')
  assert.equal(cell.props.translate, undefined, 'the marker never reaches the DOM')
  const header = hooks.h('span', { className: 'ap-head-name', translate: false }, '保存')
  assert.equal(header.props.children, '保存', 'a variable name stays verbatim')
  assert.equal(hooks.h('td', null, '总计').props.children, 'Total', 'interface text still translates')
  hooks.setDictionary(null)
  console.log('ok  data values and variable names are not translated')
}

// Panel side of the same feature: state.locale drives one fetch of api/locale,
// and the panel redraws in English without a reload.
{
  const enHost = window.document.createElement('div')
  window.document.body.appendChild(enHost)
  const enRoot = createRoot(enHost)
  const enState = {
    id: 'session-en',
    version: '0.32.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null,
    items: [],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    maxRows: null,
    maxExportRows: null,
    locale: 'en',
    signal: { id: 'session-en', items: 0 },
  }
  const asked = []
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      asked.push(target)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          locale: 'en',
          strings: { 尚未打开数据集: 'No dataset open', 统计分析: 'Statistics' },
        }),
      }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: enState.signal } : { ok: true, state: enState }),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    enRoot.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-en', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  assert.ok(asked.length >= 1, 'the panel asked for the dictionary once it saw locale=en')
  assert.match(enHost.textContent, /No dataset open/, 'the empty state is in English')
  await act(async () => { enRoot.unmount() })
  console.log('ok  locale=en pulls the dictionary and redraws the panel in English')
}

// The English panel has to be English all the way: a half-translated frame is
// worse than a Chinese one for the reader this feature exists for. The real
// dictionary is used here, and the assertion is simply that no Chinese is left
// in the rendered panel.
{
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const fullHost = window.document.createElement('div')
  window.document.body.appendChild(fullHost)
  const fullRoot = createRoot(fullHost)
  const fullState = {
    id: 'session-en2',
    version: '0.32.1',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/en.sav',
      name: 'en.sav',
      caseCount: 12,
      variables: [
        { name: 'score', label: 'Score', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right' },
      ],
      truncated: false,
    },
    items: [
      {
        id: 'run-1-0',
        kind: 'table',
        title: 'Descriptive Statistics',
        runId: 1,
        table: { caption: 'Descriptive Statistics', matrix: [['', 'N', 'Mean'], ['score', '12', '50.25']] },
        // The prefix is produced by the panel, not by the note: it used to be
        // written as 注： directly, so an English panel showed a Chinese prefix.
        // The second note carries a full-width colon on purpose: the panel used
        // to run the whole line through the translator again, and the generic
        // "{0}：{1}" template turned that colon into a half-width one.
        // A note with Chinese text is what the second tr() pass actually breaks:
        // translateOne() only walks strings that contain Han characters, so a
        // Latin note with a full-width colon slipped through untouched and left
        // this assertion green even with translate: false removed.
        notes: ['Levene p = 0.003', 'Levene test：variances differ', '方差齐性检验：各组方差不等'],
        // A dataset built in the panel: the export's source line assembles its
        // label from pieces, and a piece that skipped tr() stayed Chinese while
        // Word/Excel said "New dataset".
        provenance: { sessionId: 'session-test', origin: 'new', sourcePath: null, name: 'd', caseCount: 12, varCount: 1, openedAt: null, at: 1794740000004 },
      },
      {
        // A 250-row table, so the truncation bar is on screen while the panel
        // claims to be English. It was the one place with a bare template.
        id: 'run-2-0',
        kind: 'table',
        title: 'Frequency',
        runId: 2,
        table: {
          caption: 'Frequency',
          matrix: [['', 'N', 'Percent'], ...Array.from({ length: 250 }, (_, index) => [String(index), '1', '0.4'])]
        },
        notes: [],
      },
    ],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    maxRows: null,
    maxExportRows: null,
    locale: 'en',
    signal: { id: 'session-en2', items: 1 },
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: fullState.signal } : { ok: true, state: fullState }),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    fullRoot.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-en2', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 220))
  })
  // Switch to the output view, which is where most of the text lives.
  await act(async () => {
    const tab = [...fullHost.querySelectorAll('.ap-view-tab')].find((node) => /Output/.test(node.textContent))
    assert.ok(tab, 'the output view tab is labelled in English')
    tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 120))
  })
  // Opening a menu is where the shortcut label used to fall apart: the
  // dictionary carries `撤销（Ctrl+Z）` as one entry, and translating only the word
  // half left `撤销Ctrl+Z` on screen.
  {
    const buttons = [...fullHost.querySelectorAll('.ap-menu-button')]
    const edit = buttons.find((node) => node.textContent === 'Edit')
    assert.ok(edit, `the menubar is translated: ${buttons.map((node) => node.textContent).join(' / ')}`)
    await act(async () => {
      edit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    const pop = fullHost.querySelector('.ap-menu-pop')
    assert.ok(pop, 'the edit menu opened')
    assert.match(pop.textContent, /Undo \(Ctrl\+Z\)/, `the undo entry keeps its shortcut: ${pop.textContent.slice(0, 120)}`)
    assert.match(pop.textContent, /Copy \(Ctrl\+C\)/, 'copy keeps its shortcut too')
  }
  // The 视图 menu builds its labels from a tick plus the item name; the tick used
  // to be glued on before translating, so "✓ 显示值标签" never matched the
  // dictionary and the menu stayed Chinese inside an English panel.
  {
    // Every top-level menu, not just the two the other cases open: the transparent
    // ones were where a glued-on tick defeated the dictionary.
    const buttons = [...fullHost.querySelectorAll('.ap-menu-button')]
    assert.ok(buttons.length >= 8, `the panel has its menus in English: ${buttons.map((node) => node.textContent).join(' / ')}`)
    for (const button of buttons) {
      const name = button.textContent
      await act(async () => {
        button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 40))
      })
      const pop = fullHost.querySelector('.ap-menu-pop')
      assert.ok(pop, `the ${name} menu opened`)
      const text = pop.textContent
      // Han characters are not the whole story: the sub-menu used to keep its
      // full-width parens (U+FF08/FF09) after translating, which a CJK-only scan
      // cannot see. Cover the full-width block and CJK punctuation too.
      assert.deepEqual([...new Set(text.match(/[\u4e00-\u9fff\uFF00-\uFFEF\u3000-\u303F]+/g) ?? [])], [],
        `the ${name} menu still shows Chinese: ${text.slice(0, 240)}`)
      if (name === 'View') {
        assert.match(text, /Show value labels/, `the tick does not defeat the dictionary: ${text.slice(0, 200)}`)
        // The one place that really was broken: the sub-menu label was assembled
        // from two translated parts with a raw full-width paren between them.
        assert.match(text, /Follow settings \(Three-line\)/,
          `the sub-menu parens follow the language: ${text.slice(0, 240)}`)
      }
      await act(async () => {
        document.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    }
  }
  {
    const note = fullHost.querySelector('.ap-note')
    assert.ok(note, 'the table note is drawn in the english panel')
    assert.match(note.textContent, /^Note: Levene p = 0\.003$/, `the note prefix follows the language: ${note.textContent}`)
    const notes = [...fullHost.querySelectorAll('.ap-note')].map((node) => node.textContent)
    assert.ok(notes.includes('Note: Levene test：variances differ'),
      `the note body keeps its own punctuation: ${notes.join(' | ')}`)
    assert.ok(notes.includes('Note: 方差齐性检验：各组方差不等'),
      `a Chinese note body keeps its full-width colon: ${notes.join(' | ')}`)
    const truncation = fullHost.querySelector('.ap-table-more')
    assert.ok(truncation, 'the truncation bar is drawn for the 250-row table')
    assert.match(truncation.textContent, /This table has 250 rows/, `the truncation bar follows the language: ${truncation.textContent}`)
  }
  // Note bodies are Chinese by design (they carry variable names and numbers, so
  // they are never run through the dictionary). Scanning them would force the
  // fixture to stay free of Chinese notes, which is exactly how the untranslated
  // truncation bar stayed hidden. Scan the chrome only.
  const chromeText = [...fullHost.querySelectorAll('*')]
    .filter((node) => !node.closest('.ap-note'))
    .filter((node) => node.childElementCount === 0)
    .map((node) => node.textContent)
    .join(' ')
  const leftovers = [...new Set((chromeText.match(/[\u4e00-\u9fff]+/g) ?? []))]
  assert.deepEqual(leftovers, [], `translated panel still shows Chinese: ${leftovers.join(' / ')}`)
  // Tooltips are text the reader sees too, and they were the last place a raw
  // string could hide: `tr()` fills the outer template but never looks inside an
  // interpolated value, and `translate: false` freezes the props as well.
  {
    const titles = [...fullHost.querySelectorAll('[title]')]
      .filter((node) => !node.closest('.ap-note'))
      .map((node) => node.getAttribute('title') ?? '')
    const cjk = [...new Set(titles.join(' \n ').match(/[\u4e00-\u9fff]+/g) ?? [])]
    assert.deepEqual(cjk, [], `translated panel still shows Chinese tooltips: ${cjk.join(' / ')}`)
    // `translate: false` keeps the variable name itself, but it used to freeze the
    // element's tooltip too, so the cell said 单击改名 in an English panel.
    const varTab = [...fullHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === 'Variable View')
    assert.ok(varTab, 'the variable view tab is translated')
    await act(async () => {
      varTab.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    const nameCell = fullHost.querySelector('.ap-var-name')
    assert.ok(nameCell, 'the variable view draws a name cell')
    assert.equal(nameCell.getAttribute('title'), 'Click to rename',
      `the variable-name tooltip follows the language: ${nameCell.getAttribute('title')}`)
    const backTab = [...fullHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === 'Output')
    await act(async () => {
      backTab.click()
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    // The collapsed marker rides in front of the label just like the checked one,
    // and only an item with no title can reach the fallback word.
    assert.equal(hooks.tr('▸ 表格'), '▸ Table', 'the collapsed marker does not stop translation')
    assert.equal(hooks.tr('▸ 图'), '▸ Graphs', 'the collapsed marker does not stop translation')
    assert.equal(hooks.tr('▾ 表格'), '▾ Table', 'the expanded marker does not stop translation either')
  }
  // The HTML export leaves the panel, so its chrome has to follow the same
  // language: a file whose title says "PSPP 输出" and whose notes say "注：" is a
  // half-translated document, which is what the reader keeps.
  {
    const realCreate = window.URL.createObjectURL
    const realGlobalUrl = globalThis.URL
    const realClick = window.HTMLAnchorElement.prototype.click
    globalThis.URL = window.URL
    const files = []
    window.URL.createObjectURL = (blob) => { files.push(blob); return 'blob:stub' }
    window.HTMLAnchorElement.prototype.click = function noop() {}
    const fileButton = [...fullHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === 'File')
    assert.ok(fileButton, 'the file menu is translated')
    await act(async () => {
      fileButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    const entry = [...fullHost.querySelectorAll('.ap-menu-pop button')].find((node) => /HTML/.test(node.textContent))
    assert.ok(entry, 'the file menu offers the HTML export in English')
    await act(async () => {
      entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    window.URL.createObjectURL = realCreate
    globalThis.URL = realGlobalUrl
    window.HTMLAnchorElement.prototype.click = realClick
    assert.equal(files.length, 1, 'the english export produced a file')
    const html = await files[0].text()
    assert.match(html, /<title>PSPP Output<\/title>/, `the exported title follows the language: ${html.slice(0, 80)}`)
    assert.doesNotMatch(html, /PSPP 输出/, 'the exported title is not left in Chinese')
    // The per-table source line is built from interpolated pieces: a raw label
    // inside the template stayed Chinese while Word/Excel said "New dataset".
    const sourceLines = [...html.matchAll(/<p class="ap-export-source">([^<]*)<\/p>/g)].map((m) => m[1])
    assert.ok(sourceLines.some((line) => line.includes('New dataset')),
      `the source line names a built dataset in English: ${sourceLines.join(' | ').slice(0, 200)}`)
    assert.doesNotMatch(html, /新建数据集/, 'the source line is not left in Chinese')
  }
  // 插件自己拼的表头是中文，引擎印的表本来就是英文，所以只有打了 plugin 旗标的
  // 表翻标题与表头；正文与引擎表一个字节都不动（中文变量名/类别值是数据）。
  {
    const pluginItem = {
      kind: 'table',
      plugin: true,
      title: '描述统计',
      table: { caption: '描述统计', matrix: [['变量', 'N', '均值'], ['score', '3', '2.5']] },
    }
    const engineItem = {
      kind: 'table',
      title: 'Descriptive Statistics',
      table: { caption: 'Descriptive Statistics', matrix: [['分组', 'N'], ['男', '2']] },
    }
    assert.deepEqual(hooks.localizedTableMatrix(pluginItem),
      [['Variable', 'N', 'Mean'], ['score', '3', '2.5']],
      `a plugin table translates its header row only: ${JSON.stringify(hooks.localizedTableMatrix(pluginItem))}`)
    assert.equal(hooks.localizedTableCaption(pluginItem), 'Descriptive Statistics')
    assert.deepEqual(hooks.localizedTableMatrix(engineItem), engineItem.table.matrix,
      'an engine table keeps its header: a Chinese variable name is data, not chrome')
    assert.equal(hooks.localizedTableCaption(engineItem), 'Descriptive Statistics',
      'an engine caption is already English')
    const noFlag = { kind: 'table', title: '描述统计', table: { caption: '描述统计', matrix: [['变量']] } }
    assert.deepEqual(hooks.localizedTableMatrix(noFlag), [['变量']],
      'a table without the flag is left alone')
  }
  await act(async () => { fullRoot.unmount() })
  console.log('ok  the rendered english panel has no chinese text left in it')
}

// A dialog whose label is a `{0}` template: the capture is user data (variable
// names), so translateOne() does not recurse into it. The saturated formula used
// to be composed as `a × b（饱和）` before the template ran, which left
// "Model: a × b（饱和）" on an English panel (verify-ui-i18n's P1).
{
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root2 = createRoot(host)
  const logState = {
    id: 'session-en3',
    version: '0.32.2',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/ll.sav',
      name: 'll.sav',
      caseCount: 6,
      variables: [
        { name: 'a', type: 'string', width: 8, measure: 'nominal' },
        { name: 'b', type: 'string', width: 8, measure: 'nominal' },
      ],
      truncated: false,
    },
    items: [],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    maxRows: null,
    maxExportRows: null,
    locale: 'en',
    signal: { id: 'session-en3', items: 0 },
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(target.includes('api/heartbeat') ? { ok: true, signal: logState.signal } : { ok: true, state: logState }),
    }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    root2.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-en3', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 250))
  })
  const analyzeButton = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === 'Analyze')
  assert.ok(analyzeButton, 'the analyze menu is translated')
  await act(async () => {
    analyzeButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const loglinearGroup = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.startsWith('Loglinear'))
  assert.ok(loglinearGroup, 'the loglinear group is translated')
  await act(async () => {
    loglinearGroup.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const entry = [...(loglinearGroup.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => node.textContent.startsWith('General'))
  assert.ok(entry, 'the loglinear entry is translated')
  await act(async () => {
    entry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const box = [...host.querySelectorAll('.ap-modal')].at(-1)
  assert.ok(box, 'the dialog opened')
  // Two categorical variables means both are picked already: the formula line
  // reads "Model: a, b" — with a half-width comma, not the Chinese 、.
  assert.match(box.textContent, /Model: a, b/, `the picked formula is English: ${box.textContent.slice(0, 200)}`)
  const saturatedLabel = [...box.querySelectorAll('label')].find((node) => /Saturated/.test(node.textContent))
  assert.ok(saturatedLabel, 'the saturated switch is on screen')
  const saturated = saturatedLabel.querySelector('input[type="checkbox"]')
  await act(async () => {
    saturated.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.match(box.textContent, /Model: a × b \(saturated\)/, `the saturated formula is English: ${box.textContent.slice(0, 200)}`)
  assert.doesNotMatch(box.textContent, /[\u4e00-\u9fff]/, 'the dialog has no chinese left in it')
  await act(async () => { root2.unmount() })
  console.log('ok  a templated dialog label keeps its english words')
}

// Saving the language in the settings page has to show up at once. Waiting for
// the next heartbeat made the switch take 3.5 s, which the verifier called out.
{
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const langRoot = createRoot(host)
  const emptyState = {
    id: 'session-lang',
    version: '0.32.2',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null,
    items: [],
    importNotes: [],
    log: [],
    mrSets: [],
    splitBy: [],
    history: { undo: 0, redo: 0 },
    tableStyle: 'three-line',
    maxRows: null,
    maxExportRows: null,
    locale: 'zh',
    signal: { id: 'session-lang', items: 0 },
  }
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/locale')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, locale: 'en', strings: dict }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: emptyState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    langRoot.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-lang', cwd: '/tmp' }, tab: null }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  assert.match(host.textContent, /尚未打开数据集/, 'the panel starts in chinese')
  await act(async () => {
    window.dispatchEvent(new window.CustomEvent('ap:locale', { detail: 'en' }))
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  assert.match(host.textContent, /No dataset open/, 'the panel switches as soon as the setting is saved')
  await act(async () => { langRoot.unmount() })
  console.log('ok  the language announced by the settings page is adopted without waiting for the heartbeat')
}

// 回归对话框：置信区间水平要跟着关键字走，系数相关性矩阵要有独立开关。
{
  const specs = hooks.ANALYSIS_SPECS
  assert.ok(specs?.regression?.build, 'the regression spec is exported for the panel tests')
  const base = { dep: 'score', ind: ['age'] }
  const plain = specs.regression.build(base, { statistics: { r: true, coeff: true, anova: true, ci: true } })
  assert.match(plain.syntax, /\/STATISTICS=.*CI\(95\)/, 'the interval defaults to 95%')
  const wide = specs.regression.build(base, { statistics: { ci: true }, options: { ciLevel: '99' } })
  assert.match(wide.syntax, /CI\(99\)/, 'the chosen level travels with CI')
  const bcov = specs.regression.build(base, { statistics: { r: true, bcov: true } })
  assert.match(bcov.syntax, /\/STATISTICS=.*BCOV/, 'the coefficient correlation matrix can be asked for')
  const noCi = specs.regression.build(base, { statistics: { r: true, ci: false } })
  assert.ok(!/CI/.test(noCi.syntax), 'turning the interval off leaves no CI keyword')
  console.log('ok  the regression dialog carries the interval level and the coefficient matrix')
}

// 中位数检验：PSPP 认这条语法（0.68.0 探过），所以对话框只负责拼对格式。
{
  const specs = hooks.ANALYSIS_SPECS
  assert.ok(specs?.nparMedian?.build, 'the median test dialog exists')
  const built = specs.nparMedian.build({ variable: 'score', by: 'group', range: ' 1 3 ' })
  assert.equal(built.syntax, 'NPAR TESTS /MEDIAN=score BY group(1 3).', `unexpected median syntax: ${built.syntax}`)
  assert.ok(built.hint && built.hint.length > 10, 'the dialog explains what the test asks')
  console.log('ok  the median test dialog writes NPAR TESTS /MEDIAN=')
}

// P-P / Q-Q：SPSS 用 EXAMINE 的图选项，PSPP 只给检验表，所以对话框直接交图模型。
{
  const specs = hooks.CHART_SPECS
  assert.ok(specs?.ppplot?.build, 'the probability plot dialog exists')
  assert.deepEqual(
    specs.ppplot.build({ variable: 'score', plot: 'qq' }),
    { chart: { kind: 'ppplot', variable: 'score', plot: 'qq' } },
    'it hands the chart model to the host instead of syntax',
  )
  assert.equal(specs.ppplot.build({ variable: 'score' }).chart.plot, 'pp', 'P-P is the default')
  console.log('ok  the probability plot dialog sends a chart model, not syntax')
}

// 频率对话框的四种图、散点图的拟合线：都只交给宿主，不拼额外语法。
{
  const specs = hooks.ANALYSIS_SPECS
  const pie = specs.frequencies.build({ vars: ['score'] }, { statistics: {}, charts: { pie: true } })
  assert.equal(pie.syntax, 'FREQUENCIES /VARIABLES=score /PIECHART.', pie.syntax)
  const normal = specs.frequencies.build({ vars: ['score'] }, { statistics: {}, charts: { histNormal: true, histogram: true } })
  assert.equal(normal.syntax, 'FREQUENCIES /VARIABLES=score /HISTOGRAM NORMAL.', 'the curve already implies a histogram, so it is asked for once')
  const chartSpecs = hooks.CHART_SPECS
  const fit = chartSpecs.scatterplot.build({ x: 'age', y: 'score' }, { scatterOptions: { fit: true } })
  assert.equal(fit.chart.fit, 'linear', 'the fit checkbox travels with the chart request')
  assert.equal(chartSpecs.scatterplot.build({ x: 'age', y: 'score' }, {}).chart.fit, undefined, 'and nothing is asked for by default')
  console.log('ok  the frequency charts and the scatter fit line are wired to the request')
}

// 图表对话框的包装器必须把 variables 传到 spec：0.65.0 起条形图靠它判断
// 文本变量，两个实参就会对分类变量发 MEAN，引擎 400（Win10 0660 报告的 P1）。
{
  const build = hooks.buildChartRequest
  assert.ok(build, 'the chart request wrapper is exported for the panel tests')
  const variables = [
    { name: 'gender', type: 'string', label: '性别' },
    { name: 'score', type: 'numeric', label: '得分' },
  ]
  const textual = build(hooks.CHART_SPECS.bar, { variable: 'gender' }, {}, variables)
  assert.equal(textual.chart.statistic, 'COUNT', 'a text variable is counted, not averaged')
  const percent = build(hooks.CHART_SPECS.bar, { variable: 'gender' }, { barOptions: { percent: true } }, variables)
  assert.equal(percent.chart.percent, true, 'and the percent option survives the wrapper')
  const numeric = build(hooks.CHART_SPECS.bar, { variable: 'score' }, {}, variables)
  assert.equal(numeric.chart.statistic, 'MEAN', 'a numeric variable is still averaged')
  assert.equal(textual.chart.tableId, null, 'the table id defaults to null')
  assert.equal(build(hooks.CHART_SPECS.bar, { variable: 'score', tableId: 'run-1-0' }, {}, variables).chart.tableId, 'run-1-0', 'and travels when chosen')
  // 生存分析：对话框交时间、事件指示与可选分组，曲线与 log-rank 在插件里算。
  const km = build(hooks.CHART_SPECS.km, { time: 'score', event: 'gender', group: 'gender' }, {}, variables)
  assert.equal(km.chart.kind, 'km', 'the dialog asks for a survival model')
  assert.equal(km.chart.time, 'score')
  assert.equal(km.chart.event, 'gender')
  assert.equal(km.chart.group, 'gender')
  assert.equal(build(hooks.CHART_SPECS.km, { time: 'score', event: 'gender', group: '' }, {}, variables).chart.group, null, 'no grouping means one curve')
  // 控制图：对话框只交变量、子组变量与子组大小，限值与越界判断在图模型里。
  const control = build(hooks.CHART_SPECS.control, { variable: 'score', subgroup: 'gender', size: '4' }, {}, variables)
  assert.equal(control.chart.kind, 'control', 'the dialog asks for a control-chart model')
  assert.equal(control.chart.size, 4, 'the subgroup size travels as a number')
  assert.equal(control.chart.subgroup, 'gender', 'and so does the subgroup variable')
  assert.equal(build(hooks.CHART_SPECS.control, { variable: 'score', subgroup: '' }, {}, variables).chart.subgroup, null, 'an empty subgroup choice means "split by order"')
  // 帕累托图：对话框只发类别变量与两个选项，计数与排序在图表模型里做。
  const pareto = build(hooks.CHART_SPECS.pareto, { variable: 'score', reference: '90', maxCategories: '3' }, {}, variables)
  assert.equal(pareto.chart.kind, 'pareto', 'the pareto dialog asks for a pareto model')
  assert.equal(pareto.chart.reference, 90, 'the reference line travels as a number')
  assert.equal(pareto.chart.maxCategories, 3, 'and so does the category cap')
  assert.equal(build(hooks.CHART_SPECS.pareto, { variable: 'score' }, {}, variables).chart.reference, 80, 'the default reference is 80%')
  // 每个图型都必须是扁平的：宿主拿 body.options 当参数，再套一层 options 就
  // 只剩外壳，变量全是 undefined（Win10 0740 的 P1-4，km/control/pareto 三处）。
  for (const [name, spec] of Object.entries(hooks.CHART_SPECS)) {
    const built = spec.build({ variable: 'score', time: 'score', event: 'gender', plot: 'qq' }, {})
    assert.ok(built?.chart, `${name} builds a chart request`)
    assert.ok(!('options' in built.chart), `${name} must not nest its options`)
  }
  // 字符串分组要加引号，否则 PSPP 把 grp(A B) 当数值范围（P1-3）。
  const stringMedian = hooks.ANALYSIS_SPECS.nparMedian.build(
    { variable: 'score', by: 'group', range: 'A B' }, {}, [{ name: 'group', type: 'string' }],
  )
  assert.equal(stringMedian.syntax, "NPAR TESTS /MEDIAN=score BY group('A' 'B').", stringMedian.syntax)
  const numericMedian = hooks.ANALYSIS_SPECS.nparMedian.build(
    { variable: 'score', by: 'group', range: '1 3' }, {}, [{ name: 'group', type: 'numeric' }],
  )
  assert.equal(numericMedian.syntax, 'NPAR TESTS /MEDIAN=score BY group(1 3).', numericMedian.syntax)
  // 同一族的另外两个非参数检验曾漏掉同一个引号规则（Win10 0820 的 P2-1），
  // 现在三者共用 groupRangeCodes，所以一起钉住。
  for (const [name, command] of [['nparKruskal', 'KRUSKAL-WALLIS'], ['nparJonckheere', 'JONCKHEERE-TERPSTRA']]) {
    const quoted = hooks.ANALYSIS_SPECS[name].build(
      { variable: 'score', by: 'group', range: 'A B' }, {}, [{ name: 'group', type: 'string' }],
    )
    assert.equal(quoted.syntax, `NPAR TESTS /${command}=score BY group('A' 'B').`, `${name}: ${quoted.syntax}`)
    const plain = hooks.ANALYSIS_SPECS[name].build(
      { variable: 'score', by: 'group', range: '1 3' }, {}, [{ name: 'group', type: 'numeric' }],
    )
    assert.equal(plain.syntax, `NPAR TESTS /${command}=score BY group(1 3).`, `${name}: ${plain.syntax}`)
  }
  // 调用点本身也要守住：包装器修好而 ChartDialog 又只传两个实参，等于白修。
  assert.match(
    clientSource,
    /build: \(values, flags, variables\) => buildChartRequest\(spec, values, flags, variables\)/,
    'ChartDialog hands the variables to the wrapper',
  )
  console.log('ok  the chart wrapper passes variables through, so text variables are counted')
}

// 转置：FLIP 引擎支持（探过），所以对话框只负责拼对语法并标记持久化。
{
  const spec = hooks.ANALYSIS_SPECS.transpose
  assert.ok(spec?.build, 'the transpose dialog exists')
  const plain = spec.build({ vars: ['a', 'b'] })
  assert.equal(plain.syntax, 'FLIP VARIABLES=a b.', plain.syntax)
  assert.equal(plain.persist, true, 'the flip replaces the dataset, so it has to persist')
  assert.equal(spec.build({ vars: ['a', 'b'], newNames: 'k' }).syntax, 'FLIP VARIABLES=a b /NEWNAMES=k.', 'a name variable picks the new column names')
  console.log('ok  the transpose dialog writes FLIP and persists the result')
}

// 缺失值分析 / 替换缺失值：两个对话框都不产出语法（引擎没有 MVA 与 RMV），
// 它们交给宿主算，所以这里断言的是交给谁、带什么参数。
{
  const specs = hooks.ANALYSIS_SPECS
  assert.ok(specs?.missing?.build, 'the missing-value dialog exists')
  const analysed = specs.missing.build({ variables: ['age', 'score'] }, { tables: { univariate: true, patterns: false } })
  assert.deepEqual(analysed, { missing: { variables: ['age', 'score'], univariate: true, patterns: false } })
  const defaults = specs.missing.build({ variables: ['age'] }, undefined)
  assert.deepEqual(defaults.missing, { variables: ['age'], univariate: true, patterns: true }, 'both tables are on by default')
  const filled = specs.replaceMissing.build({ variables: ['score'] }, { method: { method: 'linear' } })
  assert.deepEqual(filled, { missing: { mode: 'replace', variables: ['score'], method: 'linear' } })
  assert.equal(specs.replaceMissing.fields[0].accept, 'numeric', 'the replace dialog only offers numeric variables')
  const fallback = specs.replaceMissing.build({ variables: ['score'] }, undefined)
  assert.equal(fallback.missing.method, 'mean', 'the method falls back to the series mean')
  const options = specs.replaceMissing.groups[0].items[0].options.map((entry) => entry[1])
  assert.deepEqual(options, ['序列平均值', '临近点的平均值', '临近点的中位数', '线性插值', '线性趋势处的点'],
    'the five methods carry the SPSS names')
  const nearby = specs.replaceMissing.build({ variables: ['score'] }, { method: { method: 'nearbyMedian', span: '3' } })
  assert.deepEqual(nearby.missing, { mode: 'replace', variables: ['score'], method: 'nearbyMedian', span: 3 },
    'the nearby methods carry the span, and it travels as a number')
  // 面板一打开就带默认方法：flags 若是把所有项都当复选框，method 会变 false，
  // 默认路径的请求体就成了 {"method":"false"}，宿主 400（Win10 0740 的 P1-1）。
  const dialogDefaults = hooks.freshDialogFlags(specs.replaceMissing)
  assert.equal(dialogDefaults.method.method, 'mean', `the select keeps its own default, got ${JSON.stringify(dialogDefaults)}`)
  assert.equal(dialogDefaults.method.span, 2, 'and the number keeps its own default')
  const checkboxSpec = hooks.ANALYSIS_SPECS.frequencies
  const boxDefaults = hooks.freshDialogFlags(checkboxSpec)
  assert.equal(boxDefaults.charts.pie, false, 'a checkbox still starts off unless it says otherwise')
  // 数字项必须是 number 输入框，不是复选框（P1-2：span 只能 0/1，永远拿不到 2）。
  assert.match(clientSource, /item\.kind === 'number'/, 'the dialog has a number branch')
  assert.match(clientSource, /type: 'number'/, 'and renders a number input')
  assert.equal(specs.replaceMissing.groups[0].items[1].kind, 'number', 'the span field is declared as a number')
  const mean = specs.replaceMissing.build({ variables: ['score'] }, { method: { method: 'mean', span: '3' } })
  assert.ok(!('span' in mean.missing), 'the series mean ignores the span instead of resending it')
  console.log('ok  the missing-value dialogs hand the work to the host, not the engine')
}

// 排秩的秩类型与「描述」的标准化值（0.37.0）：PSPP 的 RANK 有八种，名字不能拍脑袋写。
{
  const specs = hooks.ANALYSIS_SPECS
  const rank = specs.rank
  const defaultRank = rank.build({ variable: 'x' }, null)
  assert.equal(defaultRank.syntax, 'RANK VARIABLES=x /RANK INTO r_x /TIES=MEAN.')
  assert.equal(defaultRank.persist, true)
  const many = rank.build({ variable: 'x', target: '' }, {
    types: { rank: true, percent: true, normal: true, ntiles: '4' },
    ties: { mean: true },
  })
  assert.equal(many.syntax, 'RANK VARIABLES=x /RANK INTO r_x /PERCENT INTO p_x /NORMAL INTO z_x /NTILES(4) INTO q_x /TIES=MEAN.')
  assert.equal(rank.build({ variable: 'x' }, { types: { rank: false } }).error, '至少勾一种秩类型')

  const desc = specs.descriptives
  const withSave = desc.build({ vars: ['x'] }, { statistics: { mean: true, std: true, save: true } })
  assert.match(withSave.syntax, /DESCRIPTIVES \/VARIABLES=x \/STATISTICS=MEAN STDDEV \/SAVE\.$/)
  assert.equal(withSave.persist, true, 'saving Z scores writes the data file, so the run must persist')
  const plain = desc.build({ vars: ['x'] }, { statistics: { mean: true } })
  assert.equal(plain.persist, false, 'nothing is written back when the box is off')
  assert.equal(/SAVE/.test(plain.syntax), false, 'no save keyword unless the box is ticked')
  console.log('ok  the rank dialog offers every type, and descriptives can save Z scores')
}

// 标识重复个案：对话框只挑键变量，指示变量默认打开（0.40.0）。
{
  const spec = hooks.ANALYSIS_SPECS.duplicates
  const plain = spec.build({ variables: ['id', 'score'] }, { options: { indicators: true } })
  assert.deepEqual(plain.duplicates.variables, ['id', 'score'])
  assert.equal(plain.duplicates.indicators, true)
  assert.equal(plain.syntax, undefined, 'nothing goes to the engine: PSPP has no duplicate command')
  const off = spec.build({ variables: [] }, { options: { indicators: false } })
  assert.deepEqual(off.duplicates.variables, [], 'no key variables means every variable')
  assert.equal(off.duplicates.indicators, false)
  console.log('ok  the duplicate dialog sends key variables only, with the indicators on by default')
}

// 标识异常个案：对话框要能把百分位带传到宿主（0.41.0）。
{
  const spec = hooks.ANALYSIS_SPECS.outliers
  const plain = spec.build({ variables: ['score'] }, { options: { percentiles: '5,95', indicators: true } })
  assert.deepEqual(plain.outliers, { variables: ['score'], percentiles: [5, 95], indicators: true })
  assert.equal(plain.syntax, undefined, 'nothing goes to the engine: PSPP has no unusual-case command')
  const wide = spec.build({ variables: [] }, { options: { percentiles: '1,99', indicators: false } })
  assert.deepEqual(wide.outliers.percentiles, [1, 99], 'the picked band reaches the host as two numbers')
  assert.deepEqual(wide.outliers.variables, [], 'no variables means every numeric one')
  assert.equal(wide.outliers.indicators, false)
  const fallback = spec.build({ variables: ['score'] }, undefined)
  assert.deepEqual(fallback.outliers.percentiles, [5, 95], 'the default band is 5 to 95')
  console.log('ok  the outlier dialog carries the percentile band, and the indicators default off')
}

// GLM 的事后检验：面板要能选，构建时走 ONEWAY 那条线（0.38.0）。
{
  const glm = hooks.ANALYSIS_SPECS.glm
  const plain = glm.build({ vars: ['score'], by: 'g' }, undefined)
  assert.equal(plain.syntax, 'GLM score BY g /DESIGN=g.')
  assert.deepEqual(plain.pairwise, { group: 'g', variables: ['score'] })
  const tukey = glm.build({ vars: ['score'], by: 'g' }, { options: { posthoc: 'TUKEY' } })
  assert.equal(tukey.syntax, 'GLM score BY g /DESIGN=g.\nONEWAY score BY g /STATISTICS=DESCRIPTIVES HOMOGENEITY /POSTHOC=TUKEY ALPHA(0.05).')
  assert.match(tukey.pairwise.group, /^g$/, 'the pairwise hint survives the extra statement')
  const off = glm.build({ vars: ['score'], by: 'g' }, { options: { posthoc: '0' } })
  assert.equal(off.syntax.includes('ONEWAY'), false, 'picking 不做 leaves GLM alone')
  console.log('ok  the GLM dialog can ask for post-hoc, and it goes through ONEWAY')
  // 对比系数：面板里是一个文本框，解析规则与工具侧一致（0.43.0）。
  const one = glm.build({ vars: ['score'], by: 'g' }, { options: { contrasts: '2 -1 -1' } })
  assert.equal(one.syntax, 'GLM score BY g /DESIGN=g.\nONEWAY score BY g /CONTRAST=2 -1 -1.')
  const both = glm.build({ vars: ['score'], by: 'g' }, { options: { posthoc: 'LSD', contrasts: '2 -1 -1; 0 1 -1' } })
  assert.equal(
    both.syntax,
    'GLM score BY g /DESIGN=g.\nONEWAY score BY g /STATISTICS=DESCRIPTIVES HOMOGENEITY /POSTHOC=LSD ALPHA(0.05) /CONTRAST=2 -1 -1 /CONTRAST=0 1 -1.',
  )
  assert.deepEqual(hooks.parseContrasts('2 -1 -1; 0,1,-1'), { list: [[2, -1, -1], [0, 1, -1]] })
  assert.deepEqual(hooks.parseContrasts('  '), { list: [] })
  assert.match(hooks.parseContrasts('2 x -1').error, /要是数字/)
  assert.match(hooks.parseContrasts('2 -1; 0 1 -1').error, /系数个数要一样/)
  assert.match(glm.build({ vars: ['score'], by: 'g' }, { options: { contrasts: '2' } }).error, /至少要两个系数/)
  console.log('ok  the GLM contrast box parses coefficients the same way the tool does')
}

// 探索：一个 EXAMINE 列多个变量时，PSPP 2.1.3 只给第一个变量做正态性检验（0.54.8）。
{
  const examine = hooks.ANALYSIS_SPECS.explore
  const built = examine.build({ vars: ['a', 'b'], by: '' }, { options: {} })
  assert.equal(built.syntax, 'EXAMINE a /PLOT=BOXPLOT.\nEXAMINE b /PLOT=BOXPLOT.')
  console.log('ok  the explore dialog gives each variable its own EXAMINE')
}

// 双因子 GLM：对比必须按因子写，交给宿主算；单因子仍旧走 ONEWAY（0.48.0）。
{
  const glm = hooks.ANALYSIS_SPECS.glm
  const single = glm.build({ vars: ['y'], by: 'a' }, { options: { contrasts: '2 -1 -1', posthoc: '0' } })
  assert.match(single.syntax, /ONEWAY y BY a \/CONTRAST=2 -1 -1\.$/)
  assert.equal(single.contrasts, undefined, 'the single factor path leaves the numbers to the engine')
  const both = glm.build({ vars: ['y'], by: 'a', by2: 'b' }, { options: { contrasts: 'a = 2 -1 -1; b = 0 0 1', posthoc: '0' } })
  assert.equal(both.syntax, 'GLM y BY a b /DESIGN=a b a*b.')
  assert.deepEqual(both.contrasts?.factors, ['a', 'b'])
  assert.deepEqual(both.contrasts?.hypotheses?.map((entry) => entry.term), [
    { factor: 'a', coefficients: [2, -1, -1] },
    { factor: 'b', coefficients: [0, 0, 1] },
  ])
  // A post-hoc with two factors has no engine path at all.
  const refused = glm.build({ vars: ['y'], by: 'a', by2: 'b' }, { options: { posthoc: 'TUKEY' } })
  assert.match(String(refused.error), /双因子模型没有引擎事后检验/)
  // Coefficients written without a factor name are ambiguous here, not silently
  // applied to the wrong factor.
  const vague = glm.build({ vars: ['y'], by: 'a', by2: 'b' }, { options: { contrasts: '2 -1 -1' } })
  assert.match(String(vague.error), /因子 = 系数/)
  console.log('ok  a two-factor GLM sends its contrast terms instead of guessing')
}

// 回归的影响诊断是插件算的，所以面板必须把开关带进 regression 提示（0.44.0）。
{
  const regression = hooks.ANALYSIS_SPECS.regression
  const plain = regression.build({ dep: 'y', ind: ['x1'] }, { statistics: { r: true, coeff: true, anova: true, ci: true, tol: true } })
  assert.equal(plain.regression.influence, false, 'the influence table is opt-in')
  const wanted = regression.build({ dep: 'y', ind: ['x1'] }, { statistics: { tol: false, influence: true } })
  assert.equal(wanted.regression.influence, true)
  assert.deepEqual(wanted.regression.independents, ['x1'])
  const only = regression.build({ dep: 'y', ind: ['x1'] }, { statistics: { tol: false, influence: true } })
  assert.notEqual(only.regression, null, 'influence alone still needs the hint, even with tolerance off')
  console.log('ok  the regression dialog carries the influence switch next to the syntax')
}

// The preset notice is one whole sentence, so it needs a whole-key entry in the
// English dictionary; the substring rule alone would leave it Chinese.
{
  const dict = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).strings
  const notice = '本会话没有启用「统计分析」预设：智能体看不到 pspp_* 工具，但面板本身仍可直接操作数据。新建会话时选「统计分析」预设即可同时启用工具。'
  hooks.setDictionary(dict)
  assert.match(hooks.tr(notice), /not using the Statistics preset/, 'the notice has an English sentence')
  assert.equal(hooks.tr(notice).includes('统计分析'), false, 'and no Chinese is left in it')
  assert.equal(hooks.tr('不再提示'), "Don't show again", 'the dismiss button is translated too')
  hooks.setDictionary(null)
  console.log('ok  the preset notice and its dismiss button are in the English dictionary')
}

// 左栏的全局面板没有会话来继承（0.50.1）：它必须自己去认已经打开的数据集，
// 否则会话里明明有数据，面板却停在一个空文档上、看起来像另一套数据。
{
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const posts = []
  const state = {
    id: 'session-recent',
    version: '0.50.1',
    engine: { source: 'bundled', bin: '/engine/pspp' },
    locale: 'zh',
    tableStyle: 'three-line',
    dataset: {
      name: 'sixty.sav',
      sourcePath: '/tmp/sixty.sav',
      caseCount: 60,
      variables: [{ name: 'age', label: '年龄' }],
    },
    items: [],
    log: [],
  }
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null
    posts.push({ url: String(url), body })
    if (String(url).includes('api/workspaces')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          result: {
            workspaces: [
              { docId: 'session-recent', name: 'sixty.sav', caseCount: 60, dirty: false },
              { docId: 'session-older', name: 'extra.sav', caseCount: 6, dirty: true },
            ],
          },
        }),
      }
    }
    if (String(url).includes('api/heartbeat')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, signal: {} }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state }) }
  }
  globalThis.fetch = window.fetch
  console.log('   before render')
  await act(async () => {
    root.render(React.createElement(registered.main[0].component))
    await new Promise((resolve) => setTimeout(resolve, 150))
  })
  console.log('   after render')
  assert.ok(posts.some((call) => call.url.includes('api/workspaces')), 'the launcher asks what is already open')
  // The first state read happens before the answer arrives (there is nothing to
  // ask about yet); the adoption has to re-read with the dataset it chose.
  const stateCalls = posts.filter((call) => call.url.includes('api/state'))
  assert.match(String(stateCalls.at(-1)?.url), /sessionId=session-recent/, 'it opens the most recently used dataset')
  const titles = [...host.querySelectorAll('.ap-doctab-title')].map((node) => node.textContent)
  assert.deepEqual(titles, ['sixty.sav', 'extra.sav'], 'every open dataset is listed, newest first')
  assert.ok(host.textContent.includes('sixty.sav'), 'the adopted dataset is the one on screen')
  await act(async () => { root.unmount() })
  host.remove()
  // A note can be built around a value: `${head}：不可估（${reason}）`. The wrapper
  // is a template key and the reason is its own key, so the capture has to be
  // translated too - without that the English panel shows a half-Chinese note.
  {
    // The English panel gets its dictionary from api/locale; here the real file is
    // loaded instead of the two-string stub some fixtures use.
    const dictionary = JSON.parse(readFileSync(join(here, '..', 'locale/en.json'), 'utf8')).strings
    hooks.setDictionary(dictionary)
    // A capture is user data: 保存/总计 are dictionary keys, and recursing into
    // them renamed a variable called 保存 to "Save" in the English panel.
    assert.equal(hooks.tr('保存 的直方图'), 'Histogram of 保存', 'a variable name is not translated')
    assert.equal(hooks.tr('总计 · 5 例 · 1 变量'), '总计 · 5 cases · 1 variables', 'a dataset name is not translated')
    assert.equal(hooks.tr('注：分层变量：甲（共 3 层：0.013）'), 'Note: 分层变量：甲（共 3 层：0.013）', 'a note body stays as written')
    const note = 'A − B：不可估（该对比在数据里没有对应的自由度，通常是某一格没有观测）'
    const english = hooks.tr(note)
    assert.match(english, /^A − B: not estimable \(/, `a composed note translates whole: ${english}`)
    assert.doesNotMatch(english, /[\u4e00-\u9fff]/, `no Chinese is left in the composed note: ${english}`)
    assert.equal(hooks.tr(note), english, 'the note translates the same way twice')
    // Same rule as the host lib/i18n.js: the crash paragraph's exit-code capture
    // is our own text and must be translated too.
    const crash = '引擎崩溃（退出码 139）：这是 PSPP 引擎自身的缺陷，不是你的数据或语法问题；引擎报告的原因：segmentation violation。请换一种做法再试（去掉触发它的那条统计量，或改用另一个过程），并把这条消息反馈给插件维护者'
    assert.equal(
      hooks.tr(crash),
      'The engine crashed(exit code 139): this is a defect in PSPP itself, not in your data or syntax. What the engine reported: segmentation violation. Try a different approach (drop the statistic that triggers it, or use another procedure) and report this message to the plugin maintainer',
      'the crash paragraph translates its exit-code capture as well as the sentence',
    )
    hooks.setDictionary(null)
    console.log('ok  a note composed around a value translates both halves')
  }

  console.log('ok  the left panel adopts the dataset that is already open')
}

// 两个窗口可以同时显示同一个工作区（左栏那行和会话页签指向同一个 docId）。
// 判断「这一份是不是别人刚改的」必须是一个能单测的纯函数，否则只能靠肉眼。
{
  const notice = hooks.foreignWriteNotice
  const self = 'panel-me'
  assert.equal(
    notice({ revision: 4 }, { revision: 5, lastWriter: 'panel-other' }, self),
    '数据已被另一个窗口修改：已载入最新内容，正在编辑的格子请重新确认',
  )
  assert.equal(notice(null, { revision: 5, lastWriter: 'panel-other' }, self), null, 'the first state is the baseline')
  assert.equal(notice({ revision: 4 }, { revision: 5, lastWriter: self }, self), null, 'my own write is not news')
  assert.equal(notice({ revision: 5 }, { revision: 5, lastWriter: 'panel-other' }, self), null, 'an unchanged revision is not news')
  assert.equal(
    notice({ revision: 4 }, { revision: 5, lastWriter: null }, self),
    '数据已被对话里的分析改写：已载入最新内容',
    'a write with no name is a tool call, and it still gets said out loud',
  )
  assert.equal(notice({ revision: 4 }, { revision: 5 }, self), '数据已被对话里的分析改写：已载入最新内容', 'a host without lastWriter is treated the same way')
  console.log('ok  a write from another window is announced, a self-write and the first state are not')
}

// The syntax workbench and the bound report are the two features of 0.57.0.
// Both live behind the 文件 menu, and the toolbar tip is the one place where the
// delay is a behaviour rather than a style, so it is asserted with timers.
{
  const workHost = window.document.createElement('div')
  window.document.body.appendChild(workHost)
  const workRoot = createRoot(workHost)
  const calls = []
  const workState = {
    id: 'session-work',
    version: '0.57.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/work.sav', name: 'work.sav', caseCount: 30, varCount: 2, dirty: false, origin: 'file',
      variables: [
        { name: 'score', label: '成绩', type: 'numeric', measure: 'scale' },
        { name: 'gender', label: '性别', type: 'numeric', measure: 'nominal' },
      ],
    },
    locale: 'zh',
    variables: [
      { name: 'score', label: '成绩', type: 'numeric', measure: 'scale' },
      { name: 'gender', label: '性别', type: 'numeric', measure: 'nominal' },
    ],
    items: [{
      kind: 'table', id: 'item-1', runId: 1, title: '频率',
      script: 'FREQUENCIES /VARIABLES=score.',
      table: { caption: 'score', matrix: [['', 'N'], ['score', '30']] },
      notes: [],
    }, {
      // A chart is an output without a script: it is drawn from data.
      kind: 'image', id: 'chart-1-0', runId: 1, title: 'score 的直方图',
      artifactUrl: '/analytics/api/artifact?runId=1&name=chart.svg', alt: 'score 的直方图',
    }],
    tables: [], charts: [],
    splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    settings: { tableStyle: 'three-line', maxRows: 200000 },
    tableStyle: 'three-line',
    runs: [{ runId: 1, title: '频率', at: Date.now() }],
    task: null,
  }
  window.fetch = async (url, options) => {
    calls.push(String(url))
    const body = options?.body ? JSON.parse(String(options.body)) : null
    if (String(url).includes('api/previewImport')) {
      // The route answers what the file would become; the stub answers with the
      // options it was given, which is what the wizard must round-trip.
      globalThis.__previewBody = body
      const options = body?.options ?? {}
      const names = options.names ?? ['V1', 'V2']
      const types = options.types ?? ['numeric', 'string']
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          result: {
            path: body?.path,
            kind: 'delimited',
            encoding: options.encoding ?? 'auto',
            delimiter: options.delimiter ?? ',',
            hasHeader: options.hasHeader !== false,
            skipRows: options.skipRows ?? 0,
            sheet: null,
            sheets: [],
            totalRows: 2,
            columns: names.map((name, index) => ({ name, label: index === 0 ? '年龄' : '性别', type: types[index] ?? 'numeric', width: 12, missing: [] })),
            rows: [[21, '男'], [34, '女']],
            notes: ['第 1 列的表头「年龄」没有可用的 ASCII 字符，变量名改为「V1」，原表头保留为标签'],
          },
        }),
      }
    }
    if (String(url).includes('api/chart/redraw')) {
      globalThis.__redrawBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { runId: 11, redrawnFrom: body?.runId }, state: workState }) }
    }
    if (String(url).includes('api/chart/export')) {
      globalThis.__chartExportBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { path: body?.path, bytes: 4096 } }) }
    }
    if (String(url).includes('api/chartGrid')) {
      globalThis.__gridBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { runId: 9, charts: body?.items?.length ?? 0, layout: body?.layout }, state: workState }) }
    }
    if (String(url).includes('api/chart/options')) {
      globalThis.__chartOptionsBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: {
        runId: Number(body?.runId),
        title: 'score 的直方图',
        subtitle: 'N = 30',
        xLabel: '得分',
        yLabel: '',
        accent: '#2f6fbb',
        sortCategories: 'none',
      } }) }
    }
    if (String(url).includes('api/chart/update')) {
      globalThis.__chartPatchBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: workState }) }
    }
    if (String(url).includes('api/variable')) {
      globalThis.__variableBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: workState }) }
    }
    if (String(url).includes('api/reportBook')) {
      globalThis.__lastBookBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { path: body?.path, format: 'docx', bytes: 4096, tables: 1, figures: 0 } }) }
    }
    if (String(url).includes('api/dir')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, path: decodeURIComponent(String(url).split('path=')[1] ?? ''), entries: [], pick: null }) }
    }
    if (String(url).includes('api/open')) {
      globalThis.__openBody = body
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result: { kind: 'dataset', caseCount: 2 }, state: workState }) }
    }
    if (String(url).includes('api/heartbeat')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, signal: workState.signal }) }
    }
    if (String(url).includes('api/run')) {
      globalThis.__workRunBody = body
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, result: { runId: 7, items: [] }, state: workState }),
      }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, state: workState }) }
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    workRoot.render(React.createElement(registered.tabs[0].component, {
      ...props, scope: { sessionId: 'session-work', cwd: '/tmp' }, tab: null,
    }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  })

  const openMenu = async (label) => {
    const button = [...workHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent === label)
    assert.ok(button, `the ${label} menu exists`)
    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    return workHost.querySelector('.ap-menu-pop')
  }
  const clickIn = async (root, text) => {
    // A template button carries its label and the first line of its syntax, so
    // the match is on the leading text rather than the whole button.
    const target = [...root.querySelectorAll('button')]
      .find((node) => node.textContent === text || node.textContent.startsWith(text))
    assert.ok(target, `a button labelled ${text} is there: ${root.textContent.slice(0, 200)}`)
    await act(async () => {
      target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 60))
    })
    return target
  }

  // 文件 → 语法模板库: clicking a template appends it to the syntax tab.
  let pop = await openMenu('文件')
  const labels = [...pop.querySelectorAll('button')].map((node) => node.textContent)
  assert.ok(labels.includes('语法模板库…'), `the file menu offers the template library: ${labels.join(' / ')}`)
  assert.ok(labels.includes('运行历史…'), 'and the run history')
  assert.ok(labels.includes('导出报告（成册，勾选的表）…'), 'and the bound report')
  await clickIn(pop, '语法模板库…')
  const tmpl = workHost.querySelector('.ap-modal')
  assert.match(tmpl.textContent, /描述/, 'the library is grouped like an analysis menu')
  await clickIn(tmpl, '交叉表 + 卡方')
  const editor = workHost.querySelector('.ap-code-input')
  assert.ok(editor, 'the syntax tab has its editor')
  assert.match(editor.value, /CROSSTABS[\s\S]*CHISQ/, `the template landed in the editor: ${editor.value}`)
  // Appending, not replacing: a second click keeps the first program.
  pop = await openMenu('文件')
  await clickIn(pop, '语法模板库…')
  await clickIn(workHost.querySelector('.ap-modal'), '频率与集中趋势')
  assert.match(workHost.querySelector('.ap-code-input').value, /CROSSTABS/, 'the first template survives the second one')
  assert.match(workHost.querySelector('.ap-code-input').value, /FREQUENCIES/, 'and the second one is appended after it')

  // 文件 → 运行历史: a run made in the panel can be pasted back or replayed.
  const runButton = [...workHost.querySelectorAll('.ap-icon-btn')].find((node) => node.getAttribute('title') === '运行语法' || node.getAttribute('aria-label') === '运行语法')
  assert.ok(runButton, 'the toolbar has a run button')
  await act(async () => {
    runButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 120))
  })
  assert.match(String(globalThis.__workRunBody?.syntax ?? ''), /CROSSTABS/, 'the editor content is what ran')
  pop = await openMenu('文件')
  await clickIn(pop, '运行历史…')
  const runs = workHost.querySelector('.ap-modal')
  assert.match(runs.textContent, /运行 7/, 'the history lists the run by its id')
  assert.match(runs.textContent, /CROSSTABS/, 'and keeps the syntax that ran')
  await clickIn(runs, '插入语法')
  assert.match(workHost.querySelector('.ap-code-input').value, /^CROSSTABS/, 'inserting a run replaces the editor with that run')
  // The history survives a reload: it is the only copy of a script the user did
  // not save, so it has to be on disk-ish storage rather than in React state.
  const stored = globalThis.window.localStorage.getItem('ap.runHistory') ?? ''
  assert.match(stored, /CROSSTABS/, `the history is persisted: ${stored.slice(0, 120)}`)
  assert.match(stored, /"persist":false|"persist": true|persist/, 'and it records whether the run changed data')

  // 文件 → 导出报告（成册）: the tick selection is the binding order, and the
  // extension picks the format before anything is written.
  await act(async () => {
    const outputTab = [...workHost.querySelectorAll('.ap-view-tab')].find((node) => /输出/.test(node.textContent))
    outputTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 80))
  })
  const tick = workHost.querySelector('.ap-item input[type=checkbox]')
  assert.ok(tick, 'an output with a script can be ticked for the report')
  // A chart has no script: it was drawn from data, not computed by a statement.
  // Keying the tick box on `script` left the one output a report is most often
  // made of without a box at all.
  const chartBoxes = [...workHost.querySelectorAll('.ap-item')]
    .filter((node) => node.querySelector('img, .ap-chart'))
    .flatMap((node) => [...node.querySelectorAll('input[type=checkbox]')])
  assert.ok(chartBoxes.length >= 1, 'a chart row carries a tick box too, so it can be bound into a report')
  await act(async () => {
    tick.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  pop = await openMenu('文件')
  await clickIn(pop, '导出报告（成册，勾选的表）…')
  const book = workHost.querySelector('.ap-modal')
  assert.ok(book, 'the report dialog opened')
  assert.match(book.textContent, /\.html/, 'it says the extension picks the format')
  assert.match(book.textContent, /当前 1 项|1 项/, 'it counts what will be bound')
  const pathInput = book.querySelector('input[type=text]')
  assert.match(pathInput.value, /\.docx$/, `the path is prefilled with a docx name: ${pathInput.value}`)
  await clickIn(book, '选择路径')
  const body = globalThis.__lastBookBody
  assert.ok(Array.isArray(body?.items) && body.items.length === 1, 'only the ticked output travels')
  assert.equal(body.items[0], 'item-1', 'by id, in tick order')

  // The toolbar tip answers immediately — a tooltip that waits is one the user
  // reads after guessing the icon — and it must be readable: the colour pair is
  // fixed, because the skin's tokens can be translucent and the old colour-mix
  // tip ended up printed in the background colour.
  const toolbar = workHost.querySelector('.ap-toolbar')
  const icons = [...toolbar.querySelectorAll('.ap-icon-btn')]
  assert.ok(icons.length >= 5, 'the toolbar has its icons')
  const hover = async (node, wait = 30) => {
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, wait))
    })
  }
  await hover(icons[0])
  const firstTip = workHost.querySelector('.ap-tip')
  assert.ok(firstTip, 'the tip appears at once, with no pause')
  assert.equal(firstTip.textContent, icons[0].getAttribute('aria-label'), 'the tip names the icon under the pointer')
  // role="tooltip" would be restyled by the host skins' [role=tooltip] rule at a
  // higher specificity (measured 1.06:1 in the blue-fantasy skin), so this tip
  // deliberately carries no role.
  assert.notEqual(firstTip.getAttribute('role'), 'tooltip', 'the tip is not a skin-styled tooltip role')
  // The data-view button titles a whole sentence; the tip must still read like
  // the other icons, so the text comes from aria-label, not title.
  assert.match(String(icons[2].getAttribute('title') ?? ''), /数据视图正在显示/, 'that button keeps its long title')
  await hover(icons[2])
  const longTip = workHost.querySelector('.ap-tip')
  assert.equal(longTip.textContent, icons[2].getAttribute('aria-label'), 'the tip prefers the short name over the long title')
  assert.equal(icons[0].hasAttribute('title'), false, 'the native tooltip is taken away while the bar owns the tip')
  // The stylesheet, not the inline style: `--ap-panel` can be translucent, and
  // the colour-mix tip then printed its text in the background colour.
  const tipRule = /(\.ap-tip\s*\{[^}]*\})/.exec(readFileSync(join(root, 'client.js'), 'utf8'))?.[0] ?? ''
  assert.ok(tipRule.length > 0, 'the tip has its own rule')
  assert.doesNotMatch(tipRule, /color-mix/, 'the tip colours are fixed, not mixed from tokens')
  assert.match(tipRule, /background:#232323/i, 'dark chip')
  assert.match(tipRule, /color:#f7f7f7/i, 'light text')
  await hover(icons[1])
  const secondTip = workHost.querySelector('.ap-tip')
  assert.ok(secondTip, 'moving to the next icon switches at once')
  assert.equal(secondTip.textContent, icons[1].getAttribute('aria-label'), 'and it is the new icon name, not the old one')
  await act(async () => {
    toolbar.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true, relatedTarget: window.document.body }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(workHost.querySelector('.ap-tip'), null, 'leaving the bar hides the tip')
  assert.equal(icons[1].hasAttribute('title'), true, 'and gives the native title back')
  // Every icon the pointer passed over loses its title while the bar owns the
  // tip; restoring only the last one left the earlier icons without a title for
  // the rest of the session.
  assert.equal(icons[0].hasAttribute('title'), true, 'the icon passed through earlier got its title back too')

  // 文件 → 导入向导…: the file is read as a preview first, and every change
  // re-asks before anything is imported. Without this, a Chinese heading that
  // turns into V1 or a numeric column read as text is only noticed afterwards.
  pop = await openMenu('文件')
  await clickIn(pop, '导入向导…')
  // The browser lists the cwd on mount and fills the path box when the listing
  // arrives; typing before that would be overwritten.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
  const picker = workHost.querySelector('.ap-modal')
  assert.ok(picker, 'the file browser opens for the wizard')
  const wizardPathInput = picker.querySelector('input[type=text]')
  assert.ok(wizardPathInput, 'the browser has a path box')
  // React installs its own value setter on the input, so a plain assignment
  // moves the tracker too and onChange never sees a change. Go through the
  // prototype setter, which is what a real keystroke does.
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setValue.call(wizardPathInput, '/tmp/wizard.csv')
    wizardPathInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  await clickIn(picker, '选择路径')
  const wizard = [...workHost.querySelectorAll('.ap-modal')].at(-1)
  assert.match(wizard.textContent, /导入向导/, 'the wizard is what opened')
  assert.equal(globalThis.__previewBody?.path, '/tmp/wizard.csv', 'the preview was asked for that file')
  const nameBox = wizard.querySelector('.ap-wiz-name')
  assert.equal(nameBox.value, 'V1', 'the column name the import would use is shown and editable')
  assert.equal(nameBox.getAttribute('title'), '原表头：年龄', 'the heading that could not be kept is still visible')
  assert.match(wizard.textContent, /共 2 行、2 列/, 'the preview counts the rows and columns')
  assert.match(wizard.textContent, /年龄/, 'and repeats the rename note')
  const skipBox = [...wizard.querySelectorAll('input[type=number]')][0]
  assert.ok(skipBox, 'the skip-rows field is there')
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setValue.call(skipBox, '1')
    skipBox.dispatchEvent(new window.Event('input', { bubbles: true }))
    // React listens for focusout, not blur (blur does not bubble).
    skipBox.dispatchEvent(new window.Event('focusout', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.equal(globalThis.__previewBody?.options?.skipRows, 1, 'changing the skipped lines reads the file again')
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setValue.call(nameBox, 'age')
    nameBox.dispatchEvent(new window.Event('input', { bubbles: true }))
    const typeSelect = wizard.querySelector('.ap-wiz-type')
    typeSelect.value = 'string'
    typeSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  await clickIn(wizard, '导入')
  assert.equal(globalThis.__openBody?.path, '/tmp/wizard.csv', 'importing opens the file the wizard previewed')
  assert.deepEqual(globalThis.__openBody?.options?.names, ['age', 'V2'], 'the edited variable name is used')
  assert.deepEqual(globalThis.__openBody?.options?.types, ['string', 'string'], 'so is the edited type')
  assert.equal(globalThis.__openBody?.options?.skipRows, 1, 'and the skipped lines')
  assert.deepEqual(globalThis.__openBody?.options?.missing, ['NA', '-9'], 'the missing markers are passed as a list')
  // 图形 → 图表拼版…: the ticked charts become one picture, in tick order.
  pop = await openMenu('图形')
  await clickIn(pop, '图表拼版…')
  const gridSheet = workHost.querySelector('.ap-modal')
  assert.match(gridSheet.textContent, /图表拼版/, 'the grid dialog opens')
  const chartCount = (workState.items ?? []).filter((item) => item.kind === 'image').length
  const boxes = [...gridSheet.querySelectorAll('input[type=checkbox]')]
  assert.ok(chartCount >= 1, 'the fixture has a chart')
  assert.equal(boxes.length, chartCount, 'every chart in the output is offered')
  assert.ok(boxes.every((box) => box.checked), 'and all of them start ticked')
  const layoutSelect = gridSheet.querySelector('select')
  assert.deepEqual([...layoutSelect.options].map((option) => option.value), ['2x2', '1x2', '2x1'], 'the three layouts are there')
  await act(async () => {
    layoutSelect.value = '1x2'
    layoutSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickIn(gridSheet, '拼版')
  assert.equal(globalThis.__gridBody?.items?.length, chartCount, 'every ticked chart is sent')
  assert.equal(globalThis.__gridBody?.layout, '1x2', 'with the chosen layout')

  // 图表编辑器 → 副标题: what the title cannot say, without retyping the title.
  const workOutTab = [...workHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
  await act(async () => {
    workOutTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const editButton = [...workHost.querySelectorAll('.ap-tool')].find((node) => node.textContent === '编辑图表')
  assert.ok(editButton, 'the chart row has an edit button')
  await act(async () => {
    editButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const chartEditor = workHost.querySelector('.ap-modal')
  assert.match(chartEditor.textContent, /副标题/, 'the editor offers a subtitle')
  assert.equal(Number(globalThis.__chartOptionsBody?.runId), 1, 'the editor first reads what the chart looks like')
  const editorInputs = [...chartEditor.querySelectorAll('input[type=text]')]
  assert.equal(editorInputs.length, 4, 'title, subtitle and the two axis titles')
  assert.equal(editorInputs[0].value, 'score 的直方图', 'the title is prefilled, not blank')
  assert.equal(editorInputs[1].value, 'N = 30', 'so is the subtitle it already has')
  assert.equal(editorInputs[2].value, '得分', 'and the axis title')
  const subtitleInput = editorInputs[1]
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setValue.call(subtitleInput, 'N = 30，M = 4.2')
    subtitleInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickIn(chartEditor, '应用')
  assert.equal(globalThis.__chartPatchBody?.subtitle, 'N = 30，M = 4.2', 'the subtitle travels with the patch')
  assert.equal(globalThis.__chartPatchBody?.xLabel, undefined, 'an untouched axis title is not sent, so it cannot be cleared')
  assert.equal(globalThis.__chartPatchBody?.accent, undefined, 'nor the colour')
  assert.equal(globalThis.__chartPatchBody?.title, undefined, 'nor the title')

  // 重绘…: the same data as another kind, and the old chart stays.
  const redrawButton = [...workHost.querySelectorAll('.ap-tool')].find((node) => node.textContent === '重绘…')
  assert.ok(redrawButton, 'the chart row offers a redraw')
  await act(async () => {
    redrawButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const redrawSheet = workHost.querySelector('.ap-modal')
  assert.match(redrawSheet.textContent, /重绘为另一种图/, 'the redraw dialog opens')
  const typeSelect = redrawSheet.querySelector('select')
  await act(async () => {
    typeSelect.value = 'boxplot'
    typeSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickIn(redrawSheet, '重绘')
  assert.equal(globalThis.__redrawBody?.type, 'boxplot', 'the chosen type is sent')
  assert.equal(Number(globalThis.__redrawBody?.runId), 1, 'and the chart it came from')

  // PNG 倍率: the select in the row decides what the export writes.
  const scaleSelect = [...workHost.querySelectorAll('.ap-export-scale')][0]
  assert.ok(scaleSelect, 'the row offers an export magnification')
  assert.deepEqual([...scaleSelect.options].map((option) => option.value), ['1', '2', '3', '4'], 'four steps, 1x to 4x')
  await act(async () => {
    scaleSelect.value = '3'
    scaleSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const pngButton = [...workHost.querySelectorAll('.ap-tool')].find((node) => node.textContent === '导出 PNG')
  await act(async () => {
    pngButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const exportSheet = workHost.querySelector('.ap-modal')
  const exportPick = exportSheet?.querySelector('.ap-picker, .ap-file-list, ul')
  assert.ok(exportSheet, 'the file chooser opens')
  await clickIn(exportSheet, '选择路径')
  assert.equal(globalThis.__chartExportBody?.scale, 3, 'the chosen magnification reaches the export call')

  // 线性回归 has a 图 tab: PSPP prints no regression plots, so they are drawn
  // from the same fit and must be offered where SPSS offers them.
  pop = await openMenu('分析')
  const regressionGroup = [...pop.querySelectorAll('button')].find((node) => String(node.textContent).startsWith('回归'))
  await act(async () => {
    regressionGroup?.dispatchEvent(new window.MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const linearEntry = [...(regressionGroup?.parentElement?.querySelectorAll('.ap-sub-pop button') ?? [])]
    .find((node) => String(node.textContent).startsWith('线性'))
  assert.ok(linearEntry, 'the regression dialog is reachable')
  await act(async () => {
    linearEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const regressionSheet = workHost.querySelector('.ap-modal')
  assert.match(regressionSheet.textContent, /图（PSPP 不画/, 'the regression dialog offers plots')
  await clickIn(regressionSheet, '图（PSPP 不画')
  assert.match(workHost.querySelector('.ap-modal').textContent, /残差散点图/, 'the residual plot is offered')
  assert.match(workHost.querySelector('.ap-modal').textContent, /正态 P-P 图/, 'and the normal P-P plot')
  await clickIn(workHost.querySelector('.ap-modal'), '取消')

  // The compute builder: suggestions come from the spec, and the expression is
  // checked before anything reaches the engine.
  assert.equal(hooks.checkExpression('score * 2 + gender', 'double', workState.variables ?? []), null,
    'a plain expression over existing variables passes')
  assert.match(String(hooks.checkExpression('score * 2)', 'double', workState.variables ?? [])),
    /多了一个右括号/)
  assert.match(String(hooks.checkExpression('score * (2', 'double', workState.variables ?? [])),
    /少了一个右括号/)
  assert.match(String(hooks.checkExpression('scor * 2', 'double', workState.variables ?? [])),
    /不是当前数据集里的变量/)
  assert.match(String(hooks.checkExpression('score *', 'double', workState.variables ?? [])),
    /还缺一个运算对象/, 'a dangling operator is caught here, not by the engine')
  assert.equal(hooks.checkExpression('MEAN(score, gender)', 'double', workState.variables ?? []), null,
    'a known function is allowed')

  pop = await openMenu('转换')
  const computeEntry = [...pop.querySelectorAll('button')].find((node) => String(node.textContent).startsWith('计算变量'))
  assert.ok(computeEntry, 'the compute dialog is reachable')
  await act(async () => {
    computeEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const computeSheet = workHost.querySelector('.ap-modal')
  assert.ok(computeSheet, 'the compute dialog opens')
  const expressionInput = [...computeSheet.querySelectorAll('input')].find((node) => node.getAttribute('placeholder') === 'age * 2')
  assert.ok(expressionInput, 'the expression box is there')
  const suggestButtons = [...computeSheet.querySelectorAll('.ap-suggest-btn')]
  assert.ok(suggestButtons.length >= 10, 'the functions and variables are offered as buttons')
  await act(async () => {
    const mean = suggestButtons.find((node) => node.textContent === 'MEAN(')
    mean.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(expressionInput.value, 'MEAN(', 'clicking a function inserts it')
  await clickIn(computeSheet, '取消')

  // 变量视图的批量修改：右键菜单进入，一次提交一个 patch。
  const varTab = [...workHost.querySelectorAll('.ap-view-tab')].find((node) => String(node.textContent) === '变量视图')
  await act(async () => {
    varTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const varRows = [...workHost.querySelectorAll('.ap-grid tbody tr')]
  assert.ok(varRows.length >= 2, 'the variable grid has rows')
  await act(async () => {
    varRows[0].dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const batchEntry = [...workHost.querySelectorAll('button.ap-var-item')]
    .find((node) => String(node.textContent).includes('批量修改'))
  assert.ok(batchEntry, 'the batch entry is in the context menu')
  await act(async () => {
    batchEntry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const batchSheet = workHost.querySelector('.ap-modal')
  assert.ok(batchSheet, 'the batch dialog opens')
  const measureSelect = [...batchSheet.querySelectorAll('select')].pop()
  await act(async () => {
    measureSelect.value = 'nominal'
    measureSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickIn(batchSheet, '应用')
  assert.equal(globalThis.__variableBody?.action, 'updateMany', 'one call carries the whole batch')
  assert.deepEqual(globalThis.__variableBody?.patch?.measure, 'nominal', 'and only the fields the user set')

  // Alt+1…4 switches the view; Ctrl+Enter is documented in the shortcuts
  // table, so the two rows in that table must match something real.
  await act(async () => {
    workHost.dispatchEvent(new window.KeyboardEvent('keydown', { key: '3', altKey: true, bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  assert.ok([...workHost.querySelectorAll('.ap-view-tab')].some((tab) => tab.textContent === '语法' && String(tab.className).includes('ap-active')), 'Alt+3 lands on the syntax view')

  // Ctrl+Shift+F 是「查找过程」，不能落到数据「查找」上。两个 keydown 处理
  // 函数都会响应：菜单栏那个原来被 Alt 守卫挡死，数据网格那个不判 Shift。
  await act(async () => {
    workHost.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  const finderModal = [...workHost.querySelectorAll('.ap-modal')].at(-1)
  assert.equal(finderModal?.querySelector('input[type="search"]') !== null, true, 'Ctrl+Shift+F opens the procedure finder')
  assert.match(finderModal.textContent, /查找过程/, 'and it is the procedure finder, not the data one')
  assert.equal(finderModal.textContent.includes('查找内容'), false, 'the data find dialog stays closed')
  await act(async () => {
    const cancel = [...finderModal.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
    cancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  // 数据「查找」那一支在 jsdom 里跑不起来（它要求 root.offsetParent 非空，
  // 而 jsdom 对任何元素都返回 null），所以只在源码层面钉住「Shift 不再被抢」。
  assert.match(
    clientSource,
    /if \(key === 'f'\) \{[\s\S]{0,200}?if \(event\.shiftKey\) return/,
    'the data find dialog ignores Ctrl+Shift+F so the procedure finder keeps it',
  )

  await openMenu('帮助')
  const helpPop = workHost.querySelector('.ap-menu-pop')
  const shortcutsEntry = [...helpPop.querySelectorAll('button')].find((node) => node.textContent === '快捷键一览…')
  assert.ok(shortcutsEntry, 'the help menu offers the shortcut sheet')
  shortcutsEntry.click()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
  const keysSheet = workHost.querySelector('.ap-modal')
  assert.ok(keysSheet && keysSheet.textContent.includes('Ctrl+Enter'), 'the sheet lists Ctrl+Enter')
  assert.ok(keysSheet.textContent.includes('Alt+1'), 'and the view switch')
  await clickIn(keysSheet, '关闭')

  const backToVars = [...workHost.querySelectorAll('.ap-view-tab')].find((tab) => tab.textContent === '变量视图')
  await clickIn(workHost, '变量视图')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })


  await act(async () => { workRoot.unmount() })
  console.log('ok  syntax templates, run history, bound report, the toolbar tip, the grid, the subtitle, the redraw, the export scale, the regression plots and the compute builder')
}

// UI batch: the two browser buttons, column-width reset, the multiple-response
// panel close, filter dialog, variable search, modal accessibility, busy state,
// loading state, notify stability and the windowed numeric alignment.
{
  const uiHost = window.document.createElement('div')
  window.document.body.appendChild(uiHost)
  const uiRoot = createRoot(uiHost)
  const uiState = {
    id: 'session-ui',
    version: '0.57.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/ui.sav', name: 'ui.sav', caseCount: 2, dirty: false,
      variables: [
        { name: 'score', label: '成绩', type: 'numeric', measure: 'scale' },
        { name: 'gender', label: '性别', type: 'numeric', measure: 'nominal' },
      ],
    },
    locale: 'zh',
    items: [{
      kind: 'table', id: 'ui-item-1', runId: 1, title: '频率',
      table: { caption: 'score', matrix: [['', 'N'], ['score', '2']] },
      notes: [],
    }, {
      kind: 'image', id: 'ui-chart-1', runId: 1, title: 'score 的直方图',
      artifactUrl: '/analytics/api/artifact?runId=1&name=chart.svg', alt: 'score 的直方图',
    }],
    importNotes: [],
    mrSets: [{ name: '$q1', label: '', kind: 'mcgroup', variables: ['score', 'gender'] }],
    splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    settings: { tableStyle: 'three-line', maxRows: 200000 },
    tableStyle: 'three-line',
    history: { undo: 0, redo: 0 },
    signal: { id: 'session-ui', items: 2 },
  }
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  let runCalls = 0
  let deferRun = false
  let finishRun = null
  let closeFails = false
  let labelFileReads = 0
  const labelReadDeferred = new Map()
  const labelCalls = []
  const writeCalls = []
  window.fetch = async (url, options) => {
    const target = String(url)
    const body = options && options.body ? JSON.parse(String(options.body)) : null
    if (target.includes('api/state')) return answer({ ok: true, state: uiState })
    if (target.includes('api/heartbeat')) return answer({ ok: true, signal: uiState.signal })
    if (target.includes('api/rows')) return answer({ ok: true, page: { rows: [[1, 2], [3, 4]], total: 2, offset: 0 } })
    if (target.includes('api/dir')) return answer({ ok: true, path: '/tmp', entries: [], pick: null })
    if (target.includes('api/readFile')) {
      labelFileReads += 1
      const path = body?.path
      if (path === '/tmp/slow.csv' || path === '/tmp/slowfail.csv') {
        await new Promise((resolve) => { labelReadDeferred.set(path, resolve) })
      }
      if (path === '/tmp/slowfail.csv') throw new Error('读取失败')
      const text = path === '/tmp/slow.csv' ? '1,慢' : path === '/tmp/fast.csv' ? '1,快' : '1,男\n2,女'
      return answer({ ok: true, result: { text } })
    }
    if (target.includes('api/valuelabels')) {
      labelCalls.push(body)
      return answer({ ok: true, state: uiState })
    }
    if (target.includes('api/writeText')) {
      writeCalls.push(body)
      return answer({ ok: true, result: { path: body.path, bytes: String(body.text).length } })
    }
    if (target.includes('api/run')) {
      runCalls += 1
      globalThis.__uiRunBody = body
      if (deferRun) await new Promise((resolve) => { finishRun = resolve })
      return answer({ ok: true, result: { runId: 7, items: [] }, state: uiState })
    }
    if (target.includes('api/update')) return answer({ ok: true, latest: '0.57.0', newer: false, url: '' })
    if (target.includes('api/close')) {
      if (closeFails) return answer({ ok: false, error: '关闭工作区失败' })
      return answer({ ok: true, state: uiState })
    }
    return answer({ ok: true, state: uiState })
  }
  globalThis.fetch = window.fetch
  const realSetInterval = window.setInterval
  const realClearInterval = window.clearInterval
  let intervalSets = 0
  let intervalClears = 0
  window.setInterval = (...args) => { intervalSets += 1; return realSetInterval(...args) }
  window.clearInterval = (...args) => { intervalClears += 1; return realClearInterval(...args) }
  window.localStorage.setItem('ap.colWidths', JSON.stringify({ score: 200 }))
  await act(async () => {
    uiRoot.render(React.createElement(registered.tabs[0].component, {
      ...props, scope: { sessionId: 'session-ui', cwd: '/tmp' }, tab: null,
    }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  })
  const modals = () => [...uiHost.querySelectorAll('.ap-modal')]
  const openMenu = async (label) => {
    const button = [...uiHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === label)
    assert.ok(button, 'the ' + label + ' menu exists')
    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    return uiHost.querySelector('.ap-menu-pop')
  }
  const clickExact = async (root, text) => {
    const target = [...root.querySelectorAll('button')].find((node) => node.textContent.trim() === text)
    assert.ok(target, 'a button labelled ' + text + ' is there: ' + root.textContent.slice(0, 160))
    await act(async () => {
      target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    return target
  }
  const typeInto = async (input, value) => {
    const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value)
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }
  const headerFor = (name) => [...uiHost.querySelectorAll('.ap-grid thead th')]
    .find((node) => node.textContent.includes(name))

  // P0 column widths: the saved width is applied, and 恢复默认 clears both the
  // state and the localStorage key (it used to delete the key "null").
  assert.equal(headerFor('score')?.style.width, '200px', 'the saved column width is applied')
  let pop = await openMenu('视图')
  await clickExact(pop, '列宽全部恢复默认')
  assert.equal(headerFor('score')?.style.width, '96px', '恢复默认 gives the column its default width back')
  assert.equal(window.localStorage.getItem('ap.colWidths'), null, 'and removes the saved widths')

  // P0 multiple-response panel: 收起 hides it and the menu entry opens it again.
  assert.ok(uiHost.querySelector('.ap-mr-panel'), 'the multiple-response panel starts open')
  await clickExact(uiHost.querySelector('.ap-mr-panel'), '收起')
  assert.ok(!uiHost.querySelector('.ap-mr-panel'), '收起 hides the multiple-response panel')
  pop = await openMenu('转换')
  await clickExact(pop, '多选题面板…')
  assert.ok(uiHost.querySelector('.ap-mr-panel'), '转换 → 多选题面板… opens it again')

  // P0 ValueLabelDialog: picking a label file keeps the chosen target and the
  // merge/apply options, and the labels land on that target.
  pop = await openMenu('数据')
  await clickExact(pop, '批量导入值标签…')
  let dialog = modals().at(-1)
  assert.match(dialog.textContent, /批量导入值标签/)
  const targetSelect = dialog.querySelector('select')
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(targetSelect, 'gender')
    targetSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(targetSelect.value, 'gender', 'the target variable can be changed before browsing')
  const boxFor = (root, text) => [...root.querySelectorAll('input[type=checkbox]')]
    .find((box) => box.parentElement?.textContent?.includes(text))
  const mergeBox = boxFor(dialog, '保留原有标签')
  const applyBox = boxFor(dialog, '同类型变量')
  assert.ok(mergeBox && applyBox, 'the merge and apply-to-siblings boxes are there')
  await act(async () => {
    mergeBox.click()
    applyBox.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(mergeBox.checked, true)
  assert.equal(applyBox.checked, true)
  await clickExact(dialog, '从文件读取…')
  let shelf = modals().at(-1)
  assert.equal(shelf.querySelector('.ap-modal-title').textContent.trim(), '选择值标签文件', 'the value-label file browser opens')
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/labels.csv')
  await clickExact(shelf, '选择路径')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  dialog = modals().at(-1)
  assert.equal(modals().length, 1, 'the value-label dialog stays mounted after the picker closes')
  assert.equal(dialog.querySelector('select').value, 'gender', 'the target variable survives the file pick')
  assert.equal(boxFor(dialog, '保留原有标签').checked, true, 'merge survives the file pick')
  assert.equal(boxFor(dialog, '同类型变量').checked, true, 'apply-to-siblings survives the file pick')
  assert.match(dialog.querySelector('textarea')?.value ?? '', /1,男\n2,女/, 'the picked file text is loaded into the dialog')
  assert.equal(labelFileReads, 1, 'the picked file is read once')
  await clickExact(dialog, '导入')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
  assert.equal(labelCalls.length, 2, 'the labels go to the chosen variable and its same-type sibling')
  assert.ok(labelCalls.some((call) => call.name === 'gender'), 'the original target keeps the labels')
  assert.ok(labelCalls.some((call) => call.name === 'score'), 'the same-type sibling gets them too')
  for (const call of labelCalls) {
    assert.deepEqual(call.labels, { '1': '男', '2': '女' })
    assert.equal(call.merge, true, 'merge survives the file pick')
  }

  pop = await openMenu('数据')
  await clickExact(pop, '批量导入值标签…')
  dialog = modals().at(-1)
  await clickExact(dialog, '从文件读取…')
  shelf = modals().at(-1)
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/slow.csv')
  await clickExact(shelf, '选择路径')
  dialog = modals().at(-1)
  await clickExact(dialog, '从文件读取…')
  shelf = modals().at(-1)
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/fast.csv')
  await clickExact(shelf, '选择路径')
  dialog = modals().at(-1)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
  assert.match(dialog.querySelector('textarea')?.value ?? '', /1,快/, 'the newer file pick is shown first')
  await act(async () => {
    labelReadDeferred.get('/tmp/slow.csv')?.()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.match(dialog.querySelector('textarea')?.value ?? '', /1,快/, 'the slower earlier read does not overwrite the newer pick')
  await clickExact(dialog, '从文件读取…')
  shelf = modals().at(-1)
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/slowfail.csv')
  await clickExact(shelf, '选择路径')
  dialog = modals().at(-1)
  await clickExact(dialog, '从文件读取…')
  shelf = modals().at(-1)
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/fast.csv')
  await clickExact(shelf, '选择路径')
  dialog = modals().at(-1)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
  await act(async () => {
    labelReadDeferred.get('/tmp/slowfail.csv')?.()
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.match(dialog.querySelector('textarea')?.value ?? '', /1,快/, 'the newer text stays after the earlier read fails')
  assert.ok(!dialog.querySelector('.ap-error'), 'the earlier failure does not replace the newer pick')
  await clickExact(dialog, '取消')

  // P0 OutputDoc: 导出 CSV… opens the item CSV browser and writes the table to
  // the chosen path.
  await clickExact(uiHost, '输出')
  const exportCsvButton = [...uiHost.querySelectorAll('.ap-tool')].find((node) => node.textContent.trim() === '导出 CSV…')
  assert.ok(exportCsvButton, 'a table offers 导出 CSV…')
  await act(async () => {
    exportCsvButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  shelf = modals().at(-1)
  assert.equal(shelf.querySelector('.ap-modal-title').textContent.trim(), '导出表格到…', 'the CSV path browser opens')
  await typeInto(shelf.querySelector('input[type="text"]'), '/tmp/table.csv')
  await clickExact(shelf, '选择路径')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
  assert.equal(writeCalls.length, 1, 'picking a path writes the CSV')
  assert.equal(writeCalls[0].path, '/tmp/table.csv')
  assert.match(writeCalls[0].text, /score,2/, 'the exported text is the table CSV')
  assert.match(uiHost.querySelector('.ap-toast')?.textContent ?? '', /已导出/, 'the export is reported')

  // P2 FILTER BY: the spec builds both set and clear syntax, and the menu dialog
  // sends them through api/run.
  const filterSpec = hooks.ANALYSIS_SPECS.filter
  assert.ok(filterSpec && typeof filterSpec.build === 'function', 'the filter dialog spec is exported')
  assert.equal(filterSpec.build({ variable: 'score' }).syntax, 'FILTER BY score.\nEXECUTE.')
  assert.equal(filterSpec.build({}).syntax, 'FILTER OFF.\nEXECUTE.')
  pop = await openMenu('数据')
  await clickExact(pop, '筛选个案…')
  dialog = modals().at(-1)
  assert.match(dialog.textContent, /筛选个案/)
  const scoreVar = [...dialog.querySelectorAll('.ap-dlg-var')].find((node) => node.textContent.trim().startsWith('score'))
  assert.ok(scoreVar, 'the filter dialog lists the variables')
  await act(async () => {
    scoreVar.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickExact(dialog, '确定')
  assert.equal(globalThis.__uiRunBody?.syntax, 'FILTER BY score.\nEXECUTE.', '确定 runs FILTER BY')
  pop = await openMenu('数据')
  await clickExact(pop, '筛选个案…')
  dialog = modals().at(-1)
  await clickExact(dialog, '确定')
  assert.equal(globalThis.__uiRunBody?.syntax, 'FILTER OFF.\nEXECUTE.', 'confirming with no variable clears the filter')

  // P1 submenu: the parent toggles on click and exposes aria-expanded, without
  // removing the CSS hover path.
  pop = await openMenu('分析')
  const subParent = [...pop.querySelectorAll('button')].find((node) => node.textContent.startsWith('描述统计'))
  assert.ok(subParent, 'the analysis menu has the 描述统计 submenu')
  assert.equal(subParent.getAttribute('aria-expanded'), 'false')
  await act(async () => {
    subParent.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(subParent.getAttribute('aria-expanded'), 'true', 'clicking the parent expands its submenu')
  assert.ok(subParent.parentElement.classList.contains('ap-sub-open'), 'the parent carries the open class')
  const descriptivesItem = [...subParent.parentElement.querySelectorAll('.ap-sub-pop button')]
    .find((node) => node.textContent.trim() === '描述…')
  assert.ok(descriptivesItem, 'the submenu entries remain reachable')
  await act(async () => {
    descriptivesItem.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  dialog = modals().at(-1)
  assert.ok(dialog, 'clicking a submenu entry opens its dialog')

  // P2 variable search: local filtering, empty result note, selection preserved.
  const scoreLabel = [...dialog.querySelectorAll('.ap-dlg-var')].find((node) => node.textContent.trim().startsWith('score'))
  await act(async () => {
    scoreLabel.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const searchBox = dialog.querySelector('.ap-dlg-search')
  assert.ok(searchBox, 'the variable list has a search box')
  await typeInto(searchBox, 'gender')
  assert.deepEqual([...dialog.querySelectorAll('.ap-dlg-var')].map((node) => node.textContent.trim().split(/\s+/)[0]), ['gender'], 'the search filters by name or label')
  await typeInto(searchBox, 'zzz')
  assert.equal(dialog.querySelectorAll('.ap-dlg-var').length, 0, 'no name matches leaves the list empty')
  assert.match(dialog.textContent, /没有匹配的变量/, 'the empty search result says so')
  assert.ok([...dialog.querySelectorAll('.ap-dlg-box')].some((box) => box.textContent.includes('score')), 'filtering does not deselect the chosen variable')
  await clickExact(dialog, '重置')
  assert.equal(dialog.querySelector('.ap-dlg-search')?.value, '', '重置 clears the variable search')
  assert.deepEqual(
    [...dialog.querySelectorAll('.ap-dlg-var')].map((node) => node.textContent.trim().split(/\s+/)[0]),
    ['score', 'gender'],
    '重置 brings back the full variable list',
  )
  await clickExact(dialog, '取消')

  // P1 modal accessibility: aria-modal/labelledby, Esc close, focus restoration,
  // Tab containment, and aria semantics on menus/tabs.
  assert.equal(uiHost.querySelector('.ap-tabstrip')?.getAttribute('role'), 'tablist')
  assert.equal(uiHost.querySelector('.ap-tabstrip [role="tab"][aria-selected="true"]')?.textContent, '输出')
  assert.equal(uiHost.querySelector('.ap-menu-button')?.getAttribute('aria-haspopup'), 'menu')
  const openButton = uiHost.querySelector('button[title="打开数据"]')
  assert.ok(openButton, 'the toolbar has its open button')
  openButton.focus()
  await act(async () => {
    openButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  dialog = modals().at(-1)
  assert.ok(dialog, 'opening a file browser shows a modal')
  assert.equal(dialog.getAttribute('role'), 'dialog')
  assert.equal(dialog.getAttribute('aria-modal'), 'true', 'the modal is marked modal')
  const labelledBy = dialog.getAttribute('aria-labelledby')
  const titleNode = labelledBy ? window.document.getElementById(labelledBy) : null
  assert.ok(titleNode && dialog.contains(titleNode), 'aria-labelledby points at the title inside the modal')
  assert.ok(dialog.contains(window.document.activeElement), 'focus moves into the modal')
  await act(async () => {
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  assert.equal(modals().length, 0, 'Escape closes the modal')
  assert.ok(window.document.activeElement === openButton, 'closing returns focus to the trigger')

  pop = await openMenu('帮助')
  await clickExact(pop, '关于 PSPP 分析')
  dialog = modals().at(-1)
  const focusables = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]:not([tabindex="-1"])')]
  assert.ok(focusables.length > 1, 'the about dialog has focusable controls')
  focusables[focusables.length - 1].focus()
  await act(async () => {
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.ok(window.document.activeElement === focusables[0], 'Tab wraps from the last control to the first')
  await act(async () => {
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  assert.equal(modals().length, 0, 'Escape closes the about dialog')

  // P1 busy indicator lives in the status bar, not the hideable toolbar; run
  // and the dialog confirm guard against duplicate submissions.
  pop = await openMenu('视图')
  const toolbarToggle = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim().endsWith('工具栏'))
  await clickExact(pop, toolbarToggle.textContent.trim())
  assert.ok(!uiHost.querySelector('.ap-toolbar'), 'the toolbar can be hidden')
  deferRun = true
  runCalls = 0
  pop = await openMenu('数据')
  await clickExact(pop, '关闭加权')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
  assert.match(uiHost.querySelector('.ap-status .ap-busy')?.textContent ?? '', /处理中…/, 'busy is shown in the status bar with the toolbar hidden')
  pop = await openMenu('帮助')
  await clickExact(pop, '关于 PSPP 分析')
  dialog = modals().at(-1)
  assert.match(dialog?.textContent ?? '', /关于 PSPP 分析/, 'an unrelated menu still opens while a run is in flight')
  await clickExact(dialog, '关闭')
  pop = await openMenu('图形')
  await clickExact(pop, '直方图…')
  dialog = modals().at(-1)
  const chartVar = [...dialog.querySelectorAll('.ap-dlg-var')].find((node) => node.textContent.trim().startsWith('score'))
  assert.ok(chartVar, 'the chart dialog lists the variables')
  await act(async () => {
    chartVar.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  assert.equal(dialog.querySelector('.ap-modal-foot .ap-primary').disabled, true, 'the chart dialog confirm is disabled while busy')
  await clickExact(dialog, '取消')
  pop = await openMenu('数据')
  await clickExact(pop, '关闭加权')
  assert.equal(runCalls, 1, 'a second menu action while busy does not start another run')
  finishRun()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
  assert.ok(!uiHost.querySelector('.ap-busy'), 'the busy notice clears when the run finishes')
  deferRun = false

  runCalls = 0
  deferRun = true
  pop = await openMenu('分析')
  const parent2 = [...pop.querySelectorAll('button')].find((node) => node.textContent.startsWith('描述统计'))
  await act(async () => {
    parent2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const desc2 = [...parent2.parentElement.querySelectorAll('.ap-sub-pop button')].find((node) => node.textContent.trim() === '描述…')
  await act(async () => {
    desc2.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  dialog = modals().at(-1)
  const score2 = [...dialog.querySelectorAll('.ap-dlg-var')].find((node) => node.textContent.trim().startsWith('score'))
  await act(async () => {
    score2.querySelector('input').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const okButton = dialog.querySelector('.ap-modal-foot .ap-primary')
  await act(async () => {
    okButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    okButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(runCalls, 1, 'double-clicking 确定 sends one run, not two')
  finishRun()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)) })
  deferRun = false

  // P1 checkForUpdate reads st.version when the host omits current (it used to
  // reference an undeclared state and throw).
  pop = await openMenu('帮助')
  await clickExact(pop, '检查更新…')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.match(uiHost.querySelector('.ap-toast')?.textContent ?? '', /已是最新版本（0\.57\.0）/, 'the version comes from st when the host omits current')

  // P1 closeSession failure reaches a toast instead of an unhandled rejection.
  closeFails = true
  pop = await openMenu('文件')
  await clickExact(pop, '关闭数据集')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  assert.match(uiHost.querySelector('.ap-toast')?.textContent ?? '', /关闭工作区失败/, 'a failed close is reported')
  closeFails = false

  // P1 notify is memoized so re-renders do not tear down and rebuild the poll
  // interval (the effect depends on notify).
  assert.equal(intervalSets, 1, 'the poll timer is set once')
  assert.equal(intervalClears, 0, 're-renders do not reset the poll timer')

  // Every first-page reload is a new row generation: the local selection row
  // index cannot carry across pages, so both delete and insert clear it.
  const dataViewTab = [...uiHost.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '数据视图')
  await act(async () => {
    dataViewTab.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  const selectFirstCell = async () => {
    const cell = uiHost.querySelector('.ap-grid td[data-row="0"]')
    assert.ok(cell, 'the data sheet offers a cell')
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    assert.ok(uiHost.querySelector('.ap-grid td.ap-sel'), 'clicking a cell selects it')
  }
  await selectFirstCell()
  pop = await openMenu('数据')
  await clickExact(pop, '删除个案')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  const selectionClearedOnDelete = uiHost.querySelector('.ap-grid td.ap-sel') === null
  await selectFirstCell()
  pop = await openMenu('数据')
  await clickExact(pop, '插入个案')
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)) })
  const selectionClearedOnInsert = uiHost.querySelector('.ap-grid td.ap-sel') === null

  await act(async () => { uiRoot.unmount() })
  uiHost.remove()
  window.setInterval = realSetInterval
  window.clearInterval = realClearInterval
  window.localStorage.removeItem('ap.colWidths')
  assert.equal(selectionClearedOnDelete, true, 'deleting a case reloads the first page and clears the selection')
  assert.equal(selectionClearedOnInsert, true, 'inserting a case reloads the first page and clears the selection')
  console.log('ok  UI fixes: browser props, column widths, mr panel, filter dialog, search, modal a11y, busy, update, close, notify')
}

// P1 initial loading state: before the first state arrives the panel says it is
// loading instead of claiming no dataset is open, and a failed read says so with
// a retry that recovers.
{
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  let pendingMode = true
  let failMode = false
  let pendingState = null
  const emptyState = {
    id: 'session-load',
    version: '0.57.0',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null,
    items: [], importNotes: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 },
    locale: 'zh', tableStyle: 'three-line',
    signal: { id: 'session-load', items: 0 },
  }
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/state')) {
      if (pendingMode) return new Promise((resolve) => { pendingState = (value) => resolve(answer(value)) })
      if (failMode) return answer({ ok: false, error: '读取状态失败' })
      return answer({ ok: true, state: emptyState })
    }
    if (target.includes('api/heartbeat')) return answer({ ok: true, signal: emptyState.signal })
    return answer({ ok: true, state: emptyState })
  }
  globalThis.fetch = window.fetch
  await act(async () => {
    root.render(React.createElement(registered.tabs[0].component, {
      ...props, scope: { sessionId: 'session-load', cwd: '/tmp' }, tab: null,
    }))
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.match(host.textContent, /正在加载数据…/, 'the first frame says it is loading')
  assert.equal(host.textContent.includes('尚未打开数据集'), false, 'the first frame does not claim the dataset is empty')
  pendingMode = false
  failMode = true
  await act(async () => {
    pendingState({ ok: false, error: '读取状态失败' })
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.match(host.textContent, /加载失败/, 'a failed read is called out')
  assert.match(host.textContent, /读取状态失败/, 'and names the reason')
  assert.equal(host.textContent.includes('尚未打开数据集'), false, 'a failed read is not shown as an empty dataset')
  failMode = false
  const retry = [...host.querySelectorAll('button')].find((node) => node.textContent.trim() === '重试')
  assert.ok(retry, 'the failed state offers 重试')
  await act(async () => {
    retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 80))
  })
  assert.match(host.textContent, /尚未打开数据集/, 'retrying loads the real empty state')
  await act(async () => { root.unmount() })
  host.remove()
  console.log('ok  the initial loading state is distinct from an empty dataset and from a failed read')
}

// F-01: a keepMounted panel hidden by an ancestor must not leave a live modal
// behind: no document keydown trap, no aria-modal for the host's drag guard,
// and the dialog works again once the panel is shown.
{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const modalState = {
    id: 'session-modal-hide', version: '1.2.3',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], locale: 'zh', splitBy: [], mrSets: [],
    history: { undo: 0, redo: 0 }, signal: { id: 'session-modal-hide', items: 0 },
  }
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/rows')) return answer({ ok: true, page: { rows: [], total: 0, offset: 0 } })
    if (target.includes('api/heartbeat')) return answer({ ok: true, signal: modalState.signal })
    return answer({ ok: true, state: modalState })
  }
  globalThis.fetch = window.fetch
  const outer = window.document.createElement('div')
  const modalHost = window.document.createElement('div')
  outer.appendChild(modalHost)
  window.document.body.appendChild(outer)
  const modalRoot = createRoot(modalHost)
  const modalCtx = makeContext()
  await act(async () => {
    modalRoot.render(React.createElement(registered.tabs[0].component, {
      ...props, ctx: modalCtx, scope: { sessionId: 'session-modal-hide', cwd: '/tmp' }, tab: null,
    }))
    await new Promise((resolve) => setTimeout(resolve, 80))
  })
  const clickLabel = async (root, label) => {
    const target = [...root.querySelectorAll('button')].find((node) => node.textContent.trim().includes(label))
    assert.ok(target, 'button exists: ' + label)
    await act(async () => {
      target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
  }
  const helpMenu = [...modalHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
  await act(async () => {
    helpMenu.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  await clickLabel(modalHost.querySelector('.ap-menu-pop'), '关于 PSPP 分析')
  assert.equal(modalHost.querySelectorAll('.ap-modal[aria-modal="true"]').length, 1, 'the visible dialog is modal')
  await act(async () => {
    outer.hidden = true
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(window.document.querySelectorAll('[aria-modal="true"]').length, 0, 'a hidden panel exposes no aria-modal node')
  const tabEvent = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  window.document.dispatchEvent(tabEvent)
  assert.equal(tabEvent.defaultPrevented, false, 'Tab is not trapped while the dialog is hidden')
  const hiddenEscape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  window.document.dispatchEvent(hiddenEscape)
  assert.equal(hiddenEscape.defaultPrevented, false, 'Escape is not swallowed while the dialog is hidden')
  assert.equal(modalHost.querySelectorAll('.ap-modal').length, 1, 'the hidden dialog is not closed behind the panel')
  await act(async () => {
    outer.removeAttribute('hidden')
    outer.setAttribute('inert', '')
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(window.document.querySelectorAll('[aria-modal="true"]').length, 0, 'inert ancestor hides aria-modal too')
  await act(async () => {
    outer.removeAttribute('inert')
    await new Promise((resolve) => setTimeout(resolve, 40))
  })
  assert.equal(modalHost.querySelectorAll('.ap-modal[aria-modal="true"]').length, 1, 'showing the panel restores the modal')
  assert.ok(modalHost.querySelector('.ap-modal').contains(window.document.activeElement), 'focus returns to the dialog')
  const shownEscape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => {
    window.document.dispatchEvent(shownEscape)
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
  assert.equal(shownEscape.defaultPrevented, true, 'Escape is handled again after the panel is shown')
  assert.equal(modalHost.querySelectorAll('.ap-modal').length, 0, 'the restored dialog closes normally')
  await act(async () => { modalRoot.unmount() })
  outer.remove()
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
  console.log('ok  hidden keepMounted dialogs do not trap keys or expose aria-modal, and work again when shown')
}

// #2: two panels on one page must keep writer, revision, cwd, grid commands,
// commands search and pending CSV exports per instance.
{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const panelA = 'session-iso-a'
  const panelB = 'session-iso-b'
  const panelState = (id, prefix, revision) => ({
    id, version: '1.2.3',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + id + '.sav', name: id + '.sav', caseCount: 2, dirty: false,
      variables: [
        { name: 'score', label: '得分', type: 'numeric', measure: 'scale' },
        { name: 'note', label: '', type: 'string' },
      ],
    },
    items: [{
      kind: 'table', id: 'item-' + id, runId: 1, title: '表 ' + prefix,
      table: { caption: '表 ' + prefix, matrix: [['', '值'], [prefix + '-marker', '1']] },
      notes: [],
    }],
    locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0 },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 1 }, revision, lastWriter: null,
  })
  const states = {
    [panelA]: panelState(panelA, 'A', 10),
    [panelB]: panelState(panelB, 'B', 20),
  }
  const rowsByPanel = {
    [panelA]: [[1, 'a1'], [2, 'a2']],
    [panelB]: [[10, 'b1'], [11, 'b2']],
  }
  const cellLog = []
  const pasteLog = []
  const newLog = []
  const csvLog = []
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url, options) => {
    const target = String(url)
    const body = options && options.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(target, 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = body && body.sessionId ? body.sessionId : parsed.searchParams.get('sessionId')
    const state = states[sid]
    if (action === 'rows') {
      const offset = Number(body && body.offset) || 0
      const limit = Number(body && body.limit) || 500
      const rows = rowsByPanel[sid] || []
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit), total: rows.length, offset } })
    }
    if (action === 'state') return answer({ ok: true, state })
    if (action === 'heartbeat') return answer({ ok: true, signal: state && state.signal })
    if (action === 'update') return answer({ ok: true, latest: '1.2.3', newer: false, url: '' })
    if (action === 'dir') {
      return answer({ ok: true, path: parsed.searchParams.get('path') || '/tmp', entries: [], pick: null })
    }
    if (action === 'writeText') {
      csvLog.push(body)
      return answer({ ok: true, result: { path: body.path, bytes: String(body.text).length } })
    }
    if (action === 'cell' || action === 'paste' || action === 'case' || action === 'new') {
      if (!state) return answer({ ok: false, error: 'no state for ' + sid, state: null })
      if (action !== 'new' && body && body.baseRevision !== undefined && body.baseRevision !== state.revision) {
        return answer({ ok: false, error: '版本冲突', conflict: { remoteRevision: state.revision }, state })
      }
      if (action === 'cell') {
        cellLog.push(body)
        const column = state.dataset.variables.findIndex((entry) => entry.name === body.variable)
        if (rowsByPanel[sid][body.row] && column >= 0) rowsByPanel[sid][body.row][column] = body.value
        state.revision += 1
        state.lastWriter = body.writer
        return answer({ ok: true, state, result: { value: body.value } })
      }
      if (action === 'paste') {
        pasteLog.push(body)
        state.revision += 1
        state.lastWriter = body.writer
        return answer({ ok: true, state, result: { addedCases: 0, addedVariables: 0 } })
      }
      if (action === 'new') {
        newLog.push(body)
        state.revision += 1
        state.lastWriter = body.writer
        return answer({ ok: true, state })
      }
      state.revision += 1
      return answer({ ok: true, state })
    }
    if (action === 'active') return answer({ ok: true, state })
    if (state) return answer({ ok: true, state })
    return answer({ ok: true })
  }
  globalThis.fetch = window.fetch
  const isoWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const isoClick = async (node) => {
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await isoWait(40)
    })
  }
  const openPanelMenu = async (rootHost, label) => {
    const button = [...rootHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === label)
    assert.ok(button, 'menu exists: ' + label)
    await isoClick(button)
    return rootHost.querySelector('.ap-menu-pop')
  }
  const runPanelMenu = async (rootHost, menuLabel, itemText) => {
    const pop = await openPanelMenu(rootHost, menuLabel)
    const item = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim() === itemText)
    assert.ok(item, 'menu item exists: ' + menuLabel + ' / ' + itemText)
    await isoClick(item)
  }
  const editPanelCell = async (rootHost, row, column, value) => {
    const cell = rootHost.querySelector('.ap-grid td[data-row="' + row + '"][data-column="' + column + '"]')
    assert.ok(cell, 'grid cell exists')
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await isoWait(30)
    })
    const input = rootHost.querySelector('.ap-grid .ap-cell-input')
    assert.ok(input, 'cell editor opens')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
    await act(async () => {
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await isoWait(100)
    })
  }

  const ctxIsoA = makeContext()
  ctxIsoA.sessions = { list: { getSnapshot: () => ({ byId: { [panelA]: { cwd: '/cwd-a' } } }) } }
  const ctxIsoB = makeContext()
  ctxIsoB.sessions = { list: { getSnapshot: () => ({ byId: { [panelB]: { cwd: '/cwd-b' } } }) } }
  const isoHostA = window.document.createElement('div')
  const isoHostB = window.document.createElement('div')
  window.document.body.appendChild(isoHostA)
  window.document.body.appendChild(isoHostB)
  const isoRootA = createRoot(isoHostA)
  const isoRootB = createRoot(isoHostB)
  await act(async () => {
    isoRootA.render(React.createElement(registered.tabs[0].component, {
      ...props, ctx: ctxIsoA, scope: { sessionId: panelA, cwd: '/cwd-a' }, tab: null,
    }))
    await isoWait(100)
  })
  await act(async () => {
    isoRootB.render(React.createElement(registered.tabs[0].component, {
      ...props, ctx: ctxIsoB, scope: { sessionId: panelB, cwd: '/cwd-b' }, tab: null,
    }))
    await isoWait(100)
  })

  await editPanelCell(isoHostA, 0, 0, '99')
  assert.equal(isoHostA.querySelector('.ap-modal'), null, 'A writes with its own revision instead of raising a conflict')
  const firstCellA = cellLog.find((entry) => entry.sessionId === panelA && entry.value === '99')
  assert.ok(firstCellA, 'A sent api/cell')
  assert.equal(firstCellA.baseRevision, 10, 'A carries its own revision')
  assert.equal(firstCellA.cwd, '/cwd-a', 'A carries its own session cwd')
  await editPanelCell(isoHostB, 0, 0, '88')
  assert.equal(isoHostB.querySelector('.ap-modal'), null, 'B writes with its own revision too')
  const firstCellB = cellLog.find((entry) => entry.sessionId === panelB && entry.value === '88')
  assert.ok(firstCellB, 'B sent api/cell')
  assert.equal(firstCellB.baseRevision, 20, 'B carries its own revision')
  assert.equal(firstCellB.cwd, '/cwd-b', 'B carries its own session cwd')
  assert.notEqual(firstCellA.writer, firstCellB.writer, 'each panel has its own writer name')

  const cellAForClear = isoHostA.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
  await isoClick(cellAForClear)
  await runPanelMenu(isoHostA, '编辑', '清除')
  await act(async () => { await isoWait(80) })
  const clearA = pasteLog.filter((entry) => entry.sessionId === panelA).at(-1)
  assert.ok(clearA, 'A edit menu clears A selection')
  assert.ok(Array.isArray(clearA.cells) && clearA.cells.some((cell) => cell.row === 0 && cell.variable === 'score' && cell.value === null), 'A clear targets A cell')
  assert.equal(pasteLog.some((entry) => entry.sessionId === panelB), false, 'B grid is untouched by A edit menu')
  assert.equal(isoHostB.querySelector('.ap-grid td[data-row="0"][data-column="0"]').textContent.trim(), '88', 'B grid keeps its own value')

  const helpPopA = await openPanelMenu(isoHostA, '帮助')
  const finderEntryA = [...helpPopA.querySelectorAll('button')].find((node) => node.textContent.includes('查找过程'))
  assert.ok(finderEntryA, 'A help menu opens the procedure finder')
  await isoClick(finderEntryA)
  const finderInputA = isoHostA.querySelector('.ap-finder-input')
  assert.ok(finderInputA, 'A finder opens')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(finderInputA, '新建数据')
  await act(async () => {
    finderInputA.dispatchEvent(new window.Event('input', { bubbles: true }))
    await isoWait(40)
  })
  const finderRowA = isoHostA.querySelector('.ap-finder-row')
  assert.ok(finderRowA, 'A finder has a matching command')
  await isoClick(finderRowA)
  await act(async () => { await isoWait(80) })
  assert.ok(newLog.some((entry) => entry.sessionId === panelA), 'A command finder runs A action')
  assert.equal(newLog.some((entry) => entry.sessionId === panelB), false, 'A command finder never runs B action')

  const outputTabA = [...isoHostA.querySelectorAll('.ap-view-tab')].find((node) => node.textContent.trim() === '输出')
  const outputTabB = [...isoHostB.querySelectorAll('.ap-view-tab')].find((node) => node.textContent.trim() === '输出')
  await isoClick(outputTabA)
  await isoClick(outputTabB)
  const exportCsvA = [...isoHostA.querySelectorAll('.ap-item button')].find((node) => node.textContent.trim() === '导出 CSV…')
  const exportCsvB = [...isoHostB.querySelectorAll('.ap-item button')].find((node) => node.textContent.trim() === '导出 CSV…')
  assert.ok(exportCsvA && exportCsvB, 'both panels show the table CSV export')
  await isoClick(exportCsvA)
  await isoClick(exportCsvB)
  const modalA = isoHostA.querySelector('.ap-modal')
  assert.ok(modalA, 'A CSV export dialog opens')
  const pathInputA = modalA.querySelector('input[type="text"]')
  assert.ok(pathInputA, 'A CSV export dialog has a path field')
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(pathInputA, '/tmp/a-out.csv')
  await act(async () => {
    pathInputA.dispatchEvent(new window.Event('input', { bubbles: true }))
    await isoWait(20)
  })
  const pickA = [...modalA.querySelectorAll('button')].find((node) => node.textContent.trim() === '选择路径')
  await isoClick(pickA)
  await act(async () => { await isoWait(100) })
  const writtenA = csvLog.find((entry) => entry.path === '/tmp/a-out.csv')
  assert.ok(writtenA, 'A exports its pending CSV')
  assert.equal(writtenA.sessionId, panelA, 'A CSV export stays on A')
  assert.match(writtenA.text, /A-marker/, 'A writes A table')
  assert.doesNotMatch(writtenA.text, /B-marker/, 'A never writes B pending table')

  await act(async () => { isoRootA.unmount() })
  await act(async () => { isoRootB.unmount() })
  isoHostA.remove()
  isoHostB.remove()
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
  console.log('ok  two panels keep distinct revision, cwd, grid commands, command finder and CSV pending state')
}

// #1: after jumping past case 500, the virtual window, selection and page
// resets all keep the global case in sync; jump/find directly reveal the target.
{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const savedClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
  const panelId = 'session-offset'
  const tab = String.fromCharCode(9)
  const newline = String.fromCharCode(10)
  const allRows = Array.from({ length: 2000 }, (unused, index) => [index + 1, 'n' + (index + 1)])
  const offsetState = {
    id: panelId, version: '1.2.3',
    engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/offset.sav', name: 'offset.sav', caseCount: 2000, dirty: false,
      variables: [
        { name: 'score', label: '得分', type: 'numeric', measure: 'scale' },
        { name: 'note', label: '', type: 'string' },
      ],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0 },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: panelId, items: 0 }, revision: 1, lastWriter: null,
  }
  const stateSnap = () => ({ ...offsetState, dataset: { ...offsetState.dataset, variables: [...offsetState.dataset.variables] } })
  const rowsLog = []
  const cellLog = []
  const pasteLog = []
  const caseLog = []
  const variableLog = []
  const findLog = []
  const copyLog = []
  let findMatch = { row: 1800, column: 1, variable: 'note' }
  let clipboardRead = '11' + tab + '22'
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url, options) => {
    const target = String(url)
    const body = options && options.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(target, 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'rows') {
      rowsLog.push(body)
      const offset = Number(body.offset) || 0
      const limit = Number(body.limit) || 500
      return answer({ ok: true, page: { rows: allRows.slice(offset, offset + limit).map((row) => [...row]), total: allRows.length, offset } })
    }
    if (action === 'state') return answer({ ok: true, state: stateSnap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: offsetState.signal })
    if (action === 'active') return answer({ ok: true, state: stateSnap() })
    if (action === 'cell') {
      cellLog.push(body)
      const column = offsetState.dataset.variables.findIndex((entry) => entry.name === body.variable)
      if (allRows[body.row] && column >= 0) allRows[body.row][column] = body.value
      offsetState.revision += 1
      offsetState.lastWriter = body.writer
      return answer({ ok: true, state: stateSnap(), result: { value: body.value } })
    }
    if (action === 'paste') {
      pasteLog.push(body)
      const oldLength = allRows.length
      let maxRow = -1
      for (const cell of body.cells || []) if (Number.isInteger(cell.row) && cell.row > maxRow) maxRow = cell.row
      if (body.extend === true && maxRow >= allRows.length) {
        while (allRows.length <= maxRow) allRows.push([0, ''])
      }
      for (const cell of body.cells || []) {
        const column = offsetState.dataset.variables.findIndex((entry) => entry.name === cell.variable)
        if (allRows[cell.row] && column >= 0) allRows[cell.row][column] = cell.value
      }
      const addedCases = body.extend === true ? allRows.length - oldLength : 0
      if (addedCases > 0) offsetState.dataset.caseCount = allRows.length
      offsetState.revision += 1
      offsetState.lastWriter = body.writer
      return answer({ ok: true, state: stateSnap(), result: { addedCases, addedVariables: 0 } })
    }
    if (action === 'case') {
      caseLog.push(body)
      if (body.action === 'delete') {
        if (body.row >= 0 && body.row < allRows.length) allRows.splice(body.row, 1)
      } else if (body.action === 'insert') {
        const at = Math.max(0, Math.min(allRows.length, Number(body.row) || 0))
        allRows.splice(at, 0, [0, ''])
      } else if (body.action === 'append') {
        allRows.push([0, ''])
      }
      offsetState.dataset.caseCount = allRows.length
      offsetState.revision += 1
      offsetState.lastWriter = body.writer
      return answer({ ok: true, state: stateSnap() })
    }
    if (action === 'variable') {
      variableLog.push(body)
      if (body.action === 'add') {
        offsetState.dataset.variables = [...offsetState.dataset.variables, {
          name: body.spec.name, label: '', type: body.spec.type, width: body.spec.width, decimals: body.spec.decimals,
        }]
      }
      offsetState.revision += 1
      offsetState.lastWriter = body.writer
      return answer({ ok: true, state: stateSnap() })
    }
    if (action === 'find') {
      findLog.push(body)
      return answer({ ok: true, result: { matches: [{ ...findMatch }], total: 1, truncated: false } })
    }
    return answer({ ok: true, state: stateSnap() })
  }
  globalThis.fetch = window.fetch
  const clipboard = {
    readText: async () => clipboardRead,
    read: null,
    writeText: async (text) => { copyLog.push(String(text)) },
  }
  Object.defineProperty(window.navigator, 'clipboard', { value: clipboard, configurable: true })

  const offWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const setInputValue = (input, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
  }
  const offHost = window.document.createElement('div')
  window.document.body.appendChild(offHost)
  const offRoot = createRoot(offHost)
  const offCtx = makeContext()
  await act(async () => {
    offRoot.render(React.createElement(registered.tabs[0].component, {
      ...props, ctx: offCtx, scope: { sessionId: panelId, cwd: '/tmp' }, tab: null,
    }))
    await offWait(120)
  })
  const offClick = async (node, wait = 60) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await offWait(wait)
    })
  }
  const openEditMenu = async () => {
    const button = [...offHost.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
    await offClick(button, 30)
    return offHost.querySelector('.ap-menu-pop')
  }
  const runEditItem = async (text) => {
    const pop = await openEditMenu()
    const item = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim() === text)
    assert.ok(item, 'edit menu item exists: ' + text)
    await offClick(item)
  }
  const gotoCase = async (number) => {
    await runEditItem('转到个案…')
    const modal = offHost.querySelector('.ap-modal')
    assert.ok(modal, 'goto dialog opens')
    const input = modal.querySelector('input')
    setInputValue(input, String(number))
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await offWait(20)
    })
    const go = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '跳转')
    await offClick(go, 140)
  }
  const gotoPrefill = async () => {
    await runEditItem('转到个案…')
    const modal = offHost.querySelector('.ap-modal')
    assert.ok(modal, 'goto dialog opens for prefill check')
    const value = modal.querySelector('input').value
    const cancel = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '取消')
    await offClick(cancel, 30)
    return value
  }
  const cellAt = (localRow, column) => offHost.querySelector('.ap-grid td[data-row="' + localRow + '"][data-column="' + column + '"]')
  const clickCell = async (localRow, column) => {
    const cell = cellAt(localRow, column)
    assert.ok(cell, 'clickable cell exists')
    await offClick(cell, 30)
    return cell
  }
  const editCellAt = async (localRow, column, value) => {
    const cell = cellAt(localRow, column)
    assert.ok(cell, 'editable cell is rendered')
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await offWait(30)
    })
    const input = offHost.querySelector('.ap-grid .ap-cell-input')
    assert.ok(input, 'cell editor opens')
    setInputValue(input, value)
    await act(async () => {
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await offWait(120)
    })
  }
  const findFor = async (query) => {
    await runEditItem('查找…（Ctrl+F）')
    const modal = offHost.querySelector('.ap-modal')
    assert.ok(modal, 'find dialog opens')
    const input = modal.querySelector('input')
    setInputValue(input, query)
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await offWait(20)
    })
    const button = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '查找下一个')
    await offClick(button, 160)
  }
  const pressGridKey = async (key) => {
    const wrap = offHost.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.dispatchEvent(new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }))
      await offWait(140)
    })
  }
  const rowNumberAt = (localRow, column) => {
    const cell = cellAt(localRow, column)
    return cell ? cell.closest('tr').querySelector('.ap-rownum').textContent.trim() : null
  }
  const selectedCount = () => offHost.querySelectorAll('.ap-grid td.ap-sel').length

  assert.equal(rowNumberAt(0, 0), '1', 'first page starts at case 1')
  assert.equal(cellAt(0, 0).textContent.trim(), '1', 'first row keeps its value')
  assert.equal(rowsLog[0].offset, 0, 'the first page loads from offset 0')
  assert.equal(selectedCount(), 0, 'nothing is selected before a jump')

  // HC-02: an old local selection must not leak into the page a jump loads.
  await clickCell(0, 0)
  assert.equal(selectedCount(), 1, 'clicking the first cell selects it')
  await gotoCase(1000)
  assert.equal(rowsLog.at(-1).offset, 799, 'goto loads the page around case 1000')
  assert.equal(rowsLog.at(-1).limit, 500, 'goto asks for one page')
  const gotoCell = cellAt(200, 0)
  assert.ok(gotoCell, 'HC-01: goto reveals the target row in the virtual window without manual scrolling')
  assert.equal(rowNumberAt(200, 0), '1000', 'the revealed row is numbered 1000')
  assert.ok(gotoCell.classList.contains('ap-sel'), 'HC-01: the revealed target cell is the selected cell')
  assert.equal(selectedCount(), 1, 'HC-01: exactly the target cell is selected')
  assert.ok(offHost.querySelector('.ap-grid-wrap').scrollTop > 799 * 22, 'HC-01: goto scrolls the sheet to the target row')
  assert.equal(offHost.querySelector('.ap-grid-wrap').scrollTop, (799 + 200) * 22 - Math.floor((480 - 22) / 2), 'HC-01: scrollTop centers the target row')

  // HC-02: edit-menu commands act on the target without clicking the grid.
  await runEditItem('复制（Ctrl+C）')
  await act(async () => { await offWait(80) })
  assert.equal(copyLog.at(-1), '1000', 'edit-menu copy copies the jumped-to cell')
  await runEditItem('剪切（Ctrl+X）')
  await act(async () => { await offWait(140) })
  assert.equal(copyLog.at(-1), '1000', 'edit-menu cut copies the jumped-to cell first')
  let editPaste = pasteLog.at(-1)
  assert.ok(editPaste && editPaste.cells.length === 1 && editPaste.cells[0].row === 999 && editPaste.cells[0].variable === 'score' && editPaste.cells[0].value === null, 'edit-menu cut clears global row 1000')
  await runEditItem('粘贴（Ctrl+V）')
  await act(async () => { await offWait(140) })
  editPaste = pasteLog.at(-1)
  assert.ok(editPaste && editPaste.cells.length === 2, 'edit-menu paste sends the clipboard block')
  assert.equal(editPaste.cells[0].row, 999, 'edit-menu paste starts at global row 1000')
  assert.equal(editPaste.cells[0].variable, 'score', 'edit-menu paste starts at the target variable')
  assert.equal(editPaste.cells[0].value, '11', 'edit-menu paste keeps the first value')
  assert.equal(editPaste.cells[1].row, 999, 'edit-menu paste second cell stays on global row 1000')
  assert.equal(editPaste.cells[1].variable, 'note', 'edit-menu paste moves right')
  assert.equal(editPaste.cells[1].value, '22', 'edit-menu paste keeps the second value')
  await runEditItem('清除')
  await act(async () => { await offWait(100) })
  editPaste = pasteLog.at(-1)
  assert.ok(editPaste && editPaste.cells.length === 1 && editPaste.cells[0].row === 999 && editPaste.cells[0].variable === 'score' && editPaste.cells[0].value === null, 'edit-menu clear clears the jumped-to global row')
  assert.equal(selectedCount(), 1, 'edit-menu commands keep the target selection')

  // HC-01: the revealed target row is directly editable.
  await gotoCase(1000)
  await editCellAt(200, 0, '777')
  const editWrite = cellLog.find((entry) => entry.value === '777')
  assert.ok(editWrite, 'HC-01: editing the jumped-to row sent the new value')
  assert.equal(editWrite.row, 999, 'HC-01: edit targets global row 1000')
  assert.equal(editWrite.variable, 'score', 'HC-01: edit keeps the target variable')
  assert.equal(cellAt(200, 0).textContent.trim(), '777', 'HC-01: edited cell is patched in place')

  // New variable filled on the jumped-to row.
  const targetRow = cellAt(200, 0).closest('tr')
  const spareCell = targetRow.querySelector('td.ap-spare')
  assert.ok(spareCell, 'the target row has a spare cell')
  await act(async () => {
    spareCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
    await offWait(30)
  })
  const spareInput = cellAt(200, 0).closest('tr').querySelector('td.ap-spare input') || offHost.querySelector('.ap-grid .ap-cell-input')
  assert.ok(spareInput, 'new-variable editor opens on the target row')
  setInputValue(spareInput, '5')
  await act(async () => {
    spareInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await offWait(200)
  })
  const added = variableLog.find((entry) => entry.action === 'add')
  assert.ok(added, 'new variable was added')
  assert.equal(added.spec.name, 'V3', 'new variable gets the next name')
  const fillWrite = cellLog.find((entry) => entry.value === '5' && entry.variable === 'V3')
  assert.ok(fillWrite, 'new variable value was sent')
  assert.equal(fillWrite.row, 999, 'new variable fill targets global row 1000')
  assert.equal(cellAt(200, 2).textContent.trim(), '5', 'new column value lands on the target row')

  // Scroll-triggered loadMore continues after the page currently loaded.
  const wrapForMore = offHost.querySelector('.ap-grid-wrap')
  wrapForMore.scrollTop = (799 + 500 - 8) * 22
  await act(async () => {
    wrapForMore.dispatchEvent(new window.Event('scroll', { bubbles: true }))
    await offWait(160)
  })
  assert.equal(rowsLog.at(-1).offset, 1299, 'loadMore continues after the page currently shown')
  assert.equal(rowsLog.at(-1).limit, 500, 'loadMore still asks for a page')

  // HC-01/HC-02: find reveals the match and keyboard commands act on it.
  await findFor('needle')
  assert.equal(findLog.at(-1).query, 'needle', 'find reached the host')
  assert.equal(rowsLog.at(-1).offset, 1600, 'find loads the page around global match row 1800')
  const findCell = cellAt(200, 1)
  assert.ok(findCell, 'HC-01: find reveals the matched row without manual scrolling')
  assert.equal(rowNumberAt(200, 1), '1801', 'HC-01: the found row is numbered 1801')
  assert.ok(findCell.classList.contains('ap-sel'), 'HC-01/HC-02: the found cell is the selected cell')
  assert.equal(selectedCount(), 1, 'find selects exactly one cell')
  assert.ok(offHost.querySelector('.ap-grid-wrap').scrollTop > 1600 * 22, 'HC-01: find scrolls the sheet to the match')
  await pressGridKey('c')
  assert.equal(copyLog.at(-1), 'n1801', 'Ctrl+C copies the found cell without clicking the grid')
  clipboardRead = '11'
  await pressGridKey('v')
  let findPaste = pasteLog.at(-1)
  assert.ok(findPaste && findPaste.cells.length === 1 && findPaste.cells[0].row === 1800 && findPaste.cells[0].variable === 'note' && findPaste.cells[0].value === '11', 'Ctrl+V pastes into the found global row')
  await pressGridKey('x')
  assert.equal(copyLog.at(-1), '11', 'Ctrl+X copies the found cell value')
  findPaste = pasteLog.at(-1)
  assert.ok(findPaste && findPaste.cells.length === 1 && findPaste.cells[0].row === 1800 && findPaste.cells[0].variable === 'note' && findPaste.cells[0].value === null, 'Ctrl+X clears the found global row')
  await runEditItem('清除')
  await act(async () => { await offWait(100) })
  findPaste = pasteLog.at(-1)
  assert.ok(findPaste && findPaste.cells.every((cell) => cell.row === 1800), 'edit-menu clear after find targets the found global row')

  // Find within the loaded window keeps the page and still reveals the row.
  const rowsBeforeFind = rowsLog.length
  findMatch = { row: 1810, column: 0, variable: 'score' }
  await findFor('needle')
  assert.equal(rowsLog.length, rowsBeforeFind, 'find inside the current window does not reload rows')
  const inlineFind = cellAt(210, 0)
  assert.ok(inlineFind, 'HC-01: find inside the current window reveals the local row')
  assert.equal(rowNumberAt(210, 0), '1811', 'the in-window found row is numbered 1811')
  assert.ok(inlineFind.classList.contains('ap-sel'), 'the in-window found cell is selected')

  // HC-03: deleting at a non-zero offset clears selection and resets the page.
  findMatch = { row: 1800, column: 1, variable: 'note' }
  await gotoCase(1000)
  const deleteCell = cellAt(200, 0)
  assert.ok(deleteCell && deleteCell.classList.contains('ap-sel'), 'goto selects the delete target')
  await act(async () => {
    deleteCell.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 120 }))
    await offWait(40)
  })
  let menu = offHost.querySelector('.ap-var-menu')
  assert.ok(menu, 'cell menu opens')
  assert.match(menu.querySelector('.ap-menu-label').textContent, /第 1000 行/, 'cell menu names the global row')
  const deleteItem = [...menu.querySelectorAll('button')].find((node) => node.textContent.trim() === '删除第 1000 个个案')
  await offClick(deleteItem, 160)
  assert.equal(caseLog.at(-1).action, 'delete', 'delete reached the host')
  assert.equal(caseLog.at(-1).row, 999, 'delete targets global row 1000')
  assert.equal(rowsLog.at(-1).offset, 0, 'reload after delete returns to offset 0')
  assert.equal(selectedCount(), 0, 'HC-03: delete clears the selection')
  assert.equal(offHost.querySelector('.ap-grid tbody td.ap-rownum').textContent.trim(), '1', 'HC-03: delete resets the virtual window to the first page')
  assert.ok(Math.abs(offHost.querySelector('.ap-grid-wrap').scrollTop) < 1, 'HC-03: delete resets scrollTop')
  assert.equal(await gotoPrefill(), '1', 'HC-03: goto prefill is 1 after delete instead of a stale local row')
  await editCellAt(0, 0, '42')
  const afterDeleteEdit = cellLog.find((entry) => entry.value === '42')
  assert.ok(afterDeleteEdit && afterDeleteEdit.row === 0, 'HC-03: after delete the next edit targets global row 1')

  // HC-03: inserting at a non-zero offset also clears selection and resets.
  await gotoCase(1000)
  const insertCell = cellAt(200, 0)
  await act(async () => {
    insertCell.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 120 }))
    await offWait(40)
  })
  menu = offHost.querySelector('.ap-var-menu')
  const insertItem = [...menu.querySelectorAll('button')].find((node) => node.textContent.trim() === '在第 1000 行前插入个案')
  await offClick(insertItem, 160)
  assert.equal(caseLog.at(-1).action, 'insert', 'insert reached the host')
  assert.equal(caseLog.at(-1).row, 999, 'insert targets global row 1000')
  assert.equal(rowsLog.at(-1).offset, 0, 'reload after insert returns to offset 0')
  assert.equal(selectedCount(), 0, 'HC-03: insert clears the selection')
  assert.equal(offHost.querySelector('.ap-grid tbody td.ap-rownum').textContent.trim(), '1', 'HC-03: insert resets the virtual window to the first page')
  assert.ok(Math.abs(offHost.querySelector('.ap-grid-wrap').scrollTop) < 1, 'HC-03: insert resets scrollTop')
  assert.equal(await gotoPrefill(), '1', 'HC-03: goto prefill is 1 after insert')

  // HC-03: clearing a cell from the context menu resets the page and selection.
  await gotoCase(1000)
  const clearCell = cellAt(200, 0)
  await act(async () => {
    clearCell.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 120 }))
    await offWait(40)
  })
  menu = offHost.querySelector('.ap-var-menu')
  const clearItem = [...menu.querySelectorAll('button')].find((node) => node.textContent.trim() === '清空这个格子')
  await offClick(clearItem, 160)
  const clearWrite = cellLog.at(-1)
  assert.equal(clearWrite.row, 999, 'context clear targets global row 1000')
  assert.equal(clearWrite.variable, 'score', 'context clear targets the cell variable')
  assert.equal(clearWrite.value, '', 'context clear sends an empty value')
  assert.equal(rowsLog.at(-1).offset, 0, 'context clear reloads from offset 0')
  assert.equal(selectedCount(), 0, 'HC-03: context clear clears the selection')
  assert.equal(offHost.querySelector('.ap-grid tbody td.ap-rownum').textContent.trim(), '1', 'HC-03: context clear resets the virtual window')
  assert.ok(Math.abs(offHost.querySelector('.ap-grid-wrap').scrollTop) < 1, 'HC-03: context clear resets scrollTop')
  assert.equal(await gotoPrefill(), '1', 'HC-03: goto prefill is 1 after context clear')

  // HC-03: the heartbeat's dataMoved refresh also resets page and selection.
  await gotoCase(1000)
  assert.ok(cellAt(200, 0) && cellAt(200, 0).classList.contains('ap-sel'), 'goto selects the row before the heartbeat refresh')
  offsetState.signal = { id: panelId, items: 5 }
  offsetState.dataset.sourcePath = '/tmp/offset-refreshed.sav'
  await act(async () => { await offWait(3200) })
  assert.equal(rowsLog.at(-1).offset, 0, 'heartbeat dataMoved reloads from offset 0')
  assert.equal(selectedCount(), 0, 'HC-03: heartbeat refresh clears the selection')
  assert.equal(offHost.querySelector('.ap-grid tbody td.ap-rownum').textContent.trim(), '1', 'HC-03: heartbeat refresh resets the virtual window')
  assert.ok(Math.abs(offHost.querySelector('.ap-grid-wrap').scrollTop) < 1, 'HC-03: heartbeat refresh resets scrollTop')
  assert.equal(await gotoPrefill(), '1', 'HC-03: goto prefill is 1 after heartbeat refresh')

  // HC-03: extending paste (past the last case) resets page and selection.
  await gotoCase(2000)
  assert.ok(cellAt(200, 0) && cellAt(200, 0).classList.contains('ap-sel'), 'goto selects the last global case')
  clipboardRead = '7' + newline + '8'
  await pressGridKey('v')
  await act(async () => { await offWait(160) })
  const extendPaste = pasteLog.at(-1)
  assert.equal(extendPaste.extend, true, 'paste past the last case asks to extend')
  assert.equal(extendPaste.cells[0].row, 1999, 'extending paste starts at global row 2000')
  assert.equal(rowsLog.at(-1).offset, 0, 'extending paste reloads from offset 0')
  assert.equal(selectedCount(), 0, 'HC-03: extending paste clears the selection')
  assert.equal(offHost.querySelector('.ap-grid tbody td.ap-rownum').textContent.trim(), '1', 'HC-03: extending paste resets the virtual window')
  assert.ok(Math.abs(offHost.querySelector('.ap-grid-wrap').scrollTop) < 1, 'HC-03: extending paste resets scrollTop')

  // HC2-01: an open cell editor on a non-zero offset page must not survive a
  // heartbeat dataMoved refresh that resets the page to offset 0.
  const scrollLocalRowIntoView = async (offset, localRow) => {
    const wrap = offHost.querySelector('.ap-grid-wrap')
    wrap.scrollTop = (offset + localRow) * 22
    await act(async () => {
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await offWait(60)
    })
  }
  await gotoCase(1000)
  await scrollLocalRowIntoView(799, 10)
  assert.equal(rowNumberAt(10, 0), '810', 'the scrolled local row is global case 810')
  const staleEditCell = cellAt(10, 0)
  assert.ok(staleEditCell, 'the scrolled cell is rendered')
  await act(async () => {
    staleEditCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
    await offWait(40)
  })
  const staleEditor = offHost.querySelector('.ap-grid .ap-cell-input')
  assert.ok(staleEditor, 'cell editor opens on the offset page')
  setInputValue(staleEditor, '9999')
  const cellCountBeforeStale = cellLog.length
  offsetState.signal = { id: panelId, items: 6 }
  offsetState.dataset.sourcePath = '/tmp/offset-edit-refreshed.sav'
  await act(async () => { await offWait(3200) })
  assert.equal(rowsLog.at(-1).offset, 0, 'heartbeat dataMoved resets the page while a cell editor is open')
  assert.equal(offHost.querySelector('.ap-grid .ap-cell-input'), null, 'HC2-01: the stale cell editor closes on page reset')
  assert.equal(selectedCount(), 0, 'HC2-01: page reset leaves no selected cell behind')
  assert.equal(allRows[10][0], 11, 'HC2-01: first-page row 11 keeps its value')
  assert.equal(allRows[809][0], 810, 'HC2-01: original case 810 keeps its value')
  await act(async () => {
    staleEditor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    staleEditor.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
    await offWait(120)
  })
  assert.equal(cellLog.length, cellCountBeforeStale, 'HC2-01: a stale editor commit sends no /api/cell write')
  assert.ok(cellLog.every((entry) => entry.value !== '9999'), 'HC2-01: the stale value never reaches the host')

  // HC2-01: a spare-cell new-variable fill is likewise discarded when an
  // external write refresh resets the page from offset 799 to offset 0.
  await gotoCase(1000)
  await scrollLocalRowIntoView(799, 10)
  const staleSpareRow = cellAt(10, 0)?.closest('tr')
  const staleSpareCell = staleSpareRow?.querySelector('td.ap-spare')
  assert.ok(staleSpareCell, 'the spare cell on local row 10 is rendered')
  await act(async () => {
    staleSpareCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
    await offWait(40)
  })
  const staleSpareInput = offHost.querySelector('.ap-grid .ap-cell-input')
  assert.ok(staleSpareInput, 'the spare-cell editor opens on the offset page')
  setInputValue(staleSpareInput, '555')
  const variableCountBeforeStale = variableLog.length
  const cellCountBeforeSpare = cellLog.length
  offsetState.signal = { id: panelId, items: 7 }
  offsetState.revision += 1
  offsetState.lastWriter = 'other-window'
  await act(async () => { await offWait(3200) })
  assert.equal(rowsLog.at(-1).offset, 0, 'foreign write refresh resets the page while a spare-cell editor is open')
  assert.equal(offHost.querySelector('.ap-grid .ap-cell-input'), null, 'HC2-01: the stale spare editor closes on page reset')
  assert.equal(rowsLog.at(-1).limit >= 500, true, 'the foreign write refresh reloads the grid')
  assert.equal(allRows[10][0], 11, 'HC2-01: spare editor does not overwrite first-page row 11')
  assert.equal(allRows[809][0], 810, 'HC2-01: spare editor does not overwrite original case 810')
  await act(async () => {
    staleSpareInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    staleSpareInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
    await offWait(120)
  })
  assert.equal(variableLog.length, variableCountBeforeStale, 'HC2-01: a stale spare fill does not add a variable')
  assert.equal(cellLog.length, cellCountBeforeSpare, 'HC2-01: a stale spare fill sends no /api/cell write')
  assert.ok(cellLog.every((entry) => entry.value !== '555'), 'HC2-01: the stale spare value never reaches the host')

  // Normal first-page flow still edits the row as case 1.
  assert.equal(rowNumberAt(0, 0), '1', 'the first page still starts at case 1')
  await editCellAt(0, 0, '99')
  const finalEdit = cellLog.find((entry) => entry.value === '99')
  assert.ok(finalEdit && finalEdit.row === 0, 'first-page edit still targets global row 1')

  await act(async () => { offRoot.unmount() })
  offHost.remove()
  if (savedClipboard) Object.defineProperty(window.navigator, 'clipboard', savedClipboard)
  else delete window.navigator.clipboard
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
  console.log('ok  row operations, jumps and page resets keep the global case, selection and virtual window in sync')
}

// HC2-01: switching documents while a cell editor or spare-cell editor is open
// must discard that local-row edit state instead of carrying it into the next
// dataset.
{
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const docA = 'session-doc-a'
  const docB = 'session-doc-b'
  const rowsByDoc = {
    [docA]: Array.from({ length: 2000 }, (unused, index) => [index + 1, 'a' + (index + 1)]),
    [docB]: [[7, 'b7'], [8, 'b8']],
  }
  const stateByDoc = {
    [docA]: {
      id: docA, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: {
        sourcePath: '/tmp/doc-a.sav', name: 'a.sav', caseCount: 2000, dirty: false,
        variables: [
          { name: 'score', label: '得分', type: 'numeric', measure: 'scale' },
          { name: 'note', label: '', type: 'string' },
        ],
      },
      items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
      mrSets: [], importNotes: [], history: { undo: 0, redo: 0 },
      settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
      signal: { id: docA, items: 0 }, revision: 1, lastWriter: null,
    },
    [docB]: {
      id: docB, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
      dataset: {
        sourcePath: '/tmp/doc-b.sav', name: 'b.sav', caseCount: 2, dirty: false,
        variables: [
          { name: 'score', label: '得分', type: 'numeric', measure: 'scale' },
          { name: 'note', label: '', type: 'string' },
        ],
      },
      items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
      mrSets: [], importNotes: [], history: { undo: 0, redo: 0 },
      settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
      signal: { id: docB, items: 0 }, revision: 1, lastWriter: null,
    },
  }
  const stateSnap = (id) => {
    const current = stateByDoc[id]
    return { ...current, dataset: { ...current.dataset, variables: [...current.dataset.variables] } }
  }
  const cellLog = []
  const variableLog = []
  const rowsLog = []
  const switchAnswer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  window.fetch = async (url, options) => {
    const target = String(url)
    const body = options && options.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(target, 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || (body && body.sessionId) || ''
    if (action === 'workspaces') {
      return switchAnswer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 2000, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 2, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return switchAnswer({ ok: true, signal: stateByDoc[sid]?.signal })
    if (action === 'rows') {
      const offset = Number(body.offset) || 0
      const limit = Number(body.limit) || 500
      rowsLog.push({ ...body, sessionId: sid })
      const rows = rowsByDoc[sid] || []
      return switchAnswer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    if (action === 'cell') {
      cellLog.push({ ...body, sessionId: sid })
      const current = stateByDoc[sid]
      const rows = rowsByDoc[sid] || []
      const column = current ? current.dataset.variables.findIndex((entry) => entry.name === body.variable) : -1
      if (rows[body.row] && column >= 0) rows[body.row][column] = body.value
      if (current) { current.revision += 1; current.lastWriter = body.writer }
      return switchAnswer({ ok: true, state: sid ? stateSnap(sid) : {}, result: { value: body.value } })
    }
    if (action === 'variable') {
      variableLog.push({ ...body, sessionId: sid })
      const current = stateByDoc[sid]
      if (current && body.action === 'add') {
        current.dataset.variables = [...current.dataset.variables, {
          name: body.spec.name, label: '', type: body.spec.type, width: body.spec.width, decimals: body.spec.decimals,
        }]
      }
      if (current) { current.revision += 1; current.lastWriter = body.writer }
      return switchAnswer({ ok: true, state: sid ? stateSnap(sid) : {} })
    }
    if (action === 'state' || action === 'active') return switchAnswer({ ok: true, state: sid ? stateSnap(sid) : {} })
    return switchAnswer({ ok: true, state: sid ? stateSnap(sid) : {} })
  }
  globalThis.fetch = window.fetch
  const switchWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const setSwitchInput = (input, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
  }
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(React.createElement(registered.main[0].component))
    await switchWait(300)
  })
  const switchClick = async (node, wait = 80) => {
    assert.ok(node, 'switch click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await switchWait(wait)
    })
  }
  const switchCellAt = (localRow, column) => host.querySelector('.ap-grid td[data-row="' + localRow + '"][data-column="' + column + '"]')
  const switchRowNumberAt = (localRow, column) => {
    const cell = switchCellAt(localRow, column)
    return cell ? cell.closest('tr').querySelector('.ap-rownum').textContent.trim() : null
  }
  const switchGotoCase = async (number) => {
    const editButton = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
    await switchClick(editButton, 30)
    const pop = host.querySelector('.ap-menu-pop')
    const gotoItem = [...pop.querySelectorAll('button')].find((node) => node.textContent.trim() === '转到个案…')
    await switchClick(gotoItem, 30)
    const modal = host.querySelector('.ap-modal')
    assert.ok(modal, 'goto dialog opens in the switched document')
    const input = modal.querySelector('input')
    setSwitchInput(input, String(number))
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await switchWait(20)
    })
    const go = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '跳转')
    await switchClick(go, 160)
  }
  const switchScrollLocalRow = async (offset, localRow) => {
    const wrap = host.querySelector('.ap-grid-wrap')
    wrap.scrollTop = (offset + localRow) * 22
    await act(async () => {
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await switchWait(60)
    })
  }
  const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
  assert.deepEqual([...host.querySelectorAll('.ap-doctab-title')].map((node) => node.textContent.trim()), ['a.sav', 'b.sav'], 'both documents are listed')
  for (let tries = 0; tries < 20 && switchRowNumberAt(0, 0) === null; tries += 1) {
    await act(async () => { await switchWait(100) })
  }
  assert.equal(switchRowNumberAt(0, 0), '1', 'the first document starts at case 1; rows=' + rowsLog.length + ' cells=' + cellLog.length + ' text=' + host.textContent.replace(/\s+/g, ' ').slice(0, 300))
  await switchGotoCase(1000)
  await switchScrollLocalRow(799, 10)
  assert.equal(switchRowNumberAt(10, 0), '810', 'local row 10 on the offset page is case 810')
  const staleCell = switchCellAt(10, 0)
  await act(async () => {
    staleCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
    await switchWait(40)
  })
  const staleEditor = host.querySelector('.ap-grid .ap-cell-input')
  assert.ok(staleEditor, 'a cell editor opens in document A before switching')
  setSwitchInput(staleEditor, '7777')
  const cellCountBeforeSwitch = cellLog.length
  await switchClick(docTitle('b.sav'), 250)
  assert.equal(host.querySelector('.ap-active .ap-doctab-title')?.textContent.includes('b.sav'), true, 'document B becomes active')
  assert.equal(host.querySelector('.ap-grid .ap-cell-input'), null, 'HC2-01: switching documents closes the cell editor')
  assert.equal(switchCellAt(0, 0)?.textContent.trim(), '7', 'document B rows are shown')
  assert.equal(rowsLog.at(-1).sessionId, docB, 'switching documents reloads document B rows')
  await act(async () => {
    staleEditor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    staleEditor.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
    await switchWait(120)
  })
  assert.equal(cellLog.length, cellCountBeforeSwitch, 'HC2-01: switching documents sends no stale /api/cell write')
  assert.ok(cellLog.every((entry) => entry.value !== '7777'), 'HC2-01: stale edit value never reaches document A')

  // The same cleanup covers an open spare-cell new-variable fill.
  await switchClick(docTitle('a.sav'), 250)
  await switchGotoCase(1000)
  await switchScrollLocalRow(799, 10)
  const staleSpareRow = switchCellAt(10, 0)?.closest('tr')
  const staleSpareCell = staleSpareRow?.querySelector('td.ap-spare')
  await act(async () => {
    staleSpareCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
    await switchWait(40)
  })
  const staleSpareInput = host.querySelector('.ap-grid .ap-cell-input')
  assert.ok(staleSpareInput, 'a spare-cell editor opens in document A before switching')
  setSwitchInput(staleSpareInput, '888')
  const variableCountBeforeSwitch = variableLog.length
  const cellCountBeforeSpareSwitch = cellLog.length
  await switchClick(docTitle('b.sav'), 250)
  assert.equal(host.querySelector('.ap-grid .ap-cell-input'), null, 'HC2-01: switching documents closes the spare-cell editor')
  await act(async () => {
    staleSpareInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    staleSpareInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
    await switchWait(120)
  })
  assert.equal(variableLog.length, variableCountBeforeSwitch, 'HC2-01: switching documents sends no stale variable add')
  assert.equal(cellLog.length, cellCountBeforeSpareSwitch, 'HC2-01: switching documents sends no stale spare-cell write')
  assert.ok(cellLog.every((entry) => entry.value !== '888'), 'HC2-01: stale spare value never reaches the host')
  await act(async () => { root.unmount() })
  host.remove()
  window.fetch = savedWindowFetch
  globalThis.fetch = savedGlobalFetch
  console.log('ok  switching documents discards open cell and spare-cell editors without stale writes')
}

// Client defects #3-#21: component regressions with real DOM interactions.
{
  const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))
  const mount = async (type, props) => {
    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(React.createElement(type, props)); await wait() })
    return {
      host,
      root,
      unmount: async () => { await act(async () => { root.unmount() }); host.remove() },
    }
  }
  const setInput = (input, value) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
  }
  const baseVar = (name, extra = {}) => ({
    name, type: 'numeric', label: '', width: 8, decimals: 2, missing: [], measure: 'scale',
    alignment: 'right', role: 'input', valueLabels: {}, ...extra,
  })

  // #3: the missing-value column keeps THRU ranges when edited in place.
  {
    const updates = []
    const { host, unmount } = await mount(hooks.VariableGrid, {
      variables: [baseVar('score', { missing: [{ lo: 90, hi: 99 }] })],
      onUpdate: (name, patch) => updates.push({ name, patch }),
    })
    const row = host.querySelector('tbody tr')
    const missingCell = row.querySelector('td[data-var-column="missing"]')
    assert.ok(missingCell, 'the missing column cell is marked for the in-sheet editor')
    await act(async () => {
      missingCell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    const editor = missingCell.querySelector('input')
    assert.ok(editor, 'clicking the missing cell opens the in-sheet editor')
    assert.equal(editor.placeholder, '90 THRU 99', 'the editor placeholder shows the existing range')
    setInput(editor, '90 THRU 99 999')
    await act(async () => {
      editor.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await wait()
    })
    assert.deepEqual(updates.at(-1), { name: 'score', patch: { missing: [{ lo: 90, hi: 99 }, 999] } }, 'the in-sheet editor parses the THRU range instead of splitting it into numbers')
    const blurInput = missingCell.querySelector('input') ?? row.querySelector('td[data-var-column="missing"] input')
    assert.ok(blurInput, 'the missing input remains available')
    setInput(blurInput, '91 THRU 95')
    await act(async () => {
      blurInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
      await wait()
    })
    assert.deepEqual(updates.at(-1).patch.missing, [{ lo: 91, hi: 95 }], 'blur also keeps the range')
    await unmount()
    console.log('ok  #3 variable missing-value editor keeps THRU range semantics')
  }

  // #7: jumpTo only jumps once; onArm reads the latest variables.
  {
    const varA = baseVar('a', { label: 'old' })
    const varB = baseVar('b')
    const { host, root, unmount } = await mount(hooks.VariableGrid, {
      variables: [varA, varB], jumpTo: { name: 'b', seq: 1 }, onUpdate: () => {},
    })
    let rows = host.querySelectorAll('tbody tr')
    assert.match(rows[1].className, /ap-var-sel/, 'the jump selects the target row')
    await act(async () => {
      rows[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      rows[0].focus()
      await wait()
    })
    assert.match(host.querySelectorAll('tbody tr')[0].className, /ap-var-sel/, 'the user selects another row')
    const newVars = [baseVar('a', { label: 'new' }), baseVar('b')]
    await act(async () => {
      root.render(React.createElement(hooks.VariableGrid, {
        variables: newVars, jumpTo: { name: 'b', seq: 1 }, onUpdate: () => {},
      }))
      await wait()
    })
    rows = host.querySelectorAll('tbody tr')
    assert.match(rows[0].className, /ap-var-sel/, 'a later variables update does not steal the selection back')
    assert.equal(document.activeElement, rows[0], 'the focus stays on the row the user chose')
    await act(async () => {
      const labelCell = rows[0].querySelector('td[data-var-column="label"]')
      labelCell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    const cellEditor = rows[0].querySelector('td[data-var-column="label"] input')
    assert.ok(cellEditor, 'clicking the label cell opens the editor')
    assert.equal(cellEditor.placeholder, 'new', 'the editor placeholder is built from the latest variable props')
    await unmount()
    console.log('ok  #7 variable jump does not refocus and key arming sees fresh variables')
  }

  // #8: partial correlation controls and analysis variables never overlap.
  {
    const calls = []
    const { host, unmount } = await mount(hooks.PartialDialog, {
      variables: ['a', 'b', 'c'].map((name) => baseVar(name)),
      defaults: { variables: ['a', 'b'], controls: ['a', 'c'] },
      onRun: (payload) => calls.push(payload), onClose: () => {},
    })
    const left = host.querySelector('.ap-dlg-left')
    const right = host.querySelectorAll('.ap-dlg-right .ap-dlg-box')[0]
    const chip = (box, name) => [...box.querySelectorAll('.ap-chip')].find((node) => node.textContent.trim() === name)
    assert.ok(chip(left, 'a') && chip(left, 'b'), 'the defaults pick the two analysis variables')
    assert.equal(chip(right, 'a'), undefined, 'a control already chosen as analysis does not appear on the right')
    assert.match(chip(right, 'c').className, /ap-chip-on/, 'the non-overlapping control stays selected')
    await act(async () => {
      chip(left, 'c').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    assert.equal(chip(right, 'c'), undefined, 'choosing a control as an analysis variable removes it from controls')
    const ok = [...host.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '确定')
    assert.ok(ok, 'the dialog has an OK button')
    await act(async () => {
      ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    assert.deepEqual(calls[0].variables, ['a', 'b', 'c'])
    assert.deepEqual(calls[0].controls, [], 'submitted controls never overlap the analysis variables')
    await unmount()
    console.log('ok  #8 partial correlation control and chosen variables stay disjoint')
  }

  // #12: import wizard column overrides reset when the preview shape changes.
  {
    const previewA = {
      kind: 'delimited', delimiter: ',', hasHeader: true, totalRows: 2, skipRows: 0, skipTailRows: 0,
      columns: [{ name: 'a', type: 'numeric' }, { name: 'b', type: 'numeric' }],
      rows: [['1', '2']], notes: [], sheets: [],
    }
    const previewB = {
      ...previewA,
      columns: [{ name: 'a', type: 'numeric' }, { name: 'b', type: 'numeric' }, { name: 'c', type: 'string' }],
      rows: [['1', '2', 'x']],
    }
    const { host, root, unmount } = await mount(hooks.ImportWizard, {
      path: '/tmp/import.csv', preview: previewA, previewError: null, busy: false,
      onClose: () => {}, onPreview: () => {}, onRun: () => {},
    })
    let nameInputs = [...host.querySelectorAll('.ap-wiz-name')]
    let typeSelects = [...host.querySelectorAll('.ap-wiz-type')]
    assert.equal(nameInputs.length, 2)
    await act(async () => {
      setInput(nameInputs[0], 'renamed')
      nameInputs[0].dispatchEvent(new window.Event('input', { bubbles: true }))
      typeSelects[0].value = 'string'
      typeSelects[0].dispatchEvent(new window.Event('change', { bubbles: true }))
      await wait()
    })
    await act(async () => {
      root.render(React.createElement(hooks.ImportWizard, {
        path: '/tmp/import.csv', preview: previewB, previewError: null, busy: false,
        onClose: () => {}, onPreview: () => {}, onRun: () => {},
      }))
      await wait()
    })
    nameInputs = [...host.querySelectorAll('.ap-wiz-name')]
    typeSelects = [...host.querySelectorAll('.ap-wiz-type')]
    assert.deepEqual(nameInputs.map((node) => node.value), ['a', 'b', 'c'], 'stale column names do not carry into the new preview')
    assert.deepEqual(typeSelects.map((node) => node.value), ['numeric', 'numeric', 'string'], 'stale column types do not carry into shifted columns')
    await unmount()
    console.log('ok  #12 import wizard resets names and types when preview columns change')
  }

  // #13: the t-test group values field still accepts manual values when chips exist.
  {
    const calls = []
    const spec = hooks.ANALYSIS_SPECS.ttest
    const { host, unmount } = await mount(hooks.AnalysisDialog, {
      spec,
      variables: [baseVar('score'), { name: 'grp', type: 'string' }],
      rows: [[1, 'A'], [2, 'B']],
      initial: { vars: ['score'], by: 'grp', groups: 'A B' },
      onRun: (built) => calls.push(built), onClose: () => {},
    })
    const valuesInput = host.querySelector('.ap-dlg-values')
    assert.ok(valuesInput, 'the group values input is always rendered')
    await act(async () => {
      setInput(valuesInput, 'C D')
      valuesInput.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait()
    })
    const ok = [...host.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '确定')
    assert.ok(ok, 'the analysis dialog has an OK button')
    await act(async () => {
      ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    assert.ok(calls.length === 1, 'OK submits the dialog')
    assert.match(calls[0].syntax, /T-TEST GROUPS=grp\('C' 'D'\)/, 'manually entered group values outside the loaded rows reach the syntax')
    await unmount()
    console.log('ok  #13 analysis values field accepts manual values beyond loaded rows')
  }

  // #14: completion targets its own syntax editor when two are on the page.
  {
    const savedRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
    try {
      const TwoEditors = () => {
        const [first, setFirst] = React.useState('FRE')
        const [second, setSecond] = React.useState('DES')
        return hooks.h('div', null,
          hooks.h('div', { className: 'first-editor' }, hooks.h(hooks.SyntaxEditor, { value: first, onChange: setFirst, variableNames: ['FREQ'] })),
          hooks.h('div', { className: 'second-editor' }, hooks.h(hooks.SyntaxEditor, { value: second, onChange: setSecond, variableNames: ['DESCRIPTIVES'] })))
      }
      const { host, unmount } = await mount(TwoEditors, {})
      const first = host.querySelector('.first-editor .ap-code-input')
      const second = host.querySelector('.second-editor .ap-code-input')
      first.focus()
      second.focus()
      second.setSelectionRange(3, 3)
      await act(async () => {
        second.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }))
        await wait()
      })
      const item = host.querySelector('.second-editor .ap-complete-item')
      assert.ok(item, 'the second editor opens its completion list')
      await act(async () => {
        item.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }))
        await wait(50)
      })
      assert.equal(host.querySelector('.second-editor .ap-code-input').value, 'DESCRIPTIVES', 'the completion lands in the second editor')
      assert.equal(host.querySelector('.first-editor .ap-code-input').value, 'FRE', 'the first editor is untouched')
      assert.equal(document.activeElement, host.querySelector('.second-editor .ap-code-input'), 'focus stays in the editor that completed')
      await unmount()
    } finally {
      globalThis.requestAnimationFrame = savedRaf
    }
    console.log('ok  #14 syntax completion uses its own editor instead of the first on the page')
  }

  // #15: typing with selected=null but a local grid selection keeps the first character.
  {
    const { host, unmount } = await mount(hooks.DataGrid, {
      variables: [baseVar('score'), { name: 'note', type: 'string' }],
      rows: [[7, 'n']], rowOffset: 0, total: 1, selected: null, onSelect: () => {},
      showLabels: false, gridLines: true, widths: {}, onEdit: () => {},
    })
    const cell = host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
    assert.ok(cell, 'the grid draws the cell')
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.dispatchEvent(new window.KeyboardEvent('keydown', { key: '5', bubbles: true }))
      await wait()
    })
    const editor = host.querySelector('.ap-grid .ap-cell-input')
    assert.ok(editor, 'typing with a local selection opens the cell editor')
    assert.equal(editor.value, '5', 'the first typed character seeds the editor instead of the old cell value')
    await unmount()
    console.log('ok  #15 typing with selected=null and local selection keeps the first character')
  }

  // #20: html-only tables produce matrices for export and search.
  {
    const html = '<table><caption>HTML 表</caption><tr><th>组</th><th>N</th></tr><tr><td>A</td><td>12</td></tr></table>'
    assert.deepEqual(hooks.htmlTableMatrix(html), [['组', 'N'], ['A', '12']])
    assert.deepEqual(hooks.tableMatrixOf({ kind: 'table', table: { html } }), [['组', 'N'], ['A', '12']])
    assert.deepEqual(hooks.tableMatrixOf({ kind: 'image', title: '图' }), [])
    console.log('ok  #20 html-only output tables yield a CSV matrix while image items do not')
  }

  // #9: API timeout follows the configured run timeout and covers body reads.
  {
    assert.equal(hooks.apiTimeoutMs({}), 180000)
    assert.equal(hooks.apiTimeoutMs({ timeoutMs: 120000 }), 180000)
    assert.equal(hooks.apiTimeoutMs({ timeoutMs: 600000 }), 630000)
    const savedSetTimeout = globalThis.setTimeout
    const savedWindowFetch = window.fetch
    const savedGlobalFetch = globalThis.fetch
    const delays = []
    let signalSeen = null
    globalThis.setTimeout = (callback, delay, ...args) => {
      delays.push(delay)
      return savedSetTimeout(callback, delay === 630000 ? 10 : Math.min(Number(delay) || 0, 5), ...args)
    }
    const hangingFetch = async (url, init) => {
      signalSeen = init?.signal
      return {
        ok: true, status: 200,
        text: () => new Promise((resolve, reject) => {
          const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          if (init?.signal?.aborted) abort()
          else init?.signal?.addEventListener('abort', abort)
        }),
      }
    }
    window.fetch = hangingFetch
    globalThis.fetch = hangingFetch
    try {
      await assert.rejects(
        () => hooks.apiRequest({ ...hooks.createApiScope(), timeoutMs: 600000 }, 'api/run', { sessionId: 's' }),
        /请求超时（630 秒没有回复）/, 'the API deadline follows the 600s run timeout plus margin',
      )
      assert.equal(signalSeen?.aborted, true, 'a stalled response body is aborted too')
      assert.ok(delays.includes(630000), 'the timer uses the configured run timeout')
    } finally {
      globalThis.setTimeout = savedSetTimeout
      window.fetch = savedWindowFetch
      globalThis.fetch = savedGlobalFetch
    }
    console.log('ok  #9 API timeout uses the configured run timeout and guards body reads')
  }
}

// Output, clipboard and grid regressions.
{
  const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))
  const mount = async (type, props) => {
    const host = window.document.createElement('div')
    window.document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(React.createElement(type, props)); await wait() })
    return {
      host,
      root,
      unmount: async () => { await act(async () => { root.unmount() }); host.remove() },
    }
  }
  const baseVar = (name, extra = {}) => ({
    name, type: 'numeric', label: '', width: 8, decimals: 2, missing: [], measure: 'scale',
    alignment: 'right', role: 'input', valueLabels: {}, ...extra,
  })

  // #11: a chart single click delays zoom; a double click opens the editor without the zoom modal.
  {
    const edits = []
    const items = [{ id: 'img1', kind: 'image', title: '图一', alt: '图一', runId: 'run-img-1', artifactUrl: '/tmp/chart.png' }]
    const { host, unmount } = await mount(hooks.OutputDoc, {
      items, state: { items }, onRemove: () => {}, onEditChart: (chart) => edits.push(chart),
    })
    const button = host.querySelector('.ap-chart-button')
    assert.ok(button, 'the chart button renders')
    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(300)
    })
    assert.ok(host.querySelector('.ap-modal'), 'a single click opens the zoom modal after the delay')
    const close = [...host.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '关闭')
    assert.ok(close, 'the zoom modal has a close button')
    await act(async () => {
      close.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(30)
    })
    assert.equal(host.querySelector('.ap-modal'), null, 'closing the zoom modal removes it')
    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(320)
    })
    assert.equal(edits.length, 1, 'double click opens the chart editor once')
    assert.equal(edits[0].runId, 'run-img-1')
    assert.equal(host.querySelector('.ap-modal'), null, 'double click does not leave the zoom modal behind')
    await unmount()
    console.log('ok  #11 chart double click opens only the chart editor')
  }

  // #16: the numeric-cell scan runs when the output content changes, not on every render.
  {
    const html = '<table><tr><th>组</th><th>N</th></tr><tr><td>A</td><td>12</td></tr></table>'
    const items = [{ id: 't1', kind: 'table', title: '表', table: { html } }]
    const originalQuery = window.Element.prototype.querySelectorAll
    let tdScans = 0
    window.Element.prototype.querySelectorAll = function patchedQuery(selector) {
      if (selector === 'td') tdScans += 1
      return originalQuery.call(this, selector)
    }
    try {
      const { host, root, unmount } = await mount(hooks.OutputDoc, {
        items, state: { items }, onRemove: () => {}, onEditChart: () => {},
      })
      const scansAfterMount = tdScans
      assert.ok(scansAfterMount >= 1, 'mount scans cells once')
      await act(async () => {
        root.render(React.createElement(hooks.OutputDoc, { items, state: { items }, onRemove: () => {}, onEditChart: () => {} }))
        await wait()
      })
      assert.equal(tdScans, scansAfterMount, 'a rerender with the same items does not rescan every td')
      await act(async () => {
        root.render(React.createElement(hooks.OutputDoc, {
          items: [{ ...items[0], title: '新表' }],
          state: { items }, onRemove: () => {}, onEditChart: () => {},
        }))
        await wait()
      })
      assert.ok(tdScans > scansAfterMount, 'changed items trigger a fresh scan')
      assert.ok(host.querySelector('td.ap-num'), 'numeric cells still get their alignment class')
      await unmount()
    } finally {
      window.Element.prototype.querySelectorAll = originalQuery
    }
    console.log('ok  #16 output table numeric-cell scan runs only when content changes')
  }

  // #21 / #10: clipboard paste expands with the host's V<n> names and reports denied reads.
  {
    const savedClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
    const pastes = []
    const notices = []
    const { host, unmount } = await mount(hooks.DataGrid, {
      variables: [baseVar('a'), baseVar('V3')],
      rows: [[1, 2]], rowOffset: 0, total: 1, selected: null, onSelect: () => {},
      showLabels: false, gridLines: true, widths: {}, onEdit: () => {},
      onPaste: (cells, options) => pastes.push({ cells, options }),
      onNotify: (message) => notices.push(message),
    })
    const cell = host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait()
    })
    const pasteWith = async (clipboard) => {
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard })
      await act(async () => {
        wrap.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }))
        await wait(40)
      })
    }
    await pasteWith({ readText: async () => '1\t2\t3', read: async () => [] })
    assert.equal(pastes.length, 1, 'Ctrl+V calls onPaste once')
    assert.deepEqual(pastes[0].cells.map((entry) => entry.variable), ['a', 'V3', 'V4'], 'expanded columns use the host V<n> naming and skip a taken name')
    assert.deepEqual(pastes[0].cells.map((entry) => entry.value), ['1', '2', '3'])
    assert.equal(pastes[0].cells.some((entry) => String(entry.variable).includes('\u0000')), false, 'no sentinel variable names are sent')
    assert.equal(pastes[0].options.extend, true, 'pasting past the last column asks the host to extend')
    await pasteWith({ readText: async () => { throw new Error('denied') } })
    assert.ok(notices.at(-1).includes('浏览器没给读剪贴板的权限'), 'a denied clipboard read shows the existing hint')
    await pasteWith({
      readText: async () => '7\t8\t9',
      read: async () => [{ types: ['text/html'], getType: async () => { throw new Error('no html') } }],
    })
    assert.equal(pastes.at(-1).cells.length, 3, 'a failed HTML table read falls back to the plain-text grid')
    assert.deepEqual(pastes.at(-1).cells.map((entry) => entry.value), ['7', '8', '9'])
    if (savedClipboard) Object.defineProperty(window.navigator, 'clipboard', savedClipboard)
    else delete window.navigator.clipboard
    await unmount()
    console.log('ok  #21/#10 clipboard paste predicts V<n> names and reports denied reads')
  }
}

// App-level handler regressions: variable delete array, labels error, command finder error.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-a'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-a.sav', name: 'core-a.sav', caseCount: 2, dirty: false,
      variables: [
        { name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
        { name: 'note', label: '', type: 'string', width: 8, decimals: 0, measure: 'nominal', alignment: 'left', role: 'input', valueLabels: {}, missing: [] },
      ],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const rows = [[1, 'x'], [2, 'y']]
  const variableCalls = []
  let failLabels = true
  const snap = () => ({ ...state, dataset: { ...state.dataset, variables: [...state.dataset.variables] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    if (action === 'variable') {
      variableCalls.push({ ...body })
      if (body.action === 'delete') {
        state.dataset.variables = state.dataset.variables.filter((entry) => entry.name !== body.name)
        state.revision += 1
        return answer({ ok: true, state: snap(), result: {} })
      }
      if (body.action === 'update' && body.patch?.valueLabels) {
        if (failLabels) return answer({ ok: false, error: '标签写入失败' })
        state.revision += 1
        return answer({ ok: true, state: snap(), result: {} })
      }
      return answer({ ok: true, state: snap(), result: {} })
    }
    if (action === 'new') return answer({ ok: false, error: '新建失败' })
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 40) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    const variableTab = [...host.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '变量视图')
    await click(variableTab)
    const varRows = () => [...host.querySelectorAll('tbody tr')].filter((node) => !node.className.includes('ap-var-new'))
    assert.equal(varRows().length, 2, 'the variable grid lists both variables')
    const labelsButton = [...varRows()[0].querySelectorAll('button')].find((node) => node.textContent.trim() === '编辑…')
    await click(labelsButton)
    const modal = host.querySelector('.ap-modal')
    assert.ok(modal, 'the labels dialog opens')
    const area = modal.querySelector('textarea')
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(area, '1=one')
    await act(async () => {
      area.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait(20)
    })
    const okButton = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '确定')
    await click(okButton, 80)
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /标签写入失败/, 'a labels write failure shows a toast')
    assert.ok(host.querySelector('.ap-modal'), 'the labels dialog stays open so the edit is not lost')
    const cancelButton = [...host.querySelectorAll('.ap-modal button')].find((node) => node.textContent.trim() === '取消')
    await click(cancelButton)
    assert.equal(host.querySelector('.ap-modal'), null, 'cancel closes the labels dialog')

    const helpMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '帮助')
    await click(helpMenu, 30)
    const finderEntry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.includes('查找过程'))
    await click(finderEntry, 40)
    const finderInput = host.querySelector('.ap-finder-input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(finderInput, '新建数据')
    await act(async () => {
      finderInput.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait(40)
    })
    const finderRow = host.querySelector('.ap-finder-row')
    assert.ok(finderRow, 'the command finder lists the matching command')
    await click(finderRow, 100)
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /新建失败/, 'a command finder action failure is caught and shown')

    const rowsNow = varRows()
    await click(rowsNow[0], 20)
    await act(async () => {
      rowsNow[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true, shiftKey: true }))
      await wait(30)
    })
    await act(async () => {
      rowsNow[1].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
      await wait(180)
    })
    const deletes = variableCalls.filter((call) => call.action === 'delete')
    assert.deepEqual(deletes.map((call) => call.name), ['score', 'note'], 'Delete on a multi-variable selection deletes each variable separately')
    assert.equal(state.dataset.variables.length, 0, 'both selected variables are deleted')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #4/#10 variable multi-delete, labels error and command finder error')
}

// #5: paste patches by variable type and conflicts use the conflict dialog.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const savedClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-paste'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-paste.sav', name: 'core-paste.sav', caseCount: 1, dirty: false,
      variables: [
        { name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
        { name: 'note', label: '', type: 'string', width: 8, decimals: 0, measure: 'nominal', alignment: 'left', role: 'input', valueLabels: {}, missing: [] },
      ],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const rows = [[7, 'n']]
  const pasteCalls = []
  let conflictPaste = false
  const snap = () => ({ ...state, dataset: { ...state.dataset, variables: [...state.dataset.variables, ...[]] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') return answer({ ok: true, page: { rows: rows.map((row) => [...row]), total: rows.length, offset: 0 } })
    if (action === 'paste') {
      pasteCalls.push(body)
      if (conflictPaste) {
        return answer({ ok: false, error: '版本冲突', conflict: { lastWriter: 'other-window', expected: 1, actual: 2 }, state: snap() })
      }
      state.revision += 1
      state.lastWriter = body.writer
      for (const entry of body.cells) {
        const column = state.dataset.variables.findIndex((variable) => variable.name === entry.variable)
        if (rows[entry.row] && column >= 0) rows[entry.row][column] = entry.variable === 'score' ? Number(entry.value) : entry.value
      }
      return answer({ ok: true, state: snap(), result: { updated: body.cells.length, addedCases: 0, addedVariables: 0 } })
    }
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    const cell = host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
    assert.ok(cell && cell.textContent.trim() === '7', 'the numeric cell renders before paste')
    const wrap = host.querySelector('.ap-grid-wrap')
    const pasteText = async (text) => {
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { readText: async () => text, read: async () => [] } })
      await act(async () => {
        wrap.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }))
        await wait(100)
      })
    }
    await act(async () => {
      cell.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(30)
    })
    await pasteText('3.50')
    assert.equal(pasteCalls.length, 1, 'the first paste calls api/paste')
    assert.equal(pasteCalls[0].cells[0].value, '3.50', 'the request carries the raw pasted text')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]').textContent.trim(), '3.5', 'the patched local cell is coerced to a number before display')
    conflictPaste = true
    await pasteText('9')
    const modal = host.querySelector('.ap-modal')
    assert.ok(modal, 'a paste conflict opens the conflict dialog')
    assert.match(modal.textContent, /这次修改没有写入/, 'the conflict dialog explains the refused write')
    const close = [...modal.querySelectorAll('button')].find((node) => node.textContent.includes('关闭（放弃'))
    await act(async () => {
      close.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(80)
    })
  } finally {
    if (savedClipboard) Object.defineProperty(window.navigator, 'clipboard', savedClipboard)
    else delete window.navigator.clipboard
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #5 paste patches coerced values and routes conflicts to the conflict dialog')
}

// #6 / #18: appending a case uses one atomic paste extend and keeps the page offset; conflict writes nothing.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-append'
  const rows = Array.from({ length: 1001 }, (unused, index) => [index + 1, 'n' + (index + 1)])
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-append.sav', name: 'core-append.sav', caseCount: rows.length, dirty: false,
      variables: [
        { name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
        { name: 'note', label: '', type: 'string', width: 8, decimals: 0, measure: 'nominal', alignment: 'left', role: 'input', valueLabels: {}, missing: [] },
      ],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const rowsLog = []
  const pasteLog = []
  const caseLog = []
  let conflictNext = false
  const snap = () => ({ ...state, dataset: { ...state.dataset, caseCount: rows.length, variables: [...state.dataset.variables] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      rowsLog.push({ ...body })
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    if (action === 'case') {
      caseLog.push(body)
      const appended = Array.from({ length: Number(body.values?.count) || 1 }, () => state.dataset.variables.map(() => null))
      rows.push(...appended)
      state.revision += 1
      state.lastWriter = body.writer
      return answer({ ok: true, state: snap(), result: {} })
    }
    if (action === 'paste') {
      pasteLog.push(body)
      if (conflictNext) {
        return answer({ ok: false, error: '版本冲突', conflict: { lastWriter: 'other-window', expected: state.revision, actual: state.revision + 1 }, state: snap() })
      }
      let addedCases = 0
      for (const cell of body.cells) {
        while (rows.length <= cell.row) {
          rows.push(state.dataset.variables.map(() => null))
          addedCases += 1
        }
        const column = state.dataset.variables.findIndex((variable) => variable.name === cell.variable)
        if (column >= 0) rows[cell.row][column] = cell.value === '' ? null : cell.value
      }
      state.revision += 1
      state.lastWriter = body.writer
      return answer({ ok: true, state: snap(), result: { updated: body.cells.length, addedCases, addedVariables: 0 } })
    }
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 50) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(180)
    })
    const editMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
    await click(editMenu, 30)
    const gotoEntry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '转到个案…')
    await click(gotoEntry, 40)
    const gotoModal = host.querySelector('.ap-modal')
    assert.ok(gotoModal, 'the goto dialog opens')
    const gotoInput = gotoModal.querySelector('input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(gotoInput, '1000')
    await act(async () => {
      gotoInput.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait(20)
    })
    const gotoButton = [...gotoModal.querySelectorAll('button')].find((node) => node.textContent.trim() === '跳转')
    await click(gotoButton, 200)
    assert.ok(rowsLog.some((call) => call.offset === 799), 'goto loads the page around case 1000')
    const rowsBeforeAppend = rowsLog.length
    const blankCell = () => host.querySelector('.ap-blank-row td.ap-spare')
    await act(async () => {
      blankCell().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(160)
    })
    assert.equal(pasteLog.length, 1, 'appending below the last case sends one paste request')
    assert.deepEqual(pasteLog[0].cells, [{ row: 1001, variable: 'score', value: '' }], 'the appended case targets the next global row')
    assert.equal(pasteLog[0].extend, true, 'the append asks the host to extend')
    assert.equal(caseLog.length, 0, 'no per-case append requests are made')
    assert.equal(rowsLog.length, rowsBeforeAppend, 'appending does not reload the page at offset 0')
    assert.equal(rows.length, 1002, 'the host added exactly one case')
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.scrollTop = (799 + 202) * 22
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(80)
    })
    const rowNumber = host.querySelector('.ap-grid td[data-row="202"]')?.closest('tr')?.querySelector('.ap-rownum')?.textContent.trim()
    assert.equal(rowNumber, '1002', 'the appended row is visible at the page offset instead of resetting to case 1')

    conflictNext = true
    await act(async () => {
      blankCell().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(160)
    })
    const modal = host.querySelector('.ap-modal')
    assert.ok(modal, 'a conflict while appending opens the conflict dialog')
    assert.match(modal.textContent, /这次修改没有写入/, 'the conflict dialog reports the refused write')
    assert.equal(pasteLog.length, 2, 'the conflict append used one atomic request')
    assert.equal(caseLog.length, 0, 'still no partial per-case writes')
    assert.equal(rows.length, 1002, 'the refused append did not add a row')
    assert.equal(rowsLog.length, rowsBeforeAppend, 'the refused append did not reload the page')
    const close = [...modal.querySelectorAll('button')].find((node) => node.textContent.includes('关闭（放弃'))
    await click(close, 60)
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #6/#18 appending uses atomic paste extend, keeps the page offset and writes nothing on conflict')
}

// #19: onNewVariable fills the value into an empty dataset by extending through paste.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-empty'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-empty.sav', name: 'core-empty.sav', caseCount: 0, dirty: false,
      variables: [
        { name: 'a', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
      ],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  let rowsData = [[]]
  const variableLog = []
  const pasteLog = []
  const cellLog = []
  const rowsLog = []
  const snap = () => ({ ...state, dataset: { ...state.dataset, caseCount: state.dataset.caseCount, variables: [...state.dataset.variables] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      rowsLog.push({ ...body })
      return answer({ ok: true, page: { rows: rowsData.map((row) => [...row]), total: state.dataset.caseCount, offset: 0 } })
    }
    if (action === 'variable') {
      variableLog.push(body)
      if (body.action === 'add') {
        state.dataset.variables = [...state.dataset.variables, {
          name: body.spec.name, label: '', type: body.spec.type, width: body.spec.width,
          decimals: body.spec.decimals ?? 0, measure: 'nominal', alignment: 'left', role: 'input', valueLabels: {}, missing: [],
        }]
      }
      state.revision += 1
      state.lastWriter = body.writer
      return answer({ ok: true, state: snap(), result: {} })
    }
    if (action === 'paste') {
      pasteLog.push(body)
      for (const cell of body.cells) {
        while (rowsData.length <= cell.row) rowsData.push(state.dataset.variables.map(() => null))
        const column = state.dataset.variables.findIndex((variable) => variable.name === cell.variable)
        if (column >= 0) rowsData[cell.row][column] = cell.value === '' ? null : cell.value
      }
      state.dataset.caseCount = rowsData.length
      state.revision += 1
      state.lastWriter = body.writer
      return answer({ ok: true, state: snap(), result: { updated: body.cells.length, addedCases: rowsData.length, addedVariables: 0 } })
    }
    if (action === 'cell') {
      cellLog.push(body)
      return answer({ ok: false, error: 'row out of range: ' + body.row })
    }
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    const spareCell = host.querySelector('.ap-grid td.ap-spare')
    assert.ok(spareCell, 'the empty dataset still offers a spare cell in the first row')
    await act(async () => {
      spareCell.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(30)
    })
    const input = host.querySelector('.ap-grid .ap-cell-input')
    assert.ok(input, 'double-clicking the spare cell opens its editor')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'x')
    await act(async () => {
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await wait(160)
    })
    assert.equal(variableLog.length, 1, 'the new variable is added once')
    assert.equal(pasteLog.length, 1, 'the value is written through one paste extend request')
    assert.deepEqual(pasteLog[0].cells, [{ row: 0, variable: variableLog[0].spec.name, value: 'x' }], 'the value targets row 0 of the new variable')
    assert.equal(pasteLog[0].extend, true, 'the empty dataset write asks the host to extend')
    assert.equal(cellLog.length, 0, 'no out-of-range api/cell write is attempted')
    assert.equal(state.dataset.caseCount, 1, 'the host dataset now has one case')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="1"]')?.textContent.trim(), 'x', 'the value shows in the new column and row')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #19 new variable value in an empty dataset lands through paste extend')
}

// #10: stale refresh and row responses from a document switch do not overwrite the new document.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const docA = 'session-core-stale-a'
  const docB = 'session-core-stale-b'
  const stateOf = (id, name, variable) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: `/tmp/${name}`, name, caseCount: 1, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision: 1, lastWriter: null,
  })
  const stateA = stateOf(docA, 'a.sav', 'score')
  const stateB = stateOf(docB, 'b.sav', 'bscore')
  const rowsByDoc = { [docA]: [[11]], [docB]: [[99]] }
  const pendingB = []
  let holdB = true
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'workspaces') {
      return answer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 1, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 1, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'active') return answer({ ok: true, state: sid === docB ? stateB : stateA })
    if (sid === docB && holdB && (action === 'state' || action === 'rows' || action === 'active')) {
      return new Promise((resolve) => {
        pendingB.push(() => resolve(action === 'rows'
          ? answer({ ok: true, page: { rows: rowsByDoc[docB].map((row) => [...row]), total: 1, offset: 0 } })
          : answer({ ok: true, state: stateB })))
      })
    }
    if (action === 'rows') {
      const rows = rowsByDoc[sid] ?? []
      return answer({ ok: true, page: { rows: rows.slice(0, 500).map((row) => [...row]), total: rows.length, offset: 0 } })
    }
    return answer({ ok: true, state: sid === docB ? stateB : stateA })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 60) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.main[0].component))
      await wait(300)
    })
    const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
    assert.ok(docTitle('a.sav') && docTitle('b.sav'), 'both documents are listed')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'document A rows load first')
    await click(docTitle('b.sav'), 80)
    assert.ok(pendingB.length > 0, 'the B state/rows requests are in flight')
    await click(docTitle('a.sav'), 120)
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'switching back shows document A rows')
    for (const resolve of pendingB.splice(0)) resolve()
    await act(async () => { await wait(140) })
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'stale state and rows responses do not overwrite document A')
    assert.equal([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('bscore')), false, 'stale document B variables never reach the A grid')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #10 stale state and row responses are discarded after switching documents')
}

// #10: loadMore and goto failures surface as notices instead of unhandled rejections.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-load'
  const rows = Array.from({ length: 1000 }, (unused, index) => [index + 1])
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-load.sav', name: 'core-load.sav', caseCount: rows.length, dirty: false,
      variables: [{ name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  let failRows = false
  let rowErrorMessage = '行读取失败'
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      if (failRows) return answer({ ok: false, error: rowErrorMessage })
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    return answer({ ok: true, state, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 50) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    failRows = true
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.scrollTop = 11000
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(100)
    })
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /行读取失败/, 'a loadMore failure shows a toast')
    rowErrorMessage = '跳转加载失败'
    const editMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
    await click(editMenu, 30)
    const gotoEntry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '转到个案…')
    await click(gotoEntry, 40)
    const modal = host.querySelector('.ap-modal')
    const input = modal.querySelector('input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '10')
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait(20)
    })
    const gotoButton = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '跳转')
    await click(gotoButton, 120)
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /跳转加载失败/, 'a gotoCase failure shows a toast')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #10 loadMore and goto failures are reported')
}

// #17: undo is single-flight and heartbeat polling skips while any busy action runs.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const savedSetInterval = window.setInterval
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-busy'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-busy.sav', name: 'core-busy.sav', caseCount: 1, dirty: false,
      variables: [{ name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 1, redo: 0, undoLabel: '改格', redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  let heartbeatCalls = 0
  const historyCalls = []
  let resolveHistory = null
  let pendingHistoryBody = null
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'heartbeat') {
      heartbeatCalls += 1
      return answer({ ok: true, signal: state.signal })
    }
    if (action === 'history') {
      historyCalls.push(body)
      pendingHistoryBody = body
      return new Promise((resolve) => {
        resolveHistory = () => resolve(answer({
          ok: true,
          state: { ...state, history: { undo: 0, redo: 1, undoLabel: null, redoLabel: '改格' }, revision: 2, lastWriter: pendingHistoryBody?.writer },
          result: { label: '改格' },
        }))
      })
    }
    if (action === 'rows') return answer({ ok: true, page: { rows: [[7]], total: 1, offset: 0 } })
    if (action === 'state' || action === 'active') return answer({ ok: true, state })
    return answer({ ok: true, state, result: {} })
  }
  globalThis.fetch = window.fetch
  let heartbeatTick = null
  window.setInterval = (callback, delay) => {
    if (delay === 3000) { heartbeatTick = callback; return 424242 }
    return savedSetInterval(callback, delay)
  }
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 50) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    assert.equal(typeof heartbeatTick, 'function', 'the heartbeat interval is registered')
    const openUndo = async () => {
      const editMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
      await click(editMenu, 30)
      const undo = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.includes('撤销'))
      await click(undo, 40)
    }
    await openUndo()
    assert.equal(historyCalls.length, 1, 'the first undo request starts')
    await act(async () => { await heartbeatTick(); await wait(30) })
    assert.equal(heartbeatCalls, 0, 'the heartbeat skips while the undo action is busy')
    await openUndo()
    assert.equal(historyCalls.length, 1, 'a second undo while the first is in flight is ignored')
    await act(async () => {
      resolveHistory()
      await wait(120)
    })
    assert.equal(historyCalls.length, 1, 'the undo remains single-flight through completion')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /已撤销：改格/, 'the undo result is announced')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.setInterval = savedSetInterval
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #17 undo is single-flight and busy actions pause the heartbeat')
}

// #20: App-level CSV export and output search include html-only tables.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-output'
  const html = '<table><caption>HTML表</caption><tr><th>组</th><th>N</th></tr><tr><td>Alpha</td><td>12</td></tr></table>'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-output.sav', name: 'core-output.sav', caseCount: 0, dirty: false,
      variables: [{ name: 'a', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [
      { id: 't-html', kind: 'table', title: 'HTML表', table: { caption: 'HTML表', html } },
      { id: 'img-1', kind: 'image', title: '图一', alt: '图一', artifactUrl: '/tmp/chart.png', runId: 'run-1' },
    ],
    locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 2 }, revision: 1, lastWriter: null,
  }
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') return answer({ ok: true, page: { rows: [], total: 0, offset: 0 } })
    return answer({ ok: true, state, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 50) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, {
        ...props, scope: { sessionId, cwd: '/tmp' }, tab: null,
      }))
      await wait(160)
    })
    const outputTab = [...host.querySelectorAll('.ap-view-tab')].find((node) => node.textContent === '输出')
    await click(outputTab, 80)
    assert.equal(host.querySelectorAll('.ap-item').length, 2, 'both output items render')
    const blobs = []
    const realCreate = window.URL.createObjectURL
    const realGlobalURL = globalThis.URL
    const realClick = window.HTMLAnchorElement.prototype.click
    globalThis.URL = window.URL
    window.URL.createObjectURL = (blob) => { blobs.push(blob); return 'blob:stub-csv' }
    window.HTMLAnchorElement.prototype.click = function noop() {}
    try {
      const fileMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '文件')
      await click(fileMenu, 30)
      const exportEntry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '导出表格为 CSV…')
      await click(exportEntry, 80)
      assert.equal(blobs.length, 1, 'the CSV export produced one file')
      const csv = await blobs[0].text()
      assert.match(csv, /TABLE,HTML表/, 'the html-only table is named in the CSV')
      assert.match(csv, /组,N/, 'the html-only table header is exported')
      assert.match(csv, /Alpha,12/, 'the html-only table rows are exported')
    } finally {
      window.URL.createObjectURL = realCreate
      globalThis.URL = realGlobalURL
      window.HTMLAnchorElement.prototype.click = realClick
    }
    const viewMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '视图')
    await click(viewMenu, 30)
    const searchEntry = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === '在输出中查找…')
    await click(searchEntry, 40)
    const modal = host.querySelector('.ap-modal')
    const input = modal.querySelector('input')
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'Alpha')
    await act(async () => {
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
      await wait(20)
    })
    const findButton = [...modal.querySelectorAll('button')].find((node) => node.textContent.trim() === '查找')
    await click(findButton, 80)
    assert.equal(host.querySelectorAll('.ap-item').length, 1, 'output search narrows to the html-only table')
    assert.match(host.querySelector('.ap-item')?.textContent ?? '', /Alpha/, 'the matched html-only table stays visible')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  #20 App CSV export and output search include html-only tables')
}

// F1: appending while only part of the window is loaded reloads real rows instead of fabricating nulls.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-gap-append'
  const variables = [
    { name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
    { name: 'note', label: '', type: 'string', width: 8, decimals: 0, measure: 'nominal', alignment: 'left', role: 'input', valueLabels: {}, missing: [] },
  ]
  const rows = Array.from({ length: 1000 }, (unused, index) => [index + 1, 'n' + (index + 1)])
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/core-gap.sav', name: 'core-gap.sav', caseCount: 1000, dirty: false, variables },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const rowsLog = []
  const pasteLog = []
  let failPage = false
  const snap = () => ({ ...state, dataset: { ...state.dataset, caseCount: rows.length, variables: [...state.dataset.variables] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      rowsLog.push({ ...body })
      if (failPage && offset >= 500) return answer({ ok: false, error: '行加载失败' })
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    if (action === 'paste') {
      pasteLog.push(body)
      let addedCases = 0
      for (const cell of body.cells) {
        while (rows.length <= cell.row) {
          rows.push(variables.map(() => null))
          addedCases += 1
        }
        const column = variables.findIndex((variable) => variable.name === cell.variable)
        if (column >= 0) rows[cell.row][column] = cell.value === '' ? null : cell.value
      }
      return answer({ ok: true, state: snap(), result: { updated: body.cells.length, addedCases, addedVariables: 0 } })
    }
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId, cwd: '/tmp' }, tab: null }))
      await wait(180)
    })
    failPage = true
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.scrollTop = 11000
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(100)
    })
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /行加载失败/, 'the failed loadMore is reported')
    const before = rowsLog.length
    await act(async () => {
      host.querySelector('.ap-blank-row td.ap-spare').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(200)
    })
    assert.equal(pasteLog.length, 1, 'the append still uses one paste request')
    assert.equal(pasteLog[0].cells[0].row, 1000, 'the append targets the next case')
    const reload = rowsLog.slice(before).find((call) => call.offset === 0 && call.limit >= 1001)
    assert.ok(reload, 'the gap is filled from the host instead of local null rows')
    await act(async () => {
      wrap.scrollTop = 500 * 22
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(80)
    })
    const row501 = host.querySelector('.ap-grid td[data-row="500"][data-column="0"]')
    assert.ok(row501, 'case 501 is drawn after the append reload')
    assert.equal(row501.textContent.trim(), '501', 'case 501 is the real host value, not a fabricated blank')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  F1 appending with a partial window reloads the missing rows from the host')
}

// R1: a failed gap reload falls back to reloading the first page instead of leaving the window stale.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-gap-fallback'
  const variables = [
    { name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] },
  ]
  const rows = Array.from({ length: 1000 }, (unused, index) => [index + 1])
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: { sourcePath: '/tmp/core-gap-fallback.sav', name: 'core-gap-fallback.sav', caseCount: 1000, dirty: false, variables },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const rowsLog = []
  const pasteLog = []
  let failPages = true
  const snap = () => ({ ...state, dataset: { ...state.dataset, caseCount: rows.length, variables: [...state.dataset.variables] } })
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    if (action === 'state' || action === 'active') return answer({ ok: true, state: snap() })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      rowsLog.push({ ...body })
      if (failPages && (limit > 500 || offset >= 500)) return answer({ ok: false, error: '行加载失败' })
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    if (action === 'paste') {
      pasteLog.push(body)
      let addedCases = 0
      for (const cell of body.cells) {
        while (rows.length <= cell.row) {
          rows.push(variables.map(() => null))
          addedCases += 1
        }
        const column = variables.findIndex((variable) => variable.name === cell.variable)
        if (column >= 0) rows[cell.row][column] = cell.value === '' ? null : cell.value
      }
      return answer({ ok: true, state: snap(), result: { updated: body.cells.length, addedCases, addedVariables: 0 } })
    }
    return answer({ ok: true, state: snap(), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId, cwd: '/tmp' }, tab: null }))
      await wait(180)
    })
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.scrollTop = 11000
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(100)
    })
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /行加载失败/, 'the failed loadMore is reported first')
    const before = rowsLog.length
    await act(async () => {
      host.querySelector('.ap-blank-row td.ap-spare').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
      await wait(240)
    })
    assert.equal(pasteLog.length, 1, 'the append still uses one paste request')
    assert.equal(pasteLog[0].cells[0].row, 1000, 'the append targets the next case')
    const calls = rowsLog.slice(before)
    const gapIndex = calls.findIndex((call) => call.offset === 0 && call.limit > 500)
    assert.ok(gapIndex >= 0, 'the gap reload is attempted with the larger window')
    const fallback = calls.slice(gapIndex + 1).find((call) => call.offset === 0 && call.limit === 500)
    assert.ok(fallback, 'when the gap reload fails, the app falls back to the first page')
    await act(async () => {
      wrap.scrollTop = 0
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(80)
    })
    const first = host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')
    assert.equal(first?.textContent.trim(), '1', 'the fallback page shows real first-page values')
    await act(async () => {
      wrap.scrollTop = 400 * 22
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(80)
    })
    const row400 = host.querySelector('.ap-grid td[data-row="400"][data-column="0"]')
    assert.equal(row400?.textContent.trim(), '401', 'case 401 is loaded from the host page')
    await act(async () => {
      wrap.scrollTop = 500 * 22
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(100)
    })
    assert.equal(host.querySelector('.ap-grid td[data-row="500"]'), null, 'no fabricated blank rows appear past the loaded page')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  R1 a failed gap reload falls back to the first page without fabricating rows')
}

// F3: a loadMore response from document A must not be appended after switching to B.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const docA = 'session-core-loadmore-a'
  const docB = 'session-core-loadmore-b'
  const stateOf = (id, name, caseCount, variable) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + name, name, caseCount, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision: 1, lastWriter: null,
  })
  const stateA = stateOf(docA, 'a.sav', 1000, 'score')
  const stateB = stateOf(docB, 'b.sav', 1, 'bscore')
  const rowsA = Array.from({ length: 1000 }, (unused, index) => [index + 1])
  const rowsB = [[99]]
  const pendingA = []
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'workspaces') {
      return answer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 1000, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 1, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'active' || action === 'state') return answer({ ok: true, state: sid === docB ? stateB : stateA })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      if (sid === docA && offset === 500) {
        return new Promise((resolve) => {
          pendingA.push(() => resolve(answer({ ok: true, page: {
            rows: rowsA.slice(offset, offset + limit).map((row) => [...row]), total: rowsA.length, offset,
          } })))
        })
      }
      const rows = sid === docA ? rowsA : rowsB
      return answer({ ok: true, page: { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset } })
    }
    return answer({ ok: true, state: sid === docB ? stateB : stateA })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 60) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.main[0].component))
      await wait(300)
    })
    const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
    assert.ok(docTitle('a.sav') && docTitle('b.sav'), 'both documents are listed')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '1', 'document A starts on its first page')
    const wrap = host.querySelector('.ap-grid-wrap')
    await act(async () => {
      wrap.scrollTop = 11000
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(60)
    })
    assert.equal(pendingA.length, 1, 'A has a loadMore request in flight')
    await click(docTitle('b.sav'), 180)
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'document B loads its own row')
    assert.ok([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('bscore')), 'B keeps its own variable header')
    pendingA.shift()()
    await act(async () => { await wait(160) })
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'stale A rows do not overwrite B')
    assert.equal(host.querySelectorAll('.ap-grid td[data-row][data-column="0"]').length, 1, 'B still shows only its one case')
    assert.notEqual(host.querySelector('.ap-grid td[data-row="1"][data-column="0"]')?.textContent.trim(), '501', 'A loadMore rows are discarded after the switch')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  F3 stale loadMore rows from A are discarded after switching to B')
}

// R2: stale responses and busy ownership do not leak across document switches.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const docA = 'session-core-race-a'
  const docB = 'session-core-race-b'
  const makeState = (id, name, variable) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + name, name, caseCount: 1, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 1, redo: 0, undoLabel: '改格', redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision: 1, lastWriter: null,
  })
  const stateA = makeState(docA, 'a.sav', 'score')
  const stateB = makeState(docB, 'b.sav', 'bscore')
  const rowsByDoc = { [docA]: [[11]], [docB]: [[99]] }
  const pendingHistory = []
  let historyRequests = 0
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'workspaces') {
      return answer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 1, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 1, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'history') {
      historyRequests += 1
      return new Promise((resolve) => { pendingHistory.push({ sid, resolve }) })
    }
    if (action === 'rows') {
      const rows = rowsByDoc[sid] ?? []
      return answer({ ok: true, page: { rows: rows.slice(0, 500).map((row) => [...row]), total: rows.length, offset: 0 } })
    }
    if (action === 'active' || action === 'state') return answer({ ok: true, state: sid === docB ? stateB : stateA })
    return answer({ ok: true, state: sid === docB ? stateB : stateA, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 60) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.main[0].component))
      await wait(300)
    })
    const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
    assert.ok(docTitle('a.sav') && docTitle('b.sav'), 'both documents are listed')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'document A loads first')
    const openUndo = async () => {
      const editMenu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '编辑')
      await click(editMenu, 30)
      const undo = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.includes('撤销'))
      await click(undo, 40)
    }
    await openUndo()
    assert.equal(historyRequests, 1, 'A undo starts')
    assert.equal(pendingHistory[0].sid, docA, 'the pending history request belongs to A')
    assert.match(host.querySelector('.ap-busy')?.textContent ?? '', /处理中/, 'A shows its busy state')
    await click(docTitle('b.sav'), 200)
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'document B loads its row')
    assert.ok([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('bscore')), 'B keeps its own variable header')
    assert.equal(host.querySelector('.ap-busy'), null, 'switching documents clears the old busy state')
    await openUndo()
    assert.equal(historyRequests, 2, 'B can start its own undo while A is still pending')
    assert.equal(pendingHistory[1].sid, docB, 'the second history request belongs to B')
    assert.match(host.querySelector('.ap-busy')?.textContent ?? '', /处理中/, 'B shows its own busy state')
    const staleState = {
      ...stateA,
      revision: 2,
      dataset: { ...stateA.dataset, name: 'a-stale.sav', variables: [{ ...stateA.dataset.variables[0], name: 'staleA' }] },
    }
    await act(async () => {
      pendingHistory[0].resolve(answer({ ok: true, state: staleState, result: { label: '旧A撤销' } }))
      await wait(160)
    })
    assert.ok([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('bscore')), 'stale A state never replaces B variables')
    assert.equal([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('staleA')), false, 'stale A variables never reach B')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'stale A rows never replace B values')
    assert.ok(docTitle('b.sav'), 'B keeps its document title after stale A response')
    assert.equal(host.querySelector('.ap-doctab-title')?.textContent.includes('a-stale.sav'), false, 'stale A rename never reaches B')
    assert.equal((host.querySelector('.ap-toast')?.textContent ?? '').includes('旧A撤销'), false, 'stale A notice is suppressed')
    assert.match(host.querySelector('.ap-busy')?.textContent ?? '', /处理中/, 'settling stale A does not clear B busy state')
    rowsByDoc[docB] = [[77]]
    const stateB2 = { ...stateB }
    await act(async () => {
      pendingHistory[1].resolve(answer({ ok: true, state: stateB2, result: { label: 'B撤销' } }))
      await wait(200)
    })
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '77', 'B own undo reloads its rows')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /B撤销/, 'B own undo notice is shown')
    assert.equal(host.querySelector('.ap-busy'), null, 'B busy state clears after its own action completes')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  R2 stale responses and busy ownership stay scoped across documents')
}

// F4: numeric alignment is embedded in generated raw table HTML, so scrolled windows keep it.
{
  const raw = '<table><tbody><tr><th>组</th><th>N</th></tr><tr><td>A</td><td>12</td></tr><tr><td>B</td><td>3.5</td></tr></tbody></table>'
  const cut = hooks.truncateTableHtml(raw, 200)
  assert.match(cut.html, /<td class="ap-num">12<\/td>/, 'truncated raw HTML marks numeric cells at generation')
  assert.match(cut.html, /<td class="ap-num">3\.5<\/td>/, 'decimal cells are numeric too')
  assert.equal(cut.html.includes('<td class="ap-num">A</td>'), false, 'text cells stay unmarked')
  const whole = hooks.truncateTableHtml(raw, 0)
  assert.match(whole.html, /<td class="ap-num">12<\/td>/, 'an uncut raw table is marked as well')
  const split = hooks.splitTableHtml(raw)
  assert.match(split.body[0].html, /<td class="ap-num">12<\/td>/, 'window body rows carry the class before the parent effect runs')
  assert.match(split.body[1].html, /<td class="ap-num">3\.5<\/td>/, 'every numeric body row is marked')
}
console.log('ok  F4 raw table HTML carries numeric alignment classes without relying on a DOM rescan')

// R3-1: a loadMore lock belongs to its document, so switching documents lets B page and A cannot unlock B.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const docA = 'session-core-lock-a'
  const docB = 'session-core-lock-b'
  const makeState = (id, name, variable) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + name, name, caseCount: 1000, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision: 1, lastWriter: null,
  })
  const stateA = makeState(docA, 'a.sav', 'score')
  const stateB = makeState(docB, 'b.sav', 'bscore')
  const rowsA = Array.from({ length: 1000 }, (unused, index) => [index + 1])
  const rowsB = Array.from({ length: 1000 }, (unused, index) => [1001 + index])
  const pendingA = []
  const pendingB = []
  let bOffset500 = 0
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'workspaces') {
      return answer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 1000, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 1000, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'rows') {
      const offset = Number(body?.offset) || 0
      const limit = Number(body?.limit) || 500
      const rows = sid === docB ? rowsB : rowsA
      const page = { rows: rows.slice(offset, offset + limit).map((row) => [...row]), total: rows.length, offset }
      if (offset === 500 && sid === docA) {
        return new Promise((resolve) => { pendingA.push(() => resolve(answer({ ok: true, page }))) })
      }
      if (offset === 500 && sid === docB) {
        bOffset500 += 1
        return new Promise((resolve) => { pendingB.push(() => resolve(answer({ ok: true, page }))) })
      }
      return answer({ ok: true, page })
    }
    if (action === 'active' || action === 'state') return answer({ ok: true, state: sid === docB ? stateB : stateA })
    return answer({ ok: true, state: sid === docB ? stateB : stateA, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const click = async (node, ms = 60) => {
    assert.ok(node, 'click target exists')
    await act(async () => {
      node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(ms)
    })
  }
  const scrollTo = async (wrap, top, ms = 80) => {
    await act(async () => {
      wrap.scrollTop = top
      wrap.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await wait(ms)
    })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.main[0].component))
      await wait(300)
    })
    const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
    await scrollTo(host.querySelector('.ap-grid-wrap'), 11000, 60)
    assert.equal(pendingA.length, 1, 'A has a loadMore request in flight')
    await click(docTitle('b.sav'), 220)
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '1001', 'document B loads its own first page')
    const wrapB = host.querySelector('.ap-grid-wrap')
    await scrollTo(wrapB, 11000, 80)
    assert.equal(pendingB.length, 1, 'B can start paging immediately after the switch')
    assert.equal(bOffset500, 1, 'B requests its own offset 500 page')
    await scrollTo(wrapB, 11001, 40)
    assert.equal(bOffset500, 1, 'B does not duplicate its own in-flight page')
    await act(async () => {
      pendingA.shift()()
      await wait(140)
    })
    assert.equal(bOffset500, 1, 'A response still left B lock held')
    await scrollTo(wrapB, 11000, 60)
    assert.equal(bOffset500, 1, 'the stale A completion does not clear the B lock')
    const shownB = [...host.querySelectorAll('.ap-grid td[data-row][data-column="0"]')].map((node) => Number(node.textContent.trim()))
    assert.ok(shownB.length > 0 && shownB.every((value) => value >= 1001), 'stale A rows never enter B')
    await act(async () => {
      pendingB.shift()()
      await wait(160)
    })
    await scrollTo(wrapB, 500 * 22, 80)
    const row500 = host.querySelector('.ap-grid td[data-row="500"][data-column="0"]')
    assert.equal(row500?.textContent.trim(), '1501', 'B own second page is appended')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  R3-1 loadMore lock is scoped per document and stale settlement cannot release B')
}

// R3-2: unmounting stops in-flight upload/open continuations and later api calls.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-unmount'
  const state = {
    id: sessionId, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/core-unmount.sav', name: 'core-unmount.sav', caseCount: 1, dirty: false,
      variables: [{ name: 'score', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id: sessionId, items: 0 }, revision: 1, lastWriter: null,
  }
  const pendingUpload = []
  const actions = []
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    actions.push(action)
    if (action === 'state' || action === 'active') return answer({ ok: true, state })
    if (action === 'heartbeat') return answer({ ok: true, signal: state.signal })
    if (action === 'rows') return answer({ ok: true, page: { rows: [[7]], total: 1, offset: 0 } })
    if (action === 'upload') {
      return new Promise((resolve) => { pendingUpload.push(() => resolve(answer({ ok: true, state, result: { path: '/tmp/uploaded.sav', name: 'uploaded.sav' } }))) })
    }
    if (action === 'open') return answer({ ok: true, state, result: {} })
    return answer({ ok: true, state, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId, cwd: '/tmp' }, tab: null }))
      await wait(180)
    })
    const file = { name: 'drop.sav', arrayBuffer: async () => new ArrayBuffer(8) }
    const event = new window.Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } })
    await act(async () => {
      host.querySelector('.ap-root').dispatchEvent(event)
      await wait(80)
    })
    assert.equal(pendingUpload.length, 1, 'the drop starts an upload request')
    assert.equal(actions.includes('open'), false, 'open has not started before the upload resolves')
    await act(async () => { root.unmount() })
    await act(async () => {
      pendingUpload.shift()()
      await wait(140)
    })
    assert.equal(actions.filter((action) => action === 'upload').length, 1, 'the upload itself was sent once')
    assert.equal(actions.includes('open'), false, 'unmounting stops the open continuation after the upload resolves')
  } finally {
    try { await act(async () => { root.unmount() }) } catch { /* already unmounted */ }
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  R3-2 an unmounted panel stops in-flight upload continuations')
}

// Observation: switching documents resets the last-write baseline instead of flagging an older revision as foreign.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const docA = 'session-core-baseline-a'
  const docB = 'session-core-baseline-b'
  const makeState = (id, name, variable, revision) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + name, name, caseCount: 1, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision, lastWriter: null,
  })
  const stateA = makeState(docA, 'a.sav', 'score', 5)
  const stateB = makeState(docB, 'b.sav', 'bscore', 1)
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'workspaces') {
      return answer({ ok: true, result: { workspaces: [
        { docId: docA, name: 'a.sav', caseCount: 1, dirty: false },
        { docId: docB, name: 'b.sav', caseCount: 1, dirty: false },
      ] } })
    }
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'rows') return answer({ ok: true, page: { rows: sid === docB ? [[99]] : [[11]], total: 1, offset: 0 } })
    if (action === 'active' || action === 'state') return answer({ ok: true, state: sid === docB ? stateB : stateA })
    return answer({ ok: true, state: sid === docB ? stateB : stateA, result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.main[0].component))
      await wait(300)
    })
    const docTitle = (name) => [...host.querySelectorAll('.ap-doctab-title')].find((node) => node.textContent.includes(name))
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'document A is shown first')
    await act(async () => {
      docTitle('b.sav').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await wait(220)
    })
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'document B loads after the switch')
    assert.equal(host.querySelector('.ap-toast'), null, 'a lower revision in the new document is not reported as a foreign write')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  switching documents resets the last-write baseline without a false notice')
}

// R4-1: opening a new document in the same batch as setDocId records a fresh baseline instead of flagging the old revision.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const sessionId = 'session-core-newdoc-base'
  const makeState = (id, name, variable, revision) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: {
      sourcePath: '/tmp/' + name, name, caseCount: 1, dirty: false,
      variables: [{ name: variable, label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
    },
    items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision, lastWriter: null,
  })
  const stateA = makeState(sessionId, 'a.sav', 'score', 5)
  const opened = []
  window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || ''
    if (action === 'heartbeat') return answer({ ok: true, signal: { id: sid, items: 0 } })
    if (action === 'rows') {
      return answer({ ok: true, page: { rows: sid === sessionId ? [[11]] : [[99]], total: 1, offset: 0 } })
    }
    if (action === 'upload') return answer({ ok: true, state: stateA, result: { path: '/tmp/newdoc.sav', name: 'newdoc.sav' } })
    if (action === 'open') {
      opened.push(sid)
      return answer({ ok: true, state: makeState(sid, 'b.sav', 'bscore', 1) })
    }
    if (action === 'active' || action === 'state') {
      return answer({ ok: true, state: sid === sessionId ? stateA : makeState(sid, 'b.sav', 'bscore', 1) })
    }
    return answer({ ok: true, state: sid === sessionId ? stateA : makeState(sid, 'b.sav', 'bscore', 1), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId, cwd: '/tmp' }, tab: null }))
      await wait(180)
    })
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '11', 'document A is shown first')
    const file = { name: 'newdoc.sav', arrayBuffer: async () => new ArrayBuffer(8) }
    const event = new window.Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } })
    await act(async () => {
      host.querySelector('.ap-root').dispatchEvent(event)
      await wait(260)
    })
    assert.equal(opened.length, 1, 'the dropped file opens a new document')
    assert.ok(opened[0] !== sessionId, 'the new document has its own session id')
    assert.equal(host.querySelector('.ap-grid td[data-row="0"][data-column="0"]')?.textContent.trim(), '99', 'the new document rows are shown')
    assert.ok([...host.querySelectorAll('.ap-grid thead th')].some((node) => node.textContent.includes('bscore')), 'the new document variables are shown')
    assert.equal((host.querySelector('.ap-toast')?.textContent ?? '').includes('数据已被对话里的分析改写'), false, 'a new document with a lower revision is not reported as a foreign write')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  R4-1 opening a new document in the same batch keeps its baseline without a false notice')
}

// F-02 / F-03 / F-06 (left panel): real App drag-drop behaviour. Non-file drags
// are left alone; multi-file drops open one document per file, queue CSV/sheet
// dialogs instead of overwriting them, and report failures alongside successes;
// a visible modal blocks drops until it closes.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const baseId = 'session-drop-left'
  const uploads = []
  const opens = []
  let uploadMode = 'ok'
  let openGate = null
  let openGateName = ''
  const docs = new Map()
  const makeState = (id, dataset) => ({
    id, version: '1.2.3', engine: { source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset, items: [], locale: 'zh', splitBy: [], weightBy: null, filterBy: null, selectIf: null,
    mrSets: [], importNotes: [], history: { undo: 0, redo: 0, undoLabel: null, redoLabel: null },
    settings: { tableStyle: 'three-line', maxRows: 200000 }, tableStyle: 'three-line',
    signal: { id, items: 0 }, revision: 1, lastWriter: null,
  })
  const stateFor = (id) => docs.get(id) ?? makeState(id, null)
  const datasetFor = (name) => ({
    sourcePath: null, name, temporary: true, caseCount: 2, dirty: false,
    variables: [{ name: 'x', label: '', type: 'numeric', width: 8, decimals: 2, measure: 'scale', alignment: 'right', role: 'input', valueLabels: {}, missing: [] }],
  })
  window.fetch = async (url, options) => {
    const parsed = new URL(String(url), 'http://127.0.0.1/')
    const action = parsed.pathname.split('/api/')[1] || ''
    const body = options?.body ? JSON.parse(String(options.body)) : null
    const sid = parsed.searchParams.get('sessionId') || body?.sessionId || baseId
    if (action === 'upload') {
      uploads.push(body)
      if (uploadMode === 'error' || (uploadMode === 'fail-name' && body.name === 'bad.sav')) {
        return { ok: false, status: 500, text: async () => JSON.stringify({ ok: false, error: '磁盘已满' }) }
      }
      return answer({ ok: true, result: { path: `/work/uploads/1234567890-${body.name}`, name: body.name, bytes: 5 } })
    }
    if (action === 'open') {
      opens.push({ sessionId: body.sessionId, path: body.path, options: body.options })
      const name = String(body.path).split('/').pop().replace(/^\d+-/, '')
      if (openGate && name === openGateName) {
        const gate = openGate
        openGate = null
        await gate
      }
      if (uploadMode === 'open-fail' && name === 'broken.sav') {
        return { ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: '无法读取这个文件' }) }
      }
      docs.set(body.sessionId, makeState(body.sessionId, datasetFor(name)))
      return answer({ ok: true, state: docs.get(body.sessionId), result: { kind: 'data', notes: [] } })
    }
    if (action === 'rows') return answer({ ok: true, page: { rows: [], total: 0, offset: 0 } })
    if (action === 'heartbeat') return answer({ ok: true, signal: stateFor(sid).signal })
    if (action === 'state') return answer({ ok: true, state: stateFor(sid) })
    return answer({ ok: true, state: stateFor(sid), result: {} })
  }
  globalThis.fetch = window.fetch
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const makeFile = (name, text = 'hello') => ({
    name,
    async arrayBuffer() { return Uint8Array.from(Buffer.from(text)).buffer },
  })
  const dragEvent = (type, files, types = ['Files']) => {
    const event = new window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files, types, items: [], dropEffect: 'none' } })
    return event
  }
  const panel = () => host.querySelector('.ap-root')
  const openSettings = async (label) => {
    const menu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '设置')
    assert.ok(menu, 'the left panel has a 设置 menu')
    await act(async () => { menu.click(); await wait(20) })
    const item = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === label)
    assert.ok(item, '设置 offers ' + label)
    await act(async () => { item.click(); await wait(40) })
  }
  const closeModal = async () => {
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await wait(40)
    })
    assert.equal(host.querySelector('.ap-modal-mask'), null, 'the dialog closed')
  }
  const clickDialogButton = async (label) => {
    const button = [...host.querySelectorAll('.ap-modal-foot button')].find((node) => node.textContent.trim() === label)
    assert.ok(button, 'dialog button: ' + label)
    await act(async () => { button.click(); await wait(200) })
  }
  try {
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: baseId, cwd: '/tmp' }, tab: null }))
      await wait(160)
    })
    assert.ok(panel(), 'the real left panel mounted')

    // F-02: a text/link drag never arms the overlay or swallows the drop.
    for (const type of ['dragenter', 'dragover']) {
      const event = dragEvent(type, [], ['text/plain'])
      await act(async () => { panel().dispatchEvent(event); await wait(10) })
      assert.equal(event.defaultPrevented, false, `a text ${type} is not prevented`)
      assert.equal(event.cancelBubble, false, `a text ${type} is not stopped`)
      assert.equal(host.querySelector('.ap-drop'), null, `a text ${type} does not arm the overlay`)
    }
    const textDrop = dragEvent('drop', [], ['text/plain'])
    await act(async () => { panel().dispatchEvent(textDrop); await wait(20) })
    assert.equal(textDrop.defaultPrevented, false, 'a text drop is not prevented')
    assert.equal(textDrop.cancelBubble, false, 'a text drop is not stopped')
    assert.equal(uploads.length, 0, 'a text drop uploads nothing')
    assert.equal(host.querySelector('.ap-drop'), null, 'a text drop shows no overlay')
    const linkDrop = dragEvent('drop', [], ['text/uri-list'])
    await act(async () => { panel().dispatchEvent(linkDrop); await wait(10) })
    assert.equal(linkDrop.defaultPrevented, false, 'a link drop is not claimed')
    const idleLeave = new window.Event('dragleave', { bubbles: true, cancelable: true })
    await act(async () => { panel().dispatchEvent(idleLeave); await wait(0) })
    assert.equal(idleLeave.cancelBubble, false, 'dragleave with nothing dragging is left alone')

    // F-02: a real file drag still shows the overlay and uploads; dragleave clears it.
    const enterTwo = dragEvent('dragenter', [makeFile('a.sav'), makeFile('b.sav')])
    await act(async () => { panel().dispatchEvent(enterTwo); await wait(10) })
    assert.ok(host.querySelector('.ap-drop'), 'a file drag shows the drop overlay')
    assert.equal(enterTwo.defaultPrevented, true, 'a file dragenter is claimed')
    const leaveTwo = new window.Event('dragleave', { bubbles: true, cancelable: true })
    Object.defineProperty(leaveTwo, 'dataTransfer', { value: { files: [makeFile('a.sav')], types: ['Files'] } })
    await act(async () => { panel().dispatchEvent(leaveTwo); await wait(10) })
    assert.equal(host.querySelector('.ap-drop'), null, 'leaving the panel clears the overlay')

    // F-03: empty dataset, two .sav dropped at once -> two independent documents.
    const dropTwo = dragEvent('drop', [makeFile('a.sav'), makeFile('b.sav')])
    await act(async () => { panel().dispatchEvent(dropTwo); await wait(220) })
    assert.equal(dropTwo.defaultPrevented, true, 'a file drop is claimed')
    assert.equal(host.querySelector('.ap-drop'), null, 'the overlay clears after the drop')
    assert.equal(uploads.length, 2, 'both files are uploaded')
    assert.equal(opens.length, 2, 'both files are opened')
    assert.equal(opens[0].sessionId, baseId, 'the first file opens in the base document')
    assert.notEqual(opens[1].sessionId, baseId, 'the second file gets its own document id')
    assert.equal(opens[1].sessionId.startsWith(baseId + '~'), true, 'the second document id is namespaced under the base session')
    assert.deepEqual(opens.map((entry) => entry.path), ['/work/uploads/1234567890-a.sav', '/work/uploads/1234567890-b.sav'], 'each file opens its own upload copy')
    assert.equal(host.querySelectorAll('.ap-doctab').length, 2, 'the left panel lists two documents')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /a\.sav.*b\.sav/, 'the summary names both dropped files')

    // F-03: with an existing dataset, two dropped files still become two documents.
    const docsBefore = host.querySelectorAll('.ap-doctab').length
    const opensBefore = opens.length
    const dropMore = dragEvent('drop', [makeFile('c.sav'), makeFile('d.sav')])
    await act(async () => { panel().dispatchEvent(dropMore); await wait(220) })
    assert.equal(opens.length, opensBefore + 2, 'two more files open')
    assert.equal(new Set(opens.slice(opensBefore).map((entry) => entry.sessionId)).size, 2, 'each gets a distinct document id')
    assert.equal(opens.slice(opensBefore).every((entry) => entry.sessionId.startsWith(baseId + '~')), true, 'new documents are namespaced')
    assert.equal(host.querySelectorAll('.ap-doctab').length, docsBefore + 2, 'the existing dataset is kept and two documents added')

    // F-03: two CSV drops queue the import dialogs instead of overwriting each other.
    const uploadsBeforeCsv = uploads.length
    const opensBeforeCsv = opens.length
    const dropCsv = dragEvent('drop', [makeFile('e1.csv'), makeFile('e2.csv')])
    await act(async () => { panel().dispatchEvent(dropCsv); await wait(160) })
    assert.equal(uploads.length, uploadsBeforeCsv + 2, 'both CSV files upload before the dialogs')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 1, 'only one import dialog is shown at a time')
    assert.match(host.querySelector('.ap-modal').textContent, /e1\.csv/, 'the first import dialog belongs to the first file')
    await clickDialogButton('导入')
    assert.equal(opens.length, opensBeforeCsv + 1, 'confirming the first dialog imports the first CSV')
    assert.ok(opens.at(-1).path.endsWith('e1.csv'), 'the first import opens e1.csv')
    assert.equal(opens.at(-1).options?.encoding, 'auto', 'the import options travel with the CSV open')
    assert.equal(opens.at(-1).options?.hasHeader, true, 'the import header choice travels with the CSV open')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 1, 'the second import dialog is now shown')
    assert.match(host.querySelector('.ap-modal').textContent, /e2\.csv/, 'the second import dialog belongs to the second file')
    await clickDialogButton('导入')
    assert.equal(opens.length, opensBeforeCsv + 2, 'confirming the second dialog imports the second CSV')
    assert.ok(opens.at(-1).path.endsWith('e2.csv'), 'the second import opens e2.csv')
    assert.equal(new Set(opens.slice(opensBeforeCsv).map((entry) => entry.sessionId)).size, 2, 'the two CSV imports get separate documents')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 0, 'the import queue is drained')

    // F-03: cancelling a queued import still surfaces the next file.
    const opensBeforeCancel = opens.length
    const dropCancel = dragEvent('drop', [makeFile('f1.csv'), makeFile('f2.csv')])
    await act(async () => { panel().dispatchEvent(dropCancel); await wait(160) })
    assert.match(host.querySelector('.ap-modal').textContent, /f1\.csv/, 'the first queued dialog is f1.csv')
    await clickDialogButton('取消')
    assert.equal(opens.length, opensBeforeCancel, 'cancelling imports nothing')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 1, 'cancelling shows the next queued dialog')
    assert.match(host.querySelector('.ap-modal').textContent, /f2\.csv/, 'the next queued dialog is f2.csv')
    await clickDialogButton('取消')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 0, 'the cancel queue is drained')
    assert.equal(opens.length, opensBeforeCancel, 'no queued CSV was opened after cancelling both')

    // L-05: a dialog the user opens while an import confirm awaits is not overwritten by the queue.
    const opensBeforeOverlap = opens.length
    let releaseImport
    openGate = new Promise((resolve) => { releaseImport = resolve })
    openGateName = 'h1.csv'
    const dropOverlap = dragEvent('drop', [makeFile('h1.csv'), makeFile('h2.csv')])
    await act(async () => { panel().dispatchEvent(dropOverlap); await wait(160) })
    assert.match(host.querySelector('.ap-modal').textContent, /h1\.csv/, 'the first dialog is h1.csv before the confirm')
    const overlapImport = [...host.querySelectorAll('.ap-modal-foot button')].find((node) => node.textContent.trim() === '导入')
    assert.ok(overlapImport, 'the import button exists')
    await act(async () => { overlapImport.click(); await wait(80) })
    assert.equal(opens.length, opensBeforeOverlap + 1, 'the confirm started the first import')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 0, 'the import dialog closed while the open request is pending')
    await openSettings('反馈…')
    assert.match(host.querySelector('.ap-modal')?.textContent ?? '', /诊断信息/, 'the user opened Feedback while the import awaits')
    await act(async () => { releaseImport(); await wait(220) })
    assert.match(host.querySelector('.ap-modal')?.textContent ?? '', /诊断信息/, 'the finished import does not overwrite the user-opened dialog')
    assert.ok(opens.at(-1).path.endsWith('h1.csv'), 'the first import completed in the background')
    assert.equal(opens.length, opensBeforeOverlap + 1, 'the queued second import waits until the user dialog closes')
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await wait(100)
    })
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 1, 'closing the user dialog advances the queued import dialog')
    assert.match(host.querySelector('.ap-modal')?.textContent ?? '', /h2\.csv/, 'the queued dialog belongs to h2.csv')
    await clickDialogButton('导入')
    assert.equal(opens.length, opensBeforeOverlap + 2, 'confirming the queued dialog imports h2.csv')
    assert.ok(opens.at(-1).path.endsWith('h2.csv'), 'the second queued import is not lost')
    assert.equal(host.querySelectorAll('.ap-modal-mask').length, 0, 'the overlapping import queue drained')

    // F-03: a failed upload does not hide later files or overwrite the error.
    uploadMode = 'fail-name'
    const uploadsBeforeFail = uploads.length
    const opensBeforeFail = opens.length
    const partialDrop = dragEvent('drop', [makeFile('bad.sav'), makeFile('good.sav')])
    await act(async () => { panel().dispatchEvent(partialDrop); await wait(220) })
    assert.equal(uploads.length, uploadsBeforeFail + 2, 'every dropped file is attempted')
    assert.equal(opens.length, opensBeforeFail + 1, 'the later file still opens after the failure')
    assert.ok(opens.at(-1).path.endsWith('good.sav'), 'the successful file is good.sav')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /bad\.sav/, 'the error names the failed file')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /磁盘已满/, 'the error carries the host message')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /good\.sav/, 'the success is still shown')
    uploadMode = 'open-fail'
    const uploadsBeforeOpenFail = uploads.length
    const opensBeforeOpenFail = opens.length
    const openFailDrop = dragEvent('drop', [makeFile('broken.sav'), makeFile('fine.sav')])
    await act(async () => { panel().dispatchEvent(openFailDrop); await wait(220) })
    assert.equal(uploads.length, uploadsBeforeOpenFail + 2, 'both files upload')
    assert.equal(opens.length, opensBeforeOpenFail + 2, 'both open attempts are recorded')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /已上传但未能打开/, 'an upload that cannot be opened is reported')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /broken\.sav/, 'the unopened file is named')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /fine\.sav/, 'the opened file is named too')
    uploadMode = 'ok'

    // F-03: three files in one drop all open even though each one switches the active document.
    const uploadsBeforeTriple = uploads.length
    const opensBeforeTriple = opens.length
    const docsBeforeTriple = host.querySelectorAll('.ap-doctab').length
    const tripleDrop = dragEvent('drop', [makeFile('g1.sav'), makeFile('g2.sav'), makeFile('g3.sav')])
    await act(async () => { panel().dispatchEvent(tripleDrop); await wait(320) })
    assert.equal(uploads.length, uploadsBeforeTriple + 3, 'all three files upload')
    assert.equal(opens.length, opensBeforeTriple + 3, 'a batch drop does not abort after switching to its own new document')
    assert.equal(new Set(opens.slice(opensBeforeTriple).map((entry) => entry.sessionId)).size, 3, 'all three open into distinct documents')
    assert.equal(host.querySelectorAll('.ap-doctab').length, docsBeforeTriple + 3, 'all three documents are listed')

    // F-06 (left panel): a visible dialog blocks file drops on its mask until closed.
    await openSettings('反馈…')
    const mask = host.querySelector('.ap-modal-mask')
    assert.ok(mask, 'the feedback dialog is open in the left panel')
    const uploadsAtModal = uploads.length
    const opensAtModal = opens.length
    const modalEnter = dragEvent('dragenter', [makeFile('behind.sav')])
    await act(async () => { mask.dispatchEvent(modalEnter); await wait(20) })
    assert.equal(modalEnter.defaultPrevented, false, 'a file drag over a visible modal is not claimed by the panel')
    assert.equal(host.querySelector('.ap-drop'), null, 'the modal does not arm the panel overlay')
    const modalDrop = dragEvent('drop', [makeFile('behind.sav')])
    await act(async () => { mask.dispatchEvent(modalDrop); await wait(60) })
    assert.equal(modalDrop.defaultPrevented, false, 'a file drop on a visible modal is left to the host guard')
    assert.equal(uploads.length, uploadsAtModal, 'a visible modal blocks the left-panel upload')
    assert.equal(opens.length, opensAtModal, 'a visible modal opens no document')
    await closeModal()
    const afterModalDrop = dragEvent('drop', [makeFile('recovered-left.sav')])
    await act(async () => { panel().dispatchEvent(afterModalDrop); await wait(220) })
    assert.equal(afterModalDrop.defaultPrevented, true, 'the drop is claimed again after closing the dialog')
    assert.equal(uploads.length, uploadsAtModal + 1, 'the drop uploads after closing the dialog')
    assert.equal(opens.length, opensAtModal + 1, 'the drop opens after closing the dialog')
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    window.document.querySelectorAll('.ap-drop-toast').forEach((node) => node.remove())
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  F-02/F-03/F-06 left panel drag-drop: non-file drags ignored, multi-file targets and CSV dialog queue, failure summary, modal block')
}

// F-07 / F-08: Feedback/About show the real dataDir from api/state, and the
// clipboard fallback reports failure when execCommand('copy') returns false.
{
  const wait = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
  const savedWindowFetch = window.fetch
  const savedGlobalFetch = globalThis.fetch
  const answer = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
  const customDir = '/tmp/custom-home/analytics'
  const state = {
    id: 'session-dir', version: '1.2.3',
    engine: { version: '2.1.3', source: 'bundled', bin: '/tmp/pspp', bundled: true },
    dataset: null, items: [], importNotes: [], log: [], mrSets: [], splitBy: [],
    history: { undo: 0, redo: 0 }, tableStyle: 'three-line', maxRows: null, maxExportRows: null,
    locale: 'zh', signal: { id: 'session-dir', items: 0 },
  }
  let stateDataDir = customDir
  window.fetch = async (url) => {
    const target = String(url)
    if (target.includes('api/state')) {
      return answer({ ok: true, ...(stateDataDir !== undefined ? { dataDir: stateDataDir } : {}), state })
    }
    if (target.includes('api/heartbeat')) return answer({ ok: true, signal: state.signal })
    return answer({ ok: true, state })
  }
  globalThis.fetch = window.fetch
  const savedClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
  const savedExecCommand = Object.getOwnPropertyDescriptor(window.document, 'execCommand')
  const savedPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  const host = window.document.createElement('div')
  window.document.body.appendChild(host)
  const root = createRoot(host)
  const openSettings = async (label) => {
    const menu = [...host.querySelectorAll('.ap-menu-button')].find((node) => node.textContent.trim() === '设置')
    assert.ok(menu, 'the panel has a 设置 menu')
    await act(async () => { menu.click(); await wait(20) })
    const item = [...host.querySelectorAll('.ap-menu-pop button')].find((node) => node.textContent.trim() === label)
    assert.ok(item, '设置 offers ' + label)
    await act(async () => { item.click(); await wait(40) })
  }
  const closeModal = async () => {
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await wait(40)
    })
    assert.equal(host.querySelector('.ap-modal-mask'), null, 'the dialog closed')
  }
  try {
    assert.equal(hooks.stateOf({ ok: true, dataDir: customDir, state: { id: 's' } }).dataDir, customDir, 'stateOf keeps the server dataDir')
    assert.equal(hooks.stateOf({ ok: true, state: { id: 's' } }).dataDir, undefined, 'stateOf without dataDir leaves it absent')
    await act(async () => {
      root.render(React.createElement(registered.tabs[0].component, { ...props, scope: { sessionId: 'session-dir', cwd: '/tmp' }, tab: null }))
      await wait(160)
    })
    await openSettings('反馈…')
    assert.match(host.querySelector('.ap-feedback-diag')?.textContent ?? '', /数据目录：\/tmp\/custom-home\/analytics/, 'feedback diagnostics show the server dataDir')
    await closeModal()
    await openSettings('关于本插件…')
    assert.match(host.querySelector('.ap-about')?.textContent ?? '', /数据目录：\/tmp\/custom-home\/analytics/, 'about shows the server dataDir')
    await closeModal()

    await openSettings('反馈…')
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined })
    let execResult = false
    const execCalls = []
    const textareaCounts = []
    Object.defineProperty(window.document, 'execCommand', {
      configurable: true,
      value: (command) => {
        execCalls.push(command)
        textareaCounts.push(window.document.querySelectorAll('textarea').length)
        return execResult
      },
    })
    const copyDiag = [...host.querySelectorAll('button')].find((node) => node.textContent.trim() === '复制诊断信息')
    assert.ok(copyDiag, 'the feedback dialog has 复制诊断信息')
    const textareasBefore = window.document.querySelectorAll('textarea').length
    assert.equal(textareasBefore, 0, 'the feedback dialog holds no textarea before copying')
    await act(async () => { copyDiag.click(); await wait(30) })
    assert.deepEqual(execCalls, ['copy'], 'the fallback calls execCommand(copy)')
    assert.equal(textareaCounts[0], 1, 'the fallback textarea exists while copying')
    assert.equal(window.document.querySelectorAll('textarea').length, 0, 'the fallback textarea is removed after failure')
    assert.match(host.querySelector('.ap-toast')?.textContent ?? '', /复制失败：浏览器拒绝了复制/, 'a refused copy reports failure')
    assert.equal((host.querySelector('.ap-toast')?.textContent ?? '').includes('已复制到剪贴板'), false, 'a refused copy is not reported as success')
    execResult = true
    await act(async () => { copyDiag.click(); await wait(30) })
    assert.equal(execCalls.length, 2, 'the fallback tries again')
    assert.equal(textareaCounts[1], 1, 'the fallback textarea exists while copying successfully')
    assert.equal(window.document.querySelectorAll('textarea').length, 0, 'the fallback textarea is removed after success')
    assert.equal(host.querySelector('.ap-toast')?.textContent, '已复制到剪贴板', 'a successful fallback says it copied')
    await closeModal()
  } finally {
    if (savedExecCommand) Object.defineProperty(window.document, 'execCommand', savedExecCommand)
    else delete window.document.execCommand
    if (savedClipboard) Object.defineProperty(window.navigator, 'clipboard', savedClipboard)
    else delete window.navigator.clipboard
    if (savedPlatform) Object.defineProperty(window.navigator, 'platform', savedPlatform)
    else delete window.navigator.platform
    await act(async () => { root.unmount() })
    host.remove()
    window.fetch = savedWindowFetch
    globalThis.fetch = savedGlobalFetch
  }
  console.log('ok  F-07/F-08 real dataDir in Feedback/About and execCommand copy fallback success/failure')
}

// CSS and dictionary guards for the fixes jsdom cannot compute (color-mix,
// media widths): the tokens exist, hard-coded light error colours are gone and
// the narrow-panel min-widths are removed.
assert.match(clientSource, /--ap-field:\s*var\(--ap-panel\)/)
assert.match(clientSource, /--ap-border:\s*var\(--ap-line-2\)/)
assert.match(clientSource, /\.ap-error\s*\{\s*color:var\(--ap-danger\)/)
assert.match(clientSource, /\.ap-btn\s*\{/)
assert.match(clientSource, /\.ap-link:focus-visible\s*\{[^}]*outline/)
assert.match(clientSource, /\.ap-textarea\s*\{/)
assert.match(clientSource, /\.ap-settings-ok\s*\{\s*color:\s*var\(--ap-ok\)/)
assert.doesNotMatch(clientSource, /#e0b4b4|#fdf3f3/, 'the settings problem box no longer hard-codes light colours')
assert.doesNotMatch(clientSource, /min-width:\s*420px/, 'the finder no longer overflows a 380px sidebar')
assert.doesNotMatch(clientSource, /min-width:\s*520px/, 'the sentence dialog no longer overflows a 380px sidebar')
assert.match(clientSource, /notify\(tr\('已粘贴/, 'the paste notice goes through notify')
assert.doesNotMatch(clientSource, /window\.setTimeout\(\(\) => setToast\(null\), 2500\)/, 'the paste branch no longer keeps its own toast timer')
assert.doesNotMatch(clientSource, /FILTER BY OFF/, 'the UI never suggests FILTER BY OFF, which the host reads as a variable named OFF')

const enStrings = JSON.parse(readFileSync(join(root, 'locale/en.json'), 'utf8')).strings
const oldTruncatedNotice = '数据视图按「数据视图最多载入个案数」只载入了前 {0} 例（设置 → 统计分析 可改）。分析、保存与导出仍在完整数据上跑。'
const newTruncatedNotice = '数据视图按「数据视图最多载入个案数」只载入了前 {0} 例（设置 → 选项… 可改）。分析、保存与导出仍在完整数据上跑。'
assert.equal(typeof enStrings[oldTruncatedNotice], 'undefined', 'the stale settings-page notice is gone from the dictionary')
assert.equal(/内置 PSPP 引擎 \+ SPSS 风格工作台/.test(clientSource), false, 'the settings about item no longer shows a one-line toast')
assert.equal(typeof enStrings['内置 PSPP 引擎 + SPSS 风格工作台；统计过程由 PSPP 执行。'], 'undefined', 'the old about toast string is gone from the dictionary')
assert.match(enStrings[newTruncatedNotice], /Settings → Options…/, 'the english notice names the real menu item')
for (const key of ['操作', '运行中…', '让 agent 跑', '查找过程（按菜单路径搜索）', '右键', '表标题', '控制图', '筛选个案', '搜索变量']) {
  assert.equal(typeof enStrings[key], 'string', 'the english dictionary has: ' + key)
}
assert.equal(/[\u4e00-\u9fff]/.test(enStrings['最多画几类（0 = 全部，其余并成「其他」）']), false, 'the pareto option is fully english')
console.log('ok  CSS tokens, narrow-panel widths, toast routing and missing english entries are guarded')
