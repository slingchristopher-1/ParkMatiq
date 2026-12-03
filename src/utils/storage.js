// localStorage is scoped to the origin, not the path, so the demo build at
// /demo/ and the app at / share one store. Without a prefix the demo's seeded
// month, its profile and its Groningen position land in the real app — and
// seeding would wipe whatever the driver actually had. The demo gets its own
// namespace; nothing else changes.
const NS = import.meta.env.VITE_DEMO ? 'pwdemo_' : 'pw_'

const PROFILE_KEY = NS + 'profile'
const SESSIONS_KEY = NS + 'sessions'
const ACTIVE_KEY = NS + 'active'
const SETTINGS_KEY = NS + 'settings'
// Which account the data in this browser belongs to. Absent means nobody has
// claimed it: guest mode, or a build from before this stamp existed.
const OWNER_KEY = NS + 'owner'

const DEFAULT_SETTINGS = {
  location: true,
  theme: null,            // null = follow OS; 'light' | 'dark' = explicit
  onboardingDone: false,
  paymentConnected: false,
  bluetoothConnected: false,
  // Resident permits are issued per parking zone, not per postcode. Each entry
  // is { areaid, desc, municipality } as resolved from the RDW zone data.
  permitZones: [],
  showCharging: false,    // EV charge-point layer on the Home map
  monthlyBudget: '',      // empty = no budget set
  maxDailyCost: '',       // driver's own ceiling per day; empty = no ceiling
  startPreference: 'balanced', // how soon we ask to start; never starts by itself
  endPreference: 'balanced',   // how soon we ask to stop; never stops by itself
  sessionPurpose: 'personal', // last choice on the start sheet: 'personal' | 'business'
  vehicles: [],           // [{ plate, label }] — see utils/vehicles.js
  lastPlate: null,        // vehicle preselected on the start sheet
}

// How many sessions we keep. Receipts are the reason: a driver claiming parking
// back needs last year's stay, not just last month's. localStorage holds a few
// MB and a session is well under a kilobyte, so this is comfortably within it.
export const MAX_SESSIONS = 500

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

export function getProfile() {
  return read(PROFILE_KEY, null)
}

export function saveProfile(profile) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
}

export function getSessions() {
  return read(SESSIONS_KEY, [])
}

export function addSession(session) {
  const sessions = getSessions()
  sessions.unshift(session)
  if (sessions.length > MAX_SESSIONS) sessions.length = MAX_SESSIONS
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions))
}

// Used by the server sync after merging local and remote history. Kept here so
// the storage key stays private to this module.
export function replaceSessions(sessions) {
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions.slice(0, MAX_SESSIONS)))
}

export function getActiveSession() {
  return read(ACTIVE_KEY, null)
}

export function setActiveSession(session) {
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(session))
}

export function clearActiveSession() {
  localStorage.removeItem(ACTIVE_KEY)
}

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...read(SETTINGS_KEY, {}) }
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next))
  return next
}

export function getOwner() {
  return read(OWNER_KEY, null)
}

export function setOwner(id) {
  if (id) localStorage.setItem(OWNER_KEY, JSON.stringify(id))
  else localStorage.removeItem(OWNER_KEY)
}

// Data that no account has claimed. On a shared phone it may well be the
// previous user's, so the sign-in flow asks before folding it into an account
// instead of assuming the person signing in is the one who parked.
export function hasUnclaimedData() {
  return !getOwner() &&
    (!!getProfile() || getSessions().length > 0 || !!getActiveSession())
}

export function hasUnclaimedParkingData() {
  return !getOwner() && (getSessions().length > 0 || !!getActiveSession())
}

// Everything that says where a car stood and when: finished sessions plus one
// that is still running. Both carry a plate and coordinates, so both have to go
// when the account signing in says this data is not theirs. Profile and device
// preferences are left alone — the registration screen has just collected those
// from the person actually sitting there.
export function clearParkingData() {
  localStorage.removeItem(SESSIONS_KEY)
  localStorage.removeItem(ACTIVE_KEY)
}

export function clearAllData() {
  localStorage.removeItem(PROFILE_KEY)
  localStorage.removeItem(SESSIONS_KEY)
  localStorage.removeItem(ACTIVE_KEY)
  localStorage.removeItem(SETTINGS_KEY)
  localStorage.removeItem(OWNER_KEY)
}

// ── prompt log ───────────────────────────────────────────────────────────────
// One record per resolved prompt. Sessions cannot carry this: a start prompt
// the driver ignores produces no session at all, and a declined stop prompt
// leaves a session that is eventually stopped by hand. Without a log of its own
// the history screen could only ever report prompts that were acted on, which
// would make "acted on" a permanent 100%.
const PROMPTS_KEY = NS + 'prompts'
export const MAX_PROMPTS = 1000

// Where the map should open before this session's fix arrives, so the app
// does not show a different city for the second or two the device needs.
//
// Local only, and deliberately never routed through saveSettings: settings
// are mirrored to the server, and the driver's whereabouts are not something
// to upload for the sake of a nicer first paint. Rounded to ~100 m for the
// same reason — it only has to pick the right town.
const LAST_POS_KEY = NS + 'last_pos'

export function getLastPos() {
  const v = read(LAST_POS_KEY, null)
  const ok = Array.isArray(v) && v.length === 2 &&
    Number.isFinite(v[0]) && Number.isFinite(v[1])
  return ok ? v : null
}

export function setLastPos([lat, lon]) {
  const round = n => Math.round(n * 1000) / 1000
  localStorage.setItem(LAST_POS_KEY, JSON.stringify([round(lat), round(lon)]))
}

export function getPrompts() {
  return read(PROMPTS_KEY, [])
}

export function logPrompt({ kind, acted }) {
  const prompts = getPrompts()
  prompts.unshift({ kind, acted: !!acted, at: new Date().toISOString() })
  if (prompts.length > MAX_PROMPTS) prompts.length = MAX_PROMPTS
  localStorage.setItem(PROMPTS_KEY, JSON.stringify(prompts))
}

// A start prompt is logged the moment it is sent, because a notification that
// is never opened leaves no other trace. Acting on it is recorded separately:
// any session opened within the window counts, whether the driver tapped the
// notification, the sheet, or simply opened the app and started it themselves.
// Newest first, so the first match is the prompt still waiting for an answer.
export function markPromptActed(kind, withinMs) {
  const prompts = getPrompts()
  const cutoff = Date.now() - withinMs
  const i = prompts.findIndex(p =>
    p.kind === kind && !p.acted && new Date(p.at).getTime() >= cutoff)
  if (i === -1) return false
  prompts[i] = { ...prompts[i], acted: true }
  localStorage.setItem(PROMPTS_KEY, JSON.stringify(prompts))
  return true
}
