// prefers-reduced-motion: CSS motion is stopped by one block in index.css; the
// motion CSS cannot reach (SVG <animate>, scripted smooth scrolling) must check
// the preference in the component. Every source file is scanned.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = readdirSync(SRC, { recursive: true })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => [f, readFileSync(join(SRC, f), 'utf8')])

test('index.css stops every animation and transition under reduced motion', () => {
  const css = readFileSync(join(SRC, 'index.css'), 'utf8')
  const block = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{([^}]+)\}/)
  assert.ok(block, 'the global reduced-motion block must exist')
  assert.match(block[1], /animation: none !important/)
  assert.match(block[1], /transition-duration: 0s !important/)
})

test('no SVG <animate> renders under reduced motion, and its dot has a resting position', () => {
  let seen = 0
  for (const [file, source] of files) {
    for (const line of source.split('\n')) {
      if (!/<(animate|animateTransform|animateMotion|set)\s/.test(line)) continue
      seen++
      assert.match(line, /\{!reduceMotion && </, `${file}: ${line.trim()}`)
    }
  }
  assert.ok(seen >= 4, `expected the Ask figure's <animate> elements, found ${seen}`)
  const ask = files.find(([f]) => f.endsWith('Ask.tsx'))[1]
  assert.match(ask, /const reduceMotion = useMediaQuery\(REDUCED_MOTION_QUERY\)/, 'a live query, so a change applies at once')
  for (const [, attrs] of ask.matchAll(/<circle ([^>]*)>\s*\{!reduceMotion/g)) assert.match(attrs, /cx="12"/)
})

test('smooth scrolling is always conditional on the preference', () => {
  for (const [file, source] of files) {
    assert.doesNotMatch(source, /behavior:\s*'smooth'/, `${file} must not scroll smoothly unconditionally`)
  }
})
