// Polling signature and table provenance: the panel polls a heartbeat while it
// is open, so the signal has to move for every change the panel would draw and
// stay put when nothing happened, and every table has to say which data it came
// from.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveEngine } from '../lib/engine.js'
import { buildAnalysis } from '../lib/tools.js'
import { SettingsStore } from '../lib/settings.js'
import { Workspace, WorkspaceRegistry } from '../lib/workspace.js'
import { createHandler } from '../lib/routes.js'

let checks = 0
const pending = []
const check = (name, fn) => {
  const run = (async () => {
    try {
      await fn()
      checks += 1
      console.log(`ok   ${name}`)
    } catch (error) {
      console.error(`FAIL ${name}: ${error.message}`)
      process.exitCode = 1
    }
  })()
  pending.push(run)
  return run
}

const root = await mkdtemp(join(tmpdir(), 'ap-poll-'))
const engine = resolveEngine()
const workspace = new Workspace({ id: 'poll', engine, root, config: { timeoutMs: 60000 } })
await workspace.init()
await workspace.createDataset({
  variables: [
    { name: 'age', type: 'numeric', label: '年龄' },
    { name: 'score', type: 'numeric', label: '得分' },
  ],
})
workspace.appendCase({ age: 23, score: 78.5 })
workspace.appendCase({ age: 31, score: 88 })

const signature = () => JSON.stringify(workspace.signature())

check('the signature stays still while nothing happens', () => {
  const first = workspace.signature()
  const second = workspace.signature()
  assert.equal(JSON.stringify(first), JSON.stringify(second))
})

check('the signature carries no matrices and no dictionary', () => {
  const signal = workspace.signature()
  assert.equal(signal.items, 0)
  assert.equal(JSON.stringify(signal).includes('matrix'), false)
  // A dictionary is what made the old poll expensive; only a digest travels.
  assert.equal(typeof signal.dataset.vars, 'string')
  assert.ok(JSON.stringify(signal).length < 1200, `signature is ${JSON.stringify(signal).length} bytes`)
})

check('the signature moves when a cell changes', async () => {
  const before = signature()
  await workspace.setCell(0, 'score', 90)
  assert.notEqual(signature(), before)
})

check('the signature moves when a variable label changes', async () => {
  const before = signature()
  await workspace.updateVariable('score', { label: '总分' })
  assert.notEqual(signature(), before)
})

check('the signature moves when an output item appears', async () => {
  const before = signature()
  workspace.appendItems([{ kind: 'table', title: 'x', table: { caption: 'x', matrix: [] } }])
  assert.notEqual(signature(), before)
})

check('the signature moves when a transform is switched on', async () => {
  const before = signature()
  workspace.splitBy = ['age']
  assert.notEqual(signature(), before)
  workspace.splitBy = null
})

check('every item is stamped with the dataset it came from', () => {
  const [item] = workspace.appendItems([{ kind: 'table', title: 'y', table: { caption: 'y', matrix: [] } }])
  assert.equal(item.provenance.sessionId, 'poll')
  assert.equal(item.provenance.caseCount, 2)
  assert.equal(item.provenance.openedAt, workspace.dataset.openedAt ?? null)
  // A dataset created in the panel has no file on disk; the stamp must say so
  // rather than invent a path.
  assert.equal(item.provenance.sourcePath, null)
})

check('the state carries the signature of the moment it was built', () => {
  const state = workspace.state()
  assert.equal(JSON.stringify(state.signal), JSON.stringify(workspace.signature()))
  assert.deepEqual(state.importNotes, [])
})

// The HTTP half: the heartbeat must not ship the output matrices that made the
// old one-second poll expensive, and must answer 200 with a signal.
const registry = new WorkspaceRegistry({ root: join(root, 'http'), config: {}, engine })
const handler = createHandler({ registry, connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }, config: {} })

class Res {
  constructor() { this.code = 0; this.headers = {}; this.chunks = [] }
  writeHead(code, headers) { this.code = code; Object.assign(this.headers, headers ?? {}) }
  write(chunk) { this.chunks.push(Buffer.from(chunk)) }
  end(chunk) { if (chunk) this.write(chunk) }
  get body() { return Buffer.concat(this.chunks) }
  get text() { return this.body.toString('utf8') }
}

const call = async (method, url, body) => {
  const payload = body ? JSON.stringify(body) : null
  const req = {
    method,
    url,
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', 'content-length': payload ? String(Buffer.byteLength(payload)) : '0' },
    [Symbol.asyncIterator]: async function* () { if (payload) yield Buffer.from(payload) },
    on() {}, once() {}, removeListener() {},
  }
  const res = new Res()
  await handler(req, res)
  return { code: res.code, text: res.text, json: () => JSON.parse(res.text) }
}

await check('api/heartbeat answers with only the signal', async () => {
  const created = await call('POST', '/analytics/api/new', {
    sessionId: 'http-poll',
    cwd: root,
    variables: [{ name: 'age', type: 'numeric', label: '年龄' }],
  })
  assert.equal(created.code, 200)
  const beat = await call('GET', '/analytics/api/heartbeat?sessionId=http-poll')
  assert.equal(beat.code, 200)
  const body = beat.json()
  assert.equal(body.ok, true)
  assert.equal(body.items, undefined)
  assert.equal(body.state, undefined)
  assert.equal(typeof body.signal.dataset.vars, 'string')
  // The full state does carry the items — the panel needs them — so the
  // heartbeat is the only endpoint small enough to poll.
  const full = await call('GET', '/analytics/api/state?sessionId=http-poll')
  assert.equal(full.json().state.items.length, 0)
  assert.equal(typeof full.json().state.signal, 'object')
})

await check('a client mutation makes the next heartbeat differ', async () => {
  const before = (await call('GET', '/analytics/api/heartbeat?sessionId=http-poll')).json().signal
  const edited = await call('POST', '/analytics/api/case', { sessionId: 'http-poll', values: { age: 40 } })
  assert.equal(edited.code, 200)
  const after = (await call('GET', '/analytics/api/heartbeat?sessionId=http-poll')).json().signal
  assert.notEqual(JSON.stringify(before), JSON.stringify(after))
  assert.equal(after.dataset.caseCount, 1)
})

await check('the import notes travel to the panel', async () => {
  const registry2 = new WorkspaceRegistry({ root: join(root, 'http2'), config: {}, engine })
  const handler2 = createHandler({ registry: registry2, connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }, config: {} })
  const get2 = async (url) => {
    const req = {
      method: 'GET',
      url,
      headers: { host: '127.0.0.1:3080' },
      [Symbol.asyncIterator]: async function* () {},
      on() {}, once() {}, removeListener() {},
    }
    const res = new Res()
    await handler2(req, res)
    return { code: res.code, json: () => JSON.parse(res.text) }
  }
  const post = async (url, body) => {
    const payload = JSON.stringify(body)
    const req = {
      method: 'POST',
      url,
      headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(payload) },
      on() {}, once() {}, removeListener() {},
    }
    const res = new Res()
    await handler2(req, res)
    return { code: res.code, json: () => JSON.parse(res.text) }
  }
  const csvPath = join(root, '中文表头.csv')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(csvPath, '年龄,性别\n23,男\n31,女\n', 'utf8')
  const opened = await post('/analytics/api/open', { sessionId: 'http-poll2', cwd: root, path: csvPath })
  assert.equal(opened.code, 200)
  const state = await get2('/analytics/api/state?sessionId=http-poll2')
  const notes = state.json().state.importNotes
  assert.ok(Array.isArray(notes) && notes.length === 2, `expected two rename notes, got ${JSON.stringify(notes)}`)
  assert.ok(notes.every((note) => /原表头保留为标签/.test(note)))
})

await check('a run response carries the same stamps the state does', async () => {
  // api/run used to hand back the items it built *before* appendItems stamped
  // them, so the panel had a provenance line and the tool response did not.
  const ran = await call('POST', '/analytics/api/run', { sessionId: 'http-poll', syntax: 'FREQUENCIES /VARIABLES=age.' })
  assert.equal(ran.code, 200)
  const items = ran.json().result.items
  assert.ok(items.length > 0)
  for (const item of items) {
    assert.equal(item.provenance.sessionId, 'http-poll')
    assert.equal(item.provenance.caseCount, 1)
  }
})

await check('a chart item is stamped too', async () => {
  const chart = await call('POST', '/analytics/api/chart', { sessionId: 'http-poll', kind: 'bar', variable: 'age' })
  assert.equal(chart.code, 200)
  assert.equal(chart.json().result.item.provenance.sessionId, 'http-poll')
})

await check('a background save failure is visible and clears after a retry', async () => {
  const ws = new Workspace({ id: 'save-error', engine, root: join(root, 'save-error'), config: { timeoutMs: 60000 } })
  await ws.init()
  await ws.createDataset({ variables: [{ name: 'x', type: 'numeric' }] })
  ws.appendCase({ x: 1 })
  const logged = []
  const originalError = console.error
  console.error = (...args) => { logged.push(args.join(' ')) }
  try {
    const outputsFile = join(ws.dir, 'outputs.json')
    await rm(outputsFile, { force: true })
    await mkdir(outputsFile, { recursive: true })
    await ws.scheduleOutputsSave()
    assert.equal(ws.state().lastSaveError?.where, 'outputs')
    assert.equal(ws.signature().lastSaveError?.where, 'outputs')
    assert.ok(logged.some((line) => line.includes('(outputs)') && line.includes('outputs.json')), logged.join('\n'))
    await rm(outputsFile, { recursive: true, force: true })
    await ws.scheduleOutputsSave()
    assert.equal(ws.state().lastSaveError, null)
    const datasetFile = join(ws.dir, 'dataset.json')
    await rm(datasetFile, { force: true, recursive: true })
    await mkdir(datasetFile, { recursive: true })
    await ws.rememberDataset({ bumpRevision: false })
    assert.equal(ws.state().lastSaveError?.where, 'dataset')
    assert.ok(String(ws.state().lastSaveError?.message ?? '').length > 0)
    assert.ok(logged.some((line) => line.includes('(dataset)') && line.includes('dataset.json')), logged.join('\n'))
    await rm(datasetFile, { recursive: true, force: true })
    await ws.rememberDataset({ bumpRevision: false })
    assert.equal(ws.state().lastSaveError, null)
  } finally {
    console.error = originalError
  }
})

await check('large arrays no longer overflow argument lists', async () => {
  const ws = new Workspace({ id: 'large-arrays', engine, root: join(root, 'large-arrays'), config: { timeoutMs: 60000 } })
  await ws.init()
  await ws.createDataset({ variables: [{ name: 'x', type: 'numeric' }] })
  const count = 150000
  const appended = ws.appendCases(Array.from({ length: count }, (_, index) => [index]))
  assert.equal(appended.cases, count)
  const pasted = ws.setCells(Array.from({ length: count }, (_, index) => ({ row: index, variable: 'x', value: index })), { extend: true })
  assert.equal(pasted.updated, count)
  assert.equal(ws.dataset.rows.length, count)
  const newest = ws.lastRunItems(Array.from({ length: count }, (_, index) => ({ kind: 'table', batchId: index + 1, runId: index + 1 })))
  assert.equal(newest.length, 1)
  assert.equal(newest[0].batchId, count)
  const codes = Array.from({ length: count }, (_, index) => String(index + 1))
  for (const procedure of ['npar_kruskal', 'npar_median']) {
    const syntax = buildAnalysis(procedure, { variable: 'x', by: 'g', groupValues: codes })
    assert.match(syntax, /\(1 150000\)/)
  }
})

await check('opening, creating, or closing a dataset forgets the previous session state', async () => {
  const ws = new Workspace({ id: 'reset', engine, root: join(root, 'session-reset'), config: { timeoutMs: 60000 } })
  await ws.init()
  await ws.createDataset({ variables: [{ name: 'x', type: 'numeric' }] })
  ws.appendCase({ x: 1 })
  await ws.runSyntax('DESCRIPTIVES VARIABLES=x.')
  assert.ok(ws.lastScript)
  ws.lastSaveError = { at: 1, where: 'outputs', file: 'outputs.json', message: 'stale save failure' }
  const resetSignature = JSON.stringify(ws.signature())
  ws.resetSessionState()
  assert.equal(ws.lastSaveError, null)
  assert.equal(ws.signature().lastSaveError, null)
  assert.notEqual(JSON.stringify(ws.signature()), resetSignature)
  ws.splitBy = ['x']
  ws.weightBy = 'x'
  ws.filterBy = 'x > 0'
  ws.selectIf = 'SELECT IF (x > 0).'
  ws.lastSaveError = { at: 1, where: 'outputs', file: 'outputs.json', message: 'stale save failure' }
  const openSignature = JSON.stringify(ws.signature())
  const nextCsv = join(root, 'session-reset-next.csv')
  await writeFile(nextCsv, 'y,z\n1,2\n3,4\n', 'utf8')
  await ws.open(nextCsv)
  assert.equal(ws.lastSaveError, null)
  assert.equal(ws.state().lastSaveError, null)
  assert.equal(ws.signature().lastSaveError, null)
  assert.notEqual(JSON.stringify(ws.signature()), openSignature)
  assert.deepEqual(ws.splitBy, [])
  assert.equal(ws.weightBy, null)
  assert.equal(ws.filterBy, null)
  assert.equal(ws.selectIf, null)
  assert.equal(ws.lastScript, null)
  assert.equal(ws.lastRunId, null)
  await assert.rejects(() => ws.exportDocument(join(root, 'reset-doc.pdf')), /还没有可导出的输出/)
  ws.lastScript = 'DESCRIPTIVES VARIABLES=y.'
  ws.lastRunId = 1
  ws.splitBy = ['y']
  ws.weightBy = 'y'
  ws.filterBy = 'y > 0'
  ws.selectIf = 'SELECT IF (y > 0).'
  ws.lastSaveError = { at: 1, where: 'dataset', file: 'dataset.json', message: 'stale save failure' }
  await ws.createDataset({ variables: [{ name: 'q', type: 'numeric' }] })
  assert.equal(ws.lastSaveError, null)
  assert.equal(ws.state().lastSaveError, null)
  assert.equal(ws.signature().lastSaveError, null)
  assert.deepEqual(ws.splitBy, [])
  assert.equal(ws.weightBy, null)
  assert.equal(ws.filterBy, null)
  assert.equal(ws.selectIf, null)
  assert.equal(ws.lastScript, null)
  assert.equal(ws.lastRunId, null)
  ws.lastScript = 'DESCRIPTIVES VARIABLES=q.'
  ws.lastRunId = 2
  ws.splitBy = ['q']
  ws.weightBy = 'q'
  ws.filterBy = 'q > 0'
  ws.selectIf = 'SELECT IF (q > 0).'
  ws.lastSaveError = { at: 1, where: 'outputs', file: 'outputs.json', message: 'stale save failure' }
  const closeSignature = JSON.stringify(ws.signature())
  await ws.close()
  assert.equal(ws.dataset, null)
  assert.equal(ws.lastSaveError, null)
  assert.equal(ws.state().lastSaveError, null)
  assert.equal(ws.signature().lastSaveError, null)
  assert.notEqual(JSON.stringify(ws.signature()), closeSignature)
  assert.deepEqual(ws.splitBy, [])
  assert.equal(ws.weightBy, null)
  assert.equal(ws.filterBy, null)
  assert.equal(ws.selectIf, null)
  assert.equal(ws.lastScript, null)
  assert.equal(ws.lastRunId, null)
})

await check('a repro bundle records the live settings', async () => {
  const store = new SettingsStore(join(root, 'repro-live-settings'), { registerTools: false })
  store.update({ tableStyle: 'grid', safer: true })
  const ws = new Workspace({ id: 'repro-settings', engine, root: join(root, 'repro-live-workspace'), config: {}, settingsStore: store })
  await ws.init()
  await ws.createDataset({ variables: [{ name: 'x', type: 'numeric' }] })
  ws.appendCase({ x: 1 })
  const target = join(root, 'repro-bundle-out')
  await ws.reproBundle({ path: target })
  const manifest = JSON.parse(await readFile(join(target, 'dataset.json'), 'utf8'))
  assert.equal(manifest.settings.tableStyle, 'grid')
  assert.equal(manifest.settings.safer, true)
})

await Promise.all(pending)
console.log(`\n${checks} checks passed${process.exitCode ? ' (with failures)' : ''}`)
