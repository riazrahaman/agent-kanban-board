// The task sheet is a modal dialog: Escape, focus in and back out, inert page.
// The Escape decision runs for real against fakes; the React wiring is checked
// in the source, like the other sheet tests (no DOM in this suite).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const LIB = dirname(fileURLToPath(import.meta.url))
const read = (...p) => readFileSync(join(LIB, '..', ...p), 'utf8')
const sheet = read('components', 'TaskSheet.tsx')
const app = read('App.tsx')
const hook = read('lib', 'useModalDialog.ts')

const bundle = await build({
  entryPoints: [join(LIB, 'useModalDialog.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [{
    name: 'stub-react',
    setup(b) {
      b.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }))
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const useEffect = () => {}, useLayoutEffect = () => {}, useRef = () => ({})',
      }))
    },
  }],
})
const { escapeCloses } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)

const dialog = (inert = false) => ({ closest: () => (inert ? {} : null) })
const docWith = (...dialogs) => ({ querySelectorAll: () => dialogs })
const key = (over = {}) => ({ key: 'Escape', defaultPrevented: false, isComposing: false, ...over })

test('Escape closes the sheet, but not when something else owns the key press', () => {
  const panel = dialog()
  assert.equal(escapeCloses(key(), panel, docWith(panel)), true)
  assert.equal(escapeCloses(key({ key: 'Enter' }), panel, docWith(panel)), false)
  assert.equal(escapeCloses(key({ defaultPrevented: true }), panel, docWith(panel)), false, 'already handled')
  assert.equal(escapeCloses(key({ isComposing: true }), panel, docWith(panel)), false, 'cancels an IME composition')
})

test('Escape goes to the topmost open dialog; closed and covered (inert) ones do not count', () => {
  const panel = dialog()
  assert.equal(escapeCloses(key(), panel, docWith(panel, dialog())), false, 'another dialog is open on top')
  assert.equal(escapeCloses(key(), panel, docWith(dialog(true), panel, dialog(true))), true)
  // The rail drawer below must not close on the same key press.
  assert.match(app, /if \(e\.defaultPrevented \|\| railCloseRef\.current\?\.closest\('\[inert\]'\)\) return\s*if \(e\.key === 'Escape'\) closeRail\(\)/)
})

test('the task sheet is a named modal dialog, inert while closed', () => {
  const aside = sheet.slice(sheet.indexOf('<aside'), sheet.indexOf('style={guardStyle}'))
  assert.match(aside, /role="dialog"/)
  assert.match(aside, /aria-modal="true"/)
  assert.match(aside, /inert=\{!open \? true : undefined\}/)
  const ids = aside.match(/aria-labelledby="([^"]+)"/)[1].split(' ')
  assert.deepEqual(ids, ['task-sheet-id', 'task-sheet-title'])
  for (const id of ids) assert.equal(sheet.split(`id="${id}"`).length, 2, `exactly one element has id ${id}`)
})

test('the page behind the open sheet is inert, and the sheet is outside it', () => {
  const inert = 'inert={openTask ? true : undefined}'
  const headerAt = app.indexOf('<header')
  assert.ok(app.slice(headerAt, app.indexOf('className="app-header', headerAt)).includes(inert), 'header')
  assert.match(app, /<main className="app-main [^"]*" inert=\{openTask \? true : undefined\}>/)
  assert.ok(app.indexOf('<TaskSheet ') > app.indexOf('</main>'), 'the sheet must not sit inside the inert <main>')
})

test('focus moves to Close on open and is restored only after the page stops being inert', () => {
  assert.match(sheet, /useModalDialog\(\{/)
  assert.match(sheet, /ref=\{closeRef\}\s*onClick=\{onClose\}\s*aria-label="Close"/)
  assert.match(hook, /useLayoutEffect\(\(\) => \{\s*if \(!open\) return\s*openerRef\.current = document\.activeElement/)
  // Restoring from a layout-effect cleanup would run while <main> is still inert.
  assert.match(hook, /\n  useEffect\(\(\) => \{\s*if \(!open\) return\s*return \(\) => \{[\s\S]*?target\?\.focus\(\{ preventScroll: true \}\)\s*\}\s*\}, \[open\]\)/)
  assert.match(sheet, /fallbackFocus:[\s\S]*?\[data-id="\$\{CSS\.escape\(/, 'a card moved by a live update still gets focus back')
})
