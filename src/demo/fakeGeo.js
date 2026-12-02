// A geolocation source the demo drives from a slider.
//
// The detector is not stubbed or bypassed: it receives ordinary position
// samples once a second and reaches its own conclusions. The only fiction is
// where the samples come from — which is the point, because a parking app is
// hard to show indoors.

import { DEMO_ZONES } from './seed'

// Only a fallback. The demo starts wherever the device actually is — showing
// a parking app in a city the audience is not standing in invites the one
// question the demo cannot answer. Groningen is used when the real fix is
// refused or does not arrive.
const FALLBACK = DEMO_ZONES[1] // Oosterpoort: a paid zone with a cheaper neighbour

const state = {
  speed: 0,                 // m/s, set by the panel
  lat: FALLBACK.lat,
  lon: FALLBACK.lon,
}

const watchers = new Map()
let nextId = 1
let timer = null
const listeners = new Set()

export function setSpeed(metresPerSecond) {
  state.speed = Math.max(0, metresPerSecond)
}

export function teleport(lat, lon) {
  // A device that answers with nulls would otherwise poison every later
  // sample, and NaN coordinates reach Leaflet as a thrown error.
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return
  state.lat = lat
  state.lon = lon
}

export function getState() {
  return { ...state }
}

export function onTick(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function sample() {
  return {
    coords: {
      latitude: state.lat,
      longitude: state.lon,
      accuracy: 8,
      altitude: null,
      altitudeAccuracy: null,
      heading: state.speed > 0 ? 0 : null,
      // Reported speed, so the detector never has to derive one. A real phone
      // does the same whenever it can.
      speed: state.speed,
    },
    timestamp: Date.now(),
  }
}

function tick() {
  // Due north, one second at a time. Latitude is the simple axis: 111,320 m
  // per degree everywhere, so a straight drive needs no projection.
  state.lat += state.speed / 111320
  const s = sample()
  watchers.forEach(cb => { try { cb(s) } catch { /* a watcher must not stop the clock */ } })
  listeners.forEach(fn => fn(getState()))
}

export function installFakeGeolocation() {
  const geo = navigator.geolocation || (navigator.geolocation = {})

  // Grab the real fix before the patch goes in, then move the simulation to
  // it. Asynchronous on purpose: waiting for GPS before the app mounts would
  // hold up first paint for as long as the device feels like taking, and the
  // fallback is a perfectly good place to start from in the meantime.
  const realGetCurrentPosition = geo.getCurrentPosition?.bind(geo)
  const located = new Promise(resolve => {
    if (!realGetCurrentPosition) return resolve()
    realGetCurrentPosition(
      ({ coords }) => { teleport(coords.latitude, coords.longitude); resolve() },
      () => resolve(), // refused or unavailable: stay on the fallback
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    )
  })

  geo.watchPosition = success => {
    const id = nextId++
    watchers.set(id, success)
    if (!timer) timer = setInterval(tick, 1000)
    success(sample())
    return id
  }
  geo.clearWatch = id => {
    watchers.delete(id)
    if (!watchers.size && timer) { clearInterval(timer); timer = null }
  }
  // Answered once the real fix has landed, so the screen that asks "where am
  // I" gets the right answer rather than the fallback. The map shows its
  // default view until then — exactly what the unpatched app does while the
  // device is still working it out.
  geo.getCurrentPosition = success => { located.then(() => success(sample())) }
}
