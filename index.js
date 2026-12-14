import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-update-check'
export const inject = ['webServer', 'connection']

const ROUTE = '/dsh-update-check-api'
const SAFE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const HTTP_URL = /^https?:\/\/\S+$/i
const DEFAULT_REGISTRIES = ['https://registry.npmmirror.com/', 'https://registry.npmjs.org/']
const CACHE_TTL_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 10000

const packumentCache = new Map()

function moduleDir() {
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch (error) {
    return process.cwd()
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch (error) {
    return false
  }
}

/**
 * A DSH profile directory keeps its installed packages in node_modules and
 * always describes its own composition, so the marker file tells a real
 * profile apart from the read-only installation bundle directory.
 */
function isProfileDir(dir) {
  return isDirectory(join(dir, 'node_modules')) && existsSync(join(dir, 'cordis.patch.yml'))
}

function hasNodeModules(dir) {
  return isDirectory(join(dir, 'node_modules'))
}

function profileCandidates() {
  const candidates = []
  const envProfile = process.env.DSH_PROFILE_DIR
  if (envProfile) candidates.push(envProfile)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const envProfileName = process.env.DSH_PROFILE
  if (envProfileName) candidates.push(join(home, 'profiles', envProfileName))
  for (const arg of process.argv.slice(1)) {
    if (!arg || arg.charAt(0) === '-') continue
    if (arg.charAt(0) === '/' || /^[a-z]:[\\/]/i.test(arg)) candidates.push(arg)
  }
  let dir = moduleDir()
  for (let step = 0; step < 8; step += 1) {
    candidates.push(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const profilesRoot = join(home, 'profiles')
  try {
    for (const entry of readdirSync(profilesRoot)) {
      if (entry.charAt(0) !== '.') candidates.push(join(profilesRoot, entry))
    }
  } catch (error) { /* no profiles directory */ }
  const seen = new Set()
  return candidates.filter((candidate) => {
    if (seen.has(candidate)) return false
    seen.add(candidate)
    return true
  })
}

let resolvedProfileDir

function findProfileDir() {
  if (resolvedProfileDir !== undefined) return resolvedProfileDir
  const candidates = profileCandidates()
  const strict = candidates.find((candidate) => isProfileDir(candidate))
  if (strict !== undefined) {
    resolvedProfileDir = strict
    return resolvedProfileDir
  }
  const loose = candidates.find((candidate) => hasNodeModules(candidate))
  resolvedProfileDir = loose
  return resolvedProfileDir
}

function parseSemver(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version || '').trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : [],
  }
}

function compareSemver(left, right) {
  const a = typeof left === 'string' ? parseSemver(left) : left
  const b = typeof right === 'string' ? parseSemver(right) : right
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length === 0) return 0
  if (ap.length === 0) return 1
  if (bp.length === 0) return -1
  const len = Math.max(ap.length, bp.length)
  for (let i = 0; i < len; i += 1) {
    if (i >= ap.length) return -1
    if (i >= bp.length) return 1
    const ai = ap[i]
    const bi = bp[i]
    if (ai === bi) continue
    const aNum = typeof ai === 'number'
    const bNum = typeof bi === 'number'
    if (aNum && bNum) return ai - bi
    if (aNum) return -1
    if (bNum) return 1
    return ai < bi ? -1 : 1
  }
  return 0
}

function channelOf(version) {
  const parsed = parseSemver(version)
  if (!parsed || parsed.prerelease.length === 0) return 'stable'
  const first = String(parsed.prerelease[0] || '').toLowerCase()
  if (first === 'rc' || first.startsWith('rc')) return 'rc'
  if (first === 'beta' || first.startsWith('beta')) return 'beta'
  if (first === 'alpha' || first.startsWith('alpha') || first === 'canary' || first === 'dev' || first === 'nightly') return 'alpha'
  return 'prerelease'
}

/**
 * Minimal npm-style range matcher for the subset plugins actually declare:
 * `*`, exact/partial versions, `^`, `~`, `>= > <= < =`, `x` wildcards,
 * hyphen ranges (`A - B`), whitespace intersection and `||` unions.
 * Prereleases participate (DSH evaluates with includePrerelease).
 * Returns true/false, or null when the range cannot be parsed.
 */
function parsePartial(text) {
  const match = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(text || '').trim())
  if (!match) return null
  const wild = (part) => part === undefined || part === 'x' || part === 'X' || part === '*'
  return {
    major: wild(match[1]) ? null : Number(match[1]),
    minor: wild(match[2]) ? null : Number(match[2]),
    patch: wild(match[3]) ? null : Number(match[3]),
    prerelease: match[4] ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : [],
  }
}

function fullVersion(partial, fill) {
  return {
    major: partial.major === null ? fill : partial.major,
    minor: partial.minor === null ? fill : partial.minor,
    patch: partial.patch === null ? fill : partial.patch,
    prerelease: partial.prerelease,
  }
}

/** Expand one comparator token into primitive {op, ver} comparators. */
function expandComparator(token) {
  const trimmed = token.trim()
  if (!trimmed || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return []
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(trimmed)
  if (!match) return null
  const op = match[1] || ''
  const partial = parsePartial(match[2])
  if (!partial) return null
  const hasMinor = partial.minor !== null
  const hasPatch = partial.patch !== null
  if (op === '^') {
    const lower = fullVersion(partial, 0)
    let upper
    if (partial.major === null) return []
    if (partial.major > 0 || !hasMinor) upper = { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
    else if (partial.minor > 0 || !hasPatch) upper = { major: 0, minor: partial.minor + 1, patch: 0, prerelease: [] }
    else upper = { major: 0, minor: 0, patch: partial.patch + 1, prerelease: [] }
    return [{ op: '>=', ver: lower }, { op: '<', ver: upper }]
  }
  if (op === '~') {
    const lower = fullVersion(partial, 0)
    const upper = partial.major === null
      ? null
      : hasMinor
        ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
        : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
    return upper ? [{ op: '>=', ver: lower }, { op: '<', ver: upper }] : [{ op: '>=', ver: lower }]
  }
  if (op === '>=' || op === '>' || op === '<=' || op === '<' || op === '=') {
    if (partial.major === null) return op === '<' || op === '<=' ? [{ op: '<', ver: { major: 0, minor: 0, patch: 0, prerelease: [] } }] : []
    if (op === '>' && !hasPatch) {
      const next = hasMinor
        ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
        : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
      return [{ op: '>=', ver: next }]
    }
    if (op === '<=' && !hasPatch) {
      const next = hasMinor
        ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
        : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
      return [{ op: '<', ver: next }]
    }
    if ((op === '=' || op === '') && !hasPatch) {
      const lower = fullVersion(partial, 0)
      const upper = hasMinor
        ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
        : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
      return [{ op: '>=', ver: lower }, { op: '<', ver: upper }]
    }
    return [{ op, ver: fullVersion(partial, 0) }]
  }
  // bare partial version behaves like `=`
  if (partial.major === null) return []
  if (!hasPatch) {
    const lower = fullVersion(partial, 0)
    const upper = hasMinor
      ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
      : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
    return [{ op: '>=', ver: lower }, { op: '<', ver: upper }]
  }
  return [{ op: '=', ver: fullVersion(partial, 0) }]
}

function testComparator(version, comparator) {
  const cmp = compareSemver(version, comparator.ver)
  switch (comparator.op) {
    case '>=': return cmp >= 0
    case '>': return cmp > 0
    case '<=': return cmp <= 0
    case '<': return cmp < 0
    case '=': return cmp === 0
    default: return false
  }
}

/** Parse one `||`-free range segment into a comparator list, or null. */
function parseRangeSegment(segment) {
  const trimmed = segment.trim()
  if (!trimmed) return []
  const hyphen = /^(.+?)\s+-\s+(.+)$/.exec(trimmed)
  if (hyphen) {
    const low = parsePartial(hyphen[1])
    const high = parsePartial(hyphen[2])
    if (!low || !high) return null
    const comparators = [{ op: '>=', ver: fullVersion(low, 0) }]
    if (high.major !== null) {
      if (high.patch === null) {
        const upper = high.minor === null
          ? { major: high.major + 1, minor: 0, patch: 0, prerelease: [] }
          : { major: high.major, minor: high.minor + 1, patch: 0, prerelease: [] }
        comparators.push({ op: '<', ver: upper })
      } else {
        comparators.push({ op: '<=', ver: fullVersion(high, 0) })
      }
    }
    return comparators
  }
  const comparators = []
  for (const token of trimmed.split(/\s+/)) {
    const expanded = expandComparator(token)
    if (expanded === null) return null
    comparators.push(...expanded)
  }
  return comparators
}

function satisfiesRange(version, range) {
  const parsed = parseSemver(version)
  if (!parsed) return null
  const text = String(range || '').trim()
  if (!text || text === '*' || text === 'latest') return true
  for (const segment of text.split('||')) {
    const comparators = parseRangeSegment(segment)
    if (comparators === null) continue
    if (comparators.every((comparator) => testComparator(parsed, comparator))) return true
  }
  // A segment that failed to parse makes the whole range untrustworthy only
  // when no other segment matched; report null so callers can flag "unknown".
  const anyParsed = text.split('||').some((segment) => parseRangeSegment(segment) !== null)
  return anyParsed ? false : null
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    return null
  }
}

let cachedDshVersion

function detectDshVersion(profileDir) {
  if (cachedDshVersion !== undefined) return cachedDshVersion
  if (process.env.DSH_VERSION && parseSemver(process.env.DSH_VERSION)) {
    cachedDshVersion = process.env.DSH_VERSION
    return cachedDshVersion
  }
  const req = createRequire(import.meta.url)
  for (const pkg of ['@deepseek-ai/dsh-app-boot/package.json', '@deepseek-ai/dsh/package.json']) {
    try {
      const resolved = req.resolve(pkg)
      const manifest = readJsonFile(resolved)
      if (manifest && typeof manifest.version === 'string' && parseSemver(manifest.version)) {
        cachedDshVersion = manifest.version
        return cachedDshVersion
      }
    } catch (error) { /* not resolvable from here */ }
  }
  const probeDirs = []
  for (const entry of [process.argv[1], process.execPath, profileDir]) {
    if (!entry) continue
    let dir = dirname(entry)
    for (let step = 0; step < 6; step += 1) {
      probeDirs.push(dir)
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  for (const dir of probeDirs) {
    const direct = readJsonFile(join(dir, 'package.json'))
    if (direct && (direct.name === '@deepseek-ai/dsh' || direct.name === '@deepseek-ai/dsh-app-boot') && parseSemver(direct.version)) {
      cachedDshVersion = direct.version
      return cachedDshVersion
    }
    for (const sub of [
      join('node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'),
      join('node_modules', '@deepseek-ai', 'dsh', 'package.json'),
      join('node_modules', '@deepseek-ai', 'dsh-base', 'package.json'),
    ]) {
      const manifest = readJsonFile(join(dir, sub))
      if (manifest && typeof manifest.version === 'string' && parseSemver(manifest.version)) {
        cachedDshVersion = manifest.version
        return cachedDshVersion
      }
    }
  }
  cachedDshVersion = ''
  return cachedDshVersion
}

/**
 * Mirror DSH's `evaluatePluginCompatibility`: an own `engines.dsh` range decides
 * alone; otherwise every `@deepseek-ai/dsh` or `@deepseek-ai/dsh-*` peer range
 * participates. Returns a normalized display range and the raw range list.
 */
function extractDshRequirement(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    return { dshRange: '*', dshRanges: [], dshSource: 'none' }
  }
  const engines = manifest.engines && typeof manifest.engines === 'object' && !Array.isArray(manifest.engines)
    ? manifest.engines
    : null
  if (engines && Object.prototype.hasOwnProperty.call(engines, 'dsh') && typeof engines.dsh === 'string') {
    const raw = engines.dsh.trim()
    if (!raw || raw === '*') {
      return { dshRange: '*', dshRanges: [], dshSource: 'engines.dsh' }
    }
    return { dshRange: raw, dshRanges: [raw], dshSource: 'engines.dsh' }
  }
  const peers = manifest.peerDependencies && typeof manifest.peerDependencies === 'object' && !Array.isArray(manifest.peerDependencies)
    ? manifest.peerDependencies
    : null
  if (peers) {
    const unique = []
    const seen = new Set()
    for (const [dep, val] of Object.entries(peers)) {
      if (dep !== '@deepseek-ai/dsh' && !dep.startsWith('@deepseek-ai/dsh-')) continue
      if (typeof val !== 'string') continue
      const trimmed = val.trim()
      if (!trimmed || trimmed === '*' || trimmed === 'workspace:*' || trimmed === 'workspace:^' || trimmed === 'workspace:~') continue
      if (!seen.has(trimmed)) {
        seen.add(trimmed)
        unique.push(trimmed)
      }
    }
    if (unique.length > 0) {
      return { dshRange: unique.join(' & '), dshRanges: unique, dshSource: 'peerDependencies' }
    }
  }
  return { dshRange: '*', dshRanges: [], dshSource: 'none' }
}

/**
 * Installation time of one installed package: the moment its directory entry
 * appeared inside the profile's node_modules. The entry itself is usually a
 * pnpm symlink, so read the link's own timestamp first and only fall back to
 * the followed target when the entry is a real directory.
 */
function installedAtOf(profileDir, packageName) {
  const entry = join(profileDir, 'node_modules', packageName)
  try {
    return Math.round(lstatSync(entry).mtimeMs)
  } catch (error) {
    try {
      return Math.round(statSync(join(entry, 'package.json')).mtimeMs)
    } catch (inner) {
      return undefined
    }
  }
}

function listInstalled(profileDir) {
  try {
    return readdirSync(join(profileDir, 'node_modules')).filter((entry) => entry !== '.bin' && !entry.startsWith('.'))
  } catch (error) {
    return []
  }
}

/**
 * Package metadata the plugin manager does not surface: the short description,
 * version, and effective DSH compatibility range from package.json.
 */
function packageInfo(profileDir, packageName) {
  try {
    const raw = readFileSync(join(profileDir, 'node_modules', packageName, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    const description = typeof parsed.description === 'string' ? parsed.description.slice(0, 400) : ''
    const version = typeof parsed.version === 'string' ? parsed.version : ''
    const req = extractDshRequirement(parsed)
    const info = {
      dshRange: req.dshRange,
      dshRanges: req.dshRanges,
      dshSource: req.dshSource,
    }
    if (description) info.description = description
    if (version) info.version = version
    return info
  } catch (error) {
    return undefined
  }
}

function collect(profileDir, requested) {
  // Full sweeps use the profile's declared dependencies, exactly the third-party
  // set shown by the client. Built-in bundles live in the DSH installation and
  // must never constrain a third-party upgrade ceiling.
  const profileManifest = readJsonFile(join(profileDir, 'package.json'))
  const thirdPartyNames = new Set(Object.keys(profileManifest?.dependencies || {}))
  const names = requested && requested.length
    ? requested.filter((entry) => SAFE_NAME.test(entry))
    : listInstalled(profileDir).flatMap((entry) => {
        if (!entry.startsWith('@')) return [entry]
        try {
          return readdirSync(join(profileDir, 'node_modules', entry))
            .filter((child) => !child.startsWith('.'))
            .map((child) => `${entry}/${child}`)
        } catch (error) {
          return []
        }
      })
  const installedAt = {}
  const info = {}
  const thirdParty = requested && requested.length
    ? names
    : names.filter((name) => thirdPartyNames.has(name))
  for (const packageName of thirdParty) {
    const at = installedAtOf(profileDir, packageName)
    if (at !== undefined) installedAt[packageName] = at
    const meta = packageInfo(profileDir, packageName)
    if (meta !== undefined) info[packageName] = meta
  }
  return { dshVersion: detectDshVersion(profileDir), installedAt, info }
}

function normalizeRegistryUrl(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!HTTP_URL.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
    return parsed.href
  } catch (error) {
    return null
  }
}

function readNpmrcRegistry(filePath) {
  try {
    const content = readFileSync(filePath, 'utf8')
    for (const line of content.split(/\r?\n/)) {
      const cleaned = line.trim()
      if (!cleaned || cleaned.startsWith('#') || cleaned.startsWith(';')) continue
      const match = /^registry\s*=\s*(.+)$/.exec(cleaned)
      if (match) {
        const normalized = normalizeRegistryUrl(match[1])
        if (normalized) return normalized
      }
    }
  } catch (error) { /* no .npmrc */ }
  return null
}

function registryCandidates(profileDir, preferred) {
  const list = []
  const push = (url) => {
    const normalized = normalizeRegistryUrl(url)
    if (normalized && !list.includes(normalized)) list.push(normalized)
  }
  push(preferred)
  if (profileDir) push(readNpmrcRegistry(join(profileDir, '.npmrc')))
  push(readNpmrcRegistry(join(homedir(), '.npmrc')))
  for (const fallback of DEFAULT_REGISTRIES) push(fallback)
  return list
}

function encodePackageName(pkgName) {
  if (pkgName.startsWith('@')) return '@' + encodeURIComponent(pkgName.slice(1))
  return encodeURIComponent(pkgName)
}

async function fetchPackument(pkgName, registries, force) {
  const cacheKey = pkgName
  const cached = packumentCache.get(cacheKey)
  if (!force && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached
  }
  const encoded = encodePackageName(pkgName)
  let lastError = 'registry-unavailable'
  for (const registry of registries) {
    try {
      const url = registry + encoded
      const response = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!response.ok) {
        lastError = `HTTP ${response.status} from ${registry}`
        continue
      }
      const data = await response.json()
      if (!data || typeof data !== 'object' || !data.versions) {
        lastError = `invalid packument from ${registry}`
        continue
      }
      const entry = { data, registry, fetchedAt: Date.now() }
      packumentCache.set(cacheKey, entry)
      return entry
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(lastError)
}

async function fetchDshReleases(profileDir, preferredRegistry, force) {
  const registries = registryCandidates(profileDir, preferredRegistry)
  const { data, registry } = await fetchPackument('@deepseek-ai/dsh', registries, force)
  const distTags = data['dist-tags'] && typeof data['dist-tags'] === 'object' ? data['dist-tags'] : {}
  const time = data.time && typeof data.time === 'object' ? data.time : {}
  const tagEntries = Object.entries(distTags)
  const versions = Object.keys(data.versions || {})
    .filter((ver) => parseSemver(ver) !== null)
    .sort((a, b) => compareSemver(b, a))
    .map((version) => ({
      version,
      publishedAt: typeof time[version] === 'string' ? time[version] : '',
      tags: tagEntries.filter(([, target]) => target === version).map(([tag]) => tag),
      prerelease: (parseSemver(version)?.prerelease.length || 0) > 0,
      channel: channelOf(version),
    }))
  return {
    dshVersion: detectDshVersion(profileDir),
    registry,
    distTags,
    versions,
  }
}

/**
 * Highest DSH release accepted by a range list. Used to summarize a possibly
 * long `a || b || c` requirement as one "supported up to X" label.
 * Every published version participates, including rc and other prerelease
 * versions: a higher semver is a newer DSH. Empty range list means unrestricted
 * (no upper bound); no compatible release reports ''.
 */
function maxSupportedDsh(releases, dshRanges) {
  if (!dshRanges || dshRanges.length === 0) return null
  for (const release of releases) {
    const ok = dshRanges.every((range) => satisfiesRange(release.version, range) === true)
    if (ok) return release.version
  }
  return ''
}

async function fetchPackageRanges(profileDir, pkgName, wantedVersions, preferredRegistry, force) {
  const registries = registryCandidates(profileDir, preferredRegistry)
  const { data, registry } = await fetchPackument(pkgName, registries, force)
  const dshVersion = detectDshVersion(profileDir)
  let releaseVersions = []
  try {
    const releases = await fetchDshReleases(profileDir, preferredRegistry, force)
    releaseVersions = releases.versions
  } catch (error) { /* upper-bound summary stays unknown; raw range still shown */ }
  const allVersions = data.versions && typeof data.versions === 'object' ? data.versions : {}
  const targets = wantedVersions && wantedVersions.length ? wantedVersions : Object.keys(allVersions)
  const versions = {}
  for (const ver of targets) {
    const manifest = allVersions[ver]
    if (!manifest || typeof manifest !== 'object') continue
    const req = extractDshRequirement(manifest)
    const dshField = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : null
    const compatible = req.dshRanges.length === 0
      ? true
      : (dshVersion ? req.dshRanges.every((range) => satisfiesRange(dshVersion, range) === true) : null)
    versions[ver] = {
      dshRange: req.dshRange,
      dshRanges: req.dshRanges,
      dshSource: req.dshSource,
      dshMax: maxSupportedDsh(releaseVersions, req.dshRanges),
      compatibleWithCurrent: compatible,
      bundle: !!(dshField && dshField.bundle && typeof dshField.bundle === 'object'),
    }
  }
  return { name: pkgName, registry, dshVersion, versions }
}

/**
 * Highest published DSH release every listed plugin range accepts.
 * `ranges` entries: {name, dshRanges}. Empty range list = unrestricted.
 * Versions are ordered newest-first; rc and other prerelease versions count.
 */
function safeCeiling(releases, ranges) {
  let safeLatest = ''
  const blockers = []
  for (const release of releases) {
    const blocking = []
    for (const entry of ranges) {
      if (!entry.dshRanges || entry.dshRanges.length === 0) continue
      const ok = entry.dshRanges.every((range) => satisfiesRange(release.version, range) === true)
      if (!ok) blocking.push(entry.name)
    }
    if (blocking.length === 0) {
      safeLatest = release.version
      break
    }
    if (blockers.length === 0) blockers.push(...blocking)
  }
  return { safeLatest, blockers }
}

/**
 * Compute the safe DSH upgrade ceiling for the current install, and optionally
 * for a planned update (`targets` = `name@version` pairs replacing current versions).
 */
async function computeSafeDsh(profileDir, preferredRegistry, force, rawTargets) {
  const collected = collect(profileDir, undefined)
  const releases = await fetchDshReleases(profileDir, preferredRegistry, force)
  const currentRanges = []
  for (const [name, info] of Object.entries(collected.info)) {
    currentRanges.push({ name, dshRanges: info.dshRanges || [] })
  }
  const now = safeCeiling(releases.versions, currentRanges)
  const result = {
    dshVersion: releases.dshVersion,
    registry: releases.registry,
    releaseCount: releases.versions.length,
    safeNow: now.safeLatest,
    blockersNow: now.blockers,
  }
  const targets = []
  for (const raw of rawTargets) {
    const at = raw.lastIndexOf('@')
    if (at <= 0) continue
    const name = raw.slice(0, at)
    const version = raw.slice(at + 1)
    if (!SAFE_NAME.test(name) || !parseSemver(version)) continue
    targets.push({ name, version })
  }
  if (targets.length > 0) {
    const afterRanges = currentRanges.map((entry) => ({ ...entry }))
    const failures = []
    for (const target of targets) {
      try {
        const ranges = await fetchPackageRanges(profileDir, target.name, [target.version], preferredRegistry, force)
        const info = ranges.versions[target.version]
        const entry = afterRanges.find((candidate) => candidate.name === target.name)
        if (entry && info) entry.dshRanges = info.dshRanges || []
        else if (info) afterRanges.push({ name: target.name, dshRanges: info.dshRanges || [] })
        else failures.push(`${target.name}@${target.version}`)
      } catch (error) {
        failures.push(`${target.name}@${target.version}`)
      }
    }
    const after = safeCeiling(releases.versions, afterRanges)
    result.safeAfter = after.safeLatest
    result.blockersAfter = after.blockers
    result.targets = targets.map((target) => `${target.name}@${target.version}`)
    if (failures.length > 0) result.targetFailures = failures
  }
  return result
}

/**
 * Host admission fence for the local route. Delegates to the runtime's own
 * `connection.requestRejection()` so the route inherits the browser auth the
 * app already enforces; when that service is missing or throws, the request is
 * rejected instead of falling through to a Host/Origin/loopback guess.
 * @returns 0 when the request may proceed, otherwise the status code to send.
 */
function refusalOf(ctx, req) {
  try {
    const connection = ctx.get('connection')
    if (connection === undefined || connection === null) return 403
    if (typeof connection.requestRejection !== 'function') return 403
    const rejection = connection.requestRejection(req)
    if (rejection === undefined || rejection === null || rejection === false) return 0
    return typeof rejection === 'number' ? rejection : 403
  } catch (error) {
    return 403
  }
}

function respond(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

export function apply(ctx) {
  const webServer = ctx.webServer ?? ctx.get('webServer')
  if (webServer === undefined) return
  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: ROUTE,
    async handler(req, res) {
      const refusal = refusalOf(ctx, req)
      if (refusal !== 0) {
        respond(res, refusal, { error: 'unauthorized' })
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        respond(res, 405, { error: 'method-not-allowed' })
        return
      }
      const profileDir = findProfileDir()
      let url
      try {
        url = new URL(req.url ?? ROUTE, 'http://localhost')
      } catch (error) {
        respond(res, 400, { error: 'invalid-url' })
        return
      }
      const action = url.searchParams.get('action') || 'inventory'
      const force = url.searchParams.get('force') === '1'
      const preferredRegistry = url.searchParams.get('registry') || ''

      if (action === 'dsh-releases') {
        try {
          const releases = await fetchDshReleases(profileDir, preferredRegistry, force)
          respond(res, 200, releases)
        } catch (error) {
          respond(res, 502, { error: error instanceof Error ? error.message : String(error) })
        }
        return
      }

      if (action === 'safe-dsh') {
        if (profileDir === undefined) {
          respond(res, 503, { error: 'profile-not-found' })
          return
        }
        const rawTargets = (url.searchParams.get('targets') || '')
          .split(',').map((entry) => entry.trim()).filter(Boolean)
        try {
          const result = await computeSafeDsh(profileDir, preferredRegistry, force, rawTargets)
          respond(res, 200, result)
        } catch (error) {
          respond(res, 502, { error: error instanceof Error ? error.message : String(error) })
        }
        return
      }

      if (action === 'pkg-ranges') {
        const pkgName = (url.searchParams.get('name') || '').trim()
        if (!SAFE_NAME.test(pkgName)) {
          respond(res, 400, { error: 'invalid-package-name' })
          return
        }
        const rawVersions = url.searchParams.get('versions')
        const wantedVersions = rawVersions
          ? rawVersions.split(',').map((entry) => entry.trim()).filter(Boolean)
          : []
        try {
          const result = await fetchPackageRanges(profileDir, pkgName, wantedVersions, preferredRegistry, force)
          respond(res, 200, result)
        } catch (error) {
          respond(res, 502, { error: error instanceof Error ? error.message : String(error) })
        }
        return
      }

      if (profileDir === undefined) {
        respond(res, 503, { error: 'profile-not-found' })
        return
      }
      const rawNames = url.searchParams.get('names')
      const requested = rawNames !== null
        ? rawNames.split(',').map((entry) => entry.trim()).filter(Boolean)
        : undefined
      const collected = collect(profileDir, requested)
      // Requirement 1: summarize each installed range as the highest supported
      // DSH release. Registry failure only drops the summary, never the list.
      try {
        const releases = await fetchDshReleases(profileDir, preferredRegistry, force)
        for (const meta of Object.values(collected.info)) {
          meta.dshMax = maxSupportedDsh(releases.versions, meta.dshRanges || [])
        }
      } catch (error) { /* dshMax stays undefined */ }
      respond(res, 200, collected)
    },
  }))
}
