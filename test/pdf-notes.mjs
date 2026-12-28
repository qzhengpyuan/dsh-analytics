// A table note has to reach the PDF, not just the script that produced it.
//
// The PDF path replays the analysis with an appended ECHO so PSPP prints the
// notes itself; nothing in JavaScript verifies the result, which is why this
// check reads the PDF back. It needs a PSPP engine and poppler's pdftotext, so
// it runs where both exist (the CI job installs poppler and downloads the
// engine) and skips with a loud line anywhere else.
// DSH_ANALYTICS_REQUIRE_PDFTOTEXT=1 turns a missing dependency into a failure.
import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import assert from 'node:assert'

import { resolveEngine } from '../lib/engine.js'
import { Workspace } from '../lib/workspace.js'

const run = promisify(execFile)

async function hasPdftotext() {
  try {
    await run('pdftotext', ['-v'])
    return true
  } catch {
    return false
  }
}

const requirePdftotext = process.env.DSH_ANALYTICS_REQUIRE_PDFTOTEXT === '1'
const skipMissing = (why) => {
  if (requirePdftotext) {
    console.error(`FAIL pdf-notes: ${why}（DSH_ANALYTICS_REQUIRE_PDFTOTEXT=1 要求依赖齐备）`)
    process.exit(1)
  }
  console.log(`skip pdf-notes: ${why}`)
  process.exit(0)
}

export function engineIsMissing(engine) {
  return !engine || engine.source === 'missing' || !engine.bin
}

if (process.env.PDF_NOTES_SKIP_MOCK !== '1') {
  const selfUrl = new URL(import.meta.url)
  const source = await readFile(fileURLToPath(selfUrl), 'utf8')
  const mocked = source
    .replace(
      "import { resolveEngine } from '../lib/engine.js'",
      "const resolveEngine = () => ({ source: 'missing', platform: 'mock', bin: null, lib: null, share: null, home: null, tools: {} })",
    )
    .replace("from '../lib/workspace.js'", `from '${new URL('../lib/workspace.js', selfUrl).href}'`)
  assert.equal(engineIsMissing({ source: 'missing', bin: null }), true)
  assert.equal(engineIsMissing({ source: 'bundled', bin: '/pspp' }), false)
  assert.equal(engineIsMissing({ source: 'bundled', bin: null }), true)
  const dir = await mkdtemp(join(tmpdir(), 'ap-pdf-notes-skip-'))
  try {
    const modulePath = join(dir, 'pdf-notes-missing.mjs')
    await writeFile(modulePath, mocked)
    const env = { ...process.env, PDF_NOTES_SKIP_MOCK: '1' }
    delete env.DSH_ANALYTICS_REQUIRE_PDFTOTEXT
    const skipped = spawnSync(process.execPath, [modulePath], { encoding: 'utf8', env })
    assert.equal(skipped.status, 0, `${skipped.stdout}\n${skipped.stderr}`)
    assert.match(skipped.stdout, /skip pdf-notes: no PSPP engine/)
    const required = spawnSync(process.execPath, [modulePath], {
      encoding: 'utf8',
      env: { ...env, DSH_ANALYTICS_REQUIRE_PDFTOTEXT: '1' },
    })
    assert.notEqual(required.status, 0, 'REQUIRE_PDFTOTEXT must turn a missing engine into a failure')
    assert.match(required.stderr, /FAIL pdf-notes: no PSPP engine/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  console.log('ok  the missing-engine skip branch is reachable and honors REQUIRE_PDFTOTEXT')
}

let engine
try {
  engine = resolveEngine()
} catch (error) {
  skipMissing(`no PSPP engine (${error.message})`)
}
if (engineIsMissing(engine)) {
  skipMissing(`no PSPP engine${engine?.hint ? `（${engine.hint}）` : ''}`)
}

if (!(await hasPdftotext())) {
  skipMissing('pdftotext is not installed (apt-get install poppler-utils)')
}

const root = await mkdtemp(join(tmpdir(), 'ap-pdf-notes-'))
try {
  const workspace = new Workspace({ id: 'pdf-notes', engine, root, config: { timeoutMs: 120000 } })
  await workspace.init()

  // Six cases where the outcome is predicted perfectly: logistic reports a huge
  // standard error, and annotateSeparation attaches the table note.
  // The cases go in through `createDataset`: assigning `dataset.rows` by hand
  // leaves `dirty` false, so the working file keeps the empty dictionary and
  // the analysis then fails with "the active dataset has not been defined".
  await workspace.createDataset({
    variables: [
      { name: 'y', type: 'numeric', width: 8, decimals: 2 },
      { name: 'score', type: 'numeric', width: 8, decimals: 2 },
    ],
    rows: [[0, 10], [0, 11], [0, 12], [1, 90], [1, 91], [1, 92]],
  })
  await workspace.save(join(root, 'data.sav'))

  const analysis = await workspace.runSyntax('LOGISTIC REGRESSION y WITH score /PRINT=CI(95) SUMMARY.')
  const noted = analysis.items.filter((item) => Array.isArray(item.notes) && item.notes.some((note) => note.includes('分离')))
  assert.ok(noted.length > 0, 'the separation note is attached to the coefficient table')

  const pdf = join(root, 'notes.pdf')
  await workspace.exportDocument(pdf, 'pdf')
  const text = (await run('pdftotext', [pdf, '-'])).stdout
  assert.match(text, /注：/, 'the note survives into the PDF')
  assert.match(text, /Firth/, 'the note keeps its advice')
  assert.match(text, /分离/, 'the note names the reason')

  console.log(`ok  the table note reaches the PDF (${text.length} chars of text)`)
} finally {
  await rm(root, { recursive: true, force: true })
}
