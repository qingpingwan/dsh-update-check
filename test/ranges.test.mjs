// Unit tests for the semver range engine and safe-DSH ceiling in index.js.
// Extracts the pure functions from the ES module source (no runtime deps needed).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

function extractFunction(name) {
  const marker = `function ${name}(`
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`function ${name} not found`)
  let i = source.indexOf('{', start)
  let depth = 0
  for (; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}`)
}

const names = ['parseSemver', 'compareSemver', 'parsePartial', 'fullVersion', 'expandComparator', 'testComparator', 'parseRangeSegment', 'satisfiesRange', 'safeCeiling', 'maxSupportedDsh']
const code = names.map(extractFunction).join('\n')
const factory = new Function(`${code}\nreturn { satisfiesRange, safeCeiling, parseSemver, maxSupportedDsh }`)
const { satisfiesRange, safeCeiling, maxSupportedDsh } = factory()

let passed = 0
function check(version, range, expected) {
  const got = satisfiesRange(version, range)
  assert.equal(got, expected, `satisfiesRange(${JSON.stringify(version)}, ${JSON.stringify(range)}) => ${got}, expected ${expected}`)
  passed += 1
}

// wildcard / empty
check('1.2.3', '*', true)
check('1.2.3', '', true)
check('1.2.3-rc.1', '*', true)
check('1.2.3', 'latest', true)

// exact / partial
check('1.2.3', '1.2.3', true)
check('1.2.4', '1.2.3', false)
check('1.2.9', '1.2', true)
check('1.3.0', '1.2', false)
check('1.9.9', '1', true)
check('2.0.0', '1', false)
check('1.2.3', 'v1.2.3', true)

// caret
check('0.2.2', '^0.2.0', true)
check('0.2.99', '^0.2.0', true)
check('0.3.0', '^0.2.0', false)
check('1.5.0', '^1.2.3', true)
check('2.0.0', '^1.2.3', false)
check('0.0.3', '^0.0.3', true)
check('0.0.4', '^0.0.3', false)
check('0.3.0', '^0', true)
check('1.0.0', '^0', false)

// tilde
check('1.2.9', '~1.2.3', true)
check('1.3.0', '~1.2.3', false)
check('1.2.0', '~1.2', true)
check('1.3.0', '~1.2', false)

// comparators
check('0.2.5', '>=0.2.2-0 <0.3.0', true)
check('0.3.0', '>=0.2.2-0 <0.3.0', false)
check('0.2.2-rc.1', '>=0.2.2-0', true)
check('1.0.0', '>0.9.0', true)
check('0.9.0', '>0.9.0', false)
check('0.9.0', '<=0.9.0', true)
check('1.2.5', '>1.2', false)
check('1.2.0', '>1.2', false)
check('1.2.99', '<=1.2', true)
check('1.3.0', '<=1.2', false)
check('0.2.2', '=0.2.2', true)

// unions / intersections
check('0.2.5', '^0.2.0 || ^0.3.0', true)
check('0.3.5', '^0.2.0 || ^0.3.0', true)
check('0.4.0', '^0.2.0 || ^0.3.0', false)
check('1.5.0', '>=1.0.0 <2.0.0', true)
check('2.0.0', '>=1.0.0 <2.0.0', false)

// hyphen ranges
check('1.5.0', '1.2.3 - 2.3.4', true)
check('2.3.4', '1.2.3 - 2.3.4', true)
check('2.3.5', '1.2.3 - 2.3.4', false)
check('1.9.0', '1.2 - 2', true)
check('3.0.0', '1.2 - 2', false)

// prerelease participation (includePrerelease semantics)
check('0.3.0-rc.1', '>=0.2.2-0 <0.3.0', true)
check('0.3.0-rc.1', '<0.3.0', true)
check('0.3.0', '<0.3.0-rc.1', false)

// x wildcards
check('1.5.9', '1.x', true)
check('2.0.0', '1.x', false)
check('1.2.9', '1.2.x', true)

// unparseable range => null
check('1.2.3', 'not-a-range', null)

// safeCeiling
const releases = [
  { version: '0.4.0', prerelease: false },
  { version: '0.4.0-rc.1', prerelease: true },
  { version: '0.3.2', prerelease: false },
  { version: '0.3.0', prerelease: false },
  { version: '0.2.5', prerelease: false },
]
let r = safeCeiling(releases, [{ name: 'a', dshRanges: [] }])
assert.equal(r.safeLatest, '0.4.0'); passed += 1
r = safeCeiling(releases, [{ name: 'a', dshRanges: ['>=0.2.2-0 <0.3.0'] }])
assert.equal(r.safeLatest, '0.2.5')
assert.deepEqual(r.blockers, ['a']); passed += 1
r = safeCeiling(releases, [
  { name: 'a', dshRanges: ['<0.4.0'] },
  { name: 'b', dshRanges: ['<0.3.2'] },
])
assert.equal(r.safeLatest, '0.3.0')
assert.deepEqual(r.blockers, ['a', 'b']); passed += 1
// prerelease releases count like every other published version
r = safeCeiling([{ version: '0.5.0-rc.1', prerelease: true }, { version: '0.4.0', prerelease: false }], [{ name: 'a', dshRanges: [] }])
assert.equal(r.safeLatest, '0.5.0-rc.1'); passed += 1
r = safeCeiling([{ version: '0.2.2-rc.6', prerelease: true }, { version: '0.2.2-rc.5', prerelease: true }], [{ name: 'a', dshRanges: [] }])
assert.equal(r.safeLatest, '0.2.2-rc.6'); passed += 1
// A bounded range still decides which rc is the highest compatible version.
r = safeCeiling([{ version: '0.3.0-rc.1', prerelease: true }, { version: '0.2.2-rc.6', prerelease: true }], [{ name: 'a', dshRanges: ['>=0.2.2-0 <0.3.0'] }])
assert.equal(r.safeLatest, '0.3.0-rc.1'); passed += 1
// unparseable range blocks (treated as not satisfied)
r = safeCeiling(releases, [{ name: 'a', dshRanges: ['garbage'] }])
assert.equal(r.safeLatest, '')
assert.deepEqual(r.blockers, ['a']); passed += 1

// maxSupportedDsh: requirement 1's inline upper-bound summary
// unrestricted range list -> null (no upper bound)
assert.equal(maxSupportedDsh(releases, []), null); passed += 1
assert.equal(maxSupportedDsh(releases, null), null); passed += 1
// union range resolves to the highest release any branch accepts
assert.equal(maxSupportedDsh(releases, ['>=0.2.2-0 <0.3.0 || >=0.4.0']), '0.4.0'); passed += 1
// bounded range -> highest release inside it
assert.equal(maxSupportedDsh(releases, ['<0.3.2']), '0.3.0'); passed += 1
// multiple ranges must ALL accept (AND across sources)
assert.equal(maxSupportedDsh(releases, ['<0.4.0', '<0.3.2']), '0.3.0'); passed += 1
// prerelease releases count as upper bounds too
assert.equal(maxSupportedDsh([{ version: '0.5.0-rc.1', prerelease: true }, { version: '0.4.0', prerelease: false }], ['>=0.4.0']), '0.5.0-rc.1'); passed += 1
assert.equal(maxSupportedDsh([{ version: '0.5.0-rc.1', prerelease: true }], ['*']), '0.5.0-rc.1'); passed += 1
assert.equal(maxSupportedDsh([{ version: '0.2.2-rc.6', prerelease: true }, { version: '0.2.2-rc.5', prerelease: true }], ['*']), '0.2.2-rc.6'); passed += 1
// no release satisfies -> ''
assert.equal(maxSupportedDsh(releases, ['>=9.0.0']), ''); passed += 1
// unparseable range -> '' (satisfiesRange returns null, treated as not satisfied)
assert.equal(maxSupportedDsh(releases, ['garbage']), ''); passed += 1

console.log(`ranges.test.mjs: ${passed} assertions passed`)

// Compare with the exact semver semantics used by DSH. The parity dependency
// is optional so the plugin's tests still run without external packages.
try {
  const require = createRequire(import.meta.url)
  const semver = require('semver')
  for (const [version, range] of [
    ['0.2.2-rc.5', '>=0.2.2-0 <0.3.0'],
    ['0.2.2-rc.6', '>=0.2.2-0 <0.3.0'],
    ['0.3.0-rc.1', '<0.3.0'],
    ['0.3.0-rc.1', '^0.2.2-0'],
    ['0.2.2-rc.5', '*'],
  ]) {
    assert.equal(satisfiesRange(version, range), semver.satisfies(version, range, { includePrerelease: true }))
  }
  console.log('ranges.test.mjs: DSH includePrerelease parity checks passed')
} catch (error) {
  if (error && error.code !== 'MODULE_NOT_FOUND') throw error
}