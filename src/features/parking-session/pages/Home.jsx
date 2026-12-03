import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { MapContainer, TileLayer, Marker, useMap } from 'react-leaflet'
import { getProfile, getActiveSession, getSettings, saveSettings, getLastPos, setLastPos } from '../../../services/storage'
import { rateForSession, rateForZone, nearbyZones, zoneForPoint, formatEuro } from '../../../services/tariffs'
import { loadZones } from '../../../utils/zones'
import { tariffHint } from '../../../utils/tariffText'
import { searchZones } from '../../../utils/zoneSearch'
import { chargePointsAvailable } from '../../../services/charging'
import { geocode } from '../../../services/geolocation'
import { requestPermission } from '../../../services/notifications'
import { TILE_URL, TILE_ATTRIBUTION, userIcon, isLatLng } from '../../../utils/map'
import BottomNav from '../../../components/layout/BottomNav'
import PlateBadge from '../../../components/common/PlateBadge'
import ParkingZones from '../../parking-zones/components/ParkingZones'
import ZonePicker from '../../parking-zones/components/ZonePicker'
import CheaperNearby from '../../parking-zones/components/CheaperNearby'
import ChargePoints from '../../charging/components/ChargePoints'
import NavigateSheet from '../../../components/common/NavigateSheet'
import PurposeToggle from '../components/PurposeToggle'
import VehiclePicker from '../components/VehiclePicker'
import { vehicleList, defaultPlate } from '../../../utils/vehicles'
import { startSession } from '../startSession'
import { IconPlay, IconLocate, IconSearch, IconBolt, IconNavigate } from '../../../components/common/Icons'

// Only reached on a device that has never had a fix: otherwise the map opens
// where it last saw the driver, so a cold start does not flash a city they
// are nowhere near while the GPS is still answering.
const DEFAULT_CENTER = [51.9225, 4.47917] // Rotterdam
const GEO_OPTS = { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }

// How far to look for zones to offer in the picker. Wider than the slack that
// decides free vs unknown: someone correcting us knows where they parked, and
// the outline they belong to may sit further off than we would ever infer.
const PICKER_RADIUS_M = 150
// Opening the picker by hand casts a wider net than the automatic one: the
// driver is telling us our answer is wrong, and the zone they mean may well
// be further off than the radius we would volunteer a suggestion from.
const PICKER_WIDE_M = 750

// States in which starting a session costs nothing (shown in green).
const FREE_STATES = new Set(['permit', 'free', 'evening'])


// Resolves to { pos, accuracy } — the error radius travels with the fix because
// the tariff lookup needs it to decide whether "no zone here" is trustworthy.
function getCurrentPosition() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const pos = [coords.latitude, coords.longitude]
        resolve(isLatLng(pos) ? { pos, accuracy: coords.accuracy ?? null } : null)
      },
      () => resolve(null),
      GEO_OPTS
    )
  })
}

function FlyToLocation({ position }) {
  const map = useMap()
  useEffect(() => {
    if (!position) return
    if (!isLatLng(position)) { console.warn('ParkMatiq: ignored bad position', position); return }
    map.flyTo(position, 16, { duration: 1.2 })
  }, [position])
  return null
}

// Exposes an imperative recenter handler so the button (rendered outside the
// map) can fly back to the user's location on demand.
function MapController({ recenterRef, centerRef }) {
  const map = useMap()
  useEffect(() => {
    recenterRef.current = pos => {
      if (!isLatLng(pos)) { console.warn('ParkMatiq: ignored bad recenter', pos); return }
      map.flyTo(pos, 16, { duration: 1 })
    }
    centerRef.current = () => {
      const c = map.getCenter()
      return [c.lat, c.lng]
    }
  }, [map])
  return null
}

export default function Home() {
  const navigate = useNavigate()
  const [profile,  setProfile]  = useState(null)
  // Read once: this is the map's initial view, and recomputing it after mount
  // would fight FlyToLocation for the camera.
  const [openAt] = useState(() => getLastPos() || DEFAULT_CENTER)
  const [location, setLocation] = useState(null)
  const [accuracy, setAccuracy] = useState(null)
  const [active,   setActive]   = useState(null)
  const [locEnabled, setLocEnabled] = useState(true)
  const [starting, setStarting] = useState(false)
  const [query,     setQuery]     = useState('')
  const [searchPos, setSearchPos] = useState(null)
  const [searchLabel, setSearchLabel] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const [tariffHere, setTariffHere] = useState(null)
  // Zones near enough to be the real answer, and the one the driver picked when
  // our own verdict was wrong. A pick outranks the fix until the car moves.
  const [zoneOptions, setZoneOptions] = useState([])
  const [pickedZone, setPickedZone] = useState(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [showCharging, setShowCharging] = useState(false)
  const [navDest, setNavDest] = useState(null)
  const [purpose, setPurpose] = useState(() => getSettings().sessionPurpose)
  const [vehicles, setVehicles] = useState([])
  const [plate, setPlate] = useState(null)
  const recenterRef = useRef(null)
  const centerRef = useRef(null)
  // Zones whose number or name matches the search, e.g. "50" or "Zone 50".
  const [zoneResults, setZoneResults] = useState([])
  // Where the driver says the car is, while pin mode is on (null otherwise).
  const [focusZone, setFocusZone] = useState(null)
  // Where the driver pointed when they picked a zone. Null for a pick from the
  // list, which names a zone without naming a spot in it.
  const [pickedPos, setPickedPos] = useState(null)

  // Show what parking costs here *before* the user starts, so a free spot is
  // never mistaken for a paid one.
  useEffect(() => {
    if (!location) {
      setTariffHere(null)
      setZoneOptions([])
      setPickedZone(null)
      return
    }
    let alive = true
    // A new fix invalidates an earlier correction — it was made about a spot
    // the car is no longer at.
    setPickedZone(null)
    Promise.all([
      rateForSession(location[0], location[1], getSettings().permitZones, { accuracy }),
      nearbyZones(location[0], location[1], PICKER_RADIUS_M),
    ]).then(([t, opts]) => {
      if (!alive) return
      setTariffHere(t)
      setZoneOptions(opts)
    })
    return () => { alive = false }
  }, [location, accuracy])

  useEffect(() => {
    const p = getProfile()
    if (!p) { navigate('/login', { replace: true }); return }
    if (!getSettings().onboardingDone) { navigate('/onboarding', { replace: true }); return }
    setProfile(p)
    setVehicles(vehicleList(p, getSettings()))
    setPlate(defaultPlate(p, getSettings()))
    setActive(getActiveSession())
    setLocEnabled(getSettings().location)
    setShowCharging(!!getSettings().showCharging)

    if (getSettings().location) {
      navigator.geolocation?.getCurrentPosition(
        ({ coords }) => {
          const pos = [coords.latitude, coords.longitude]
          if (!isLatLng(pos)) return
          setLocation(pos)
          setAccuracy(coords.accuracy ?? null)
          setLastPos(pos)
        },
        () => {},
        GEO_OPTS
      )
    }
  }, [])

  async function handleStart() {
    setStarting(true)
    await requestPermission()
    // Capture a fix at tap time so the session map works even if the prefetch
    // hadn't resolved yet. Respects the location toggle in Settings.
    const settings = getSettings()
    let pos = null, acc = null
    if (settings.location) {
      if (location) {
        pos = location
        acc = accuracy
      } else {
        const fix = await getCurrentPosition()
        if (fix) { pos = fix.pos; acc = fix.accuracy }
      }
    }
    // A zone the driver picked wins over the fix — they can read the sign and
    // we cannot. Otherwise resolve from the parked location, passing the fix's
    // error radius: clear of every paid zone the session is free (€0), but close
    // to one the answer is 'unknown' rather than a promise of free parking. We
    // never fall back to an invented rate either way. The zone's weekly windows
    // travel with the session so the cost stops accruing when paid hours end,
    // whatever the zone data says later.
    const t = pickedZone
      ? rateForZone(pickedZone, settings.permitZones)
      : await rateForSession(
          pos?.[0] ?? null, pos?.[1] ?? null, settings.permitZones, { accuracy: acc }
        )
    startSession({ plate, purpose, pos, t, zonePicked: !!pickedZone })
    navigate('/session')
  }

  async function handleSearch(e) {
    e.preventDefault()
    const q = query.trim()
    if (!q || searching) return
    setSearching(true)
    setSearchErr('')
    setSearchLabel('')
    setSearchPos(null)
    setZoneResults([])
    // Zones near the map centre first: "Zone 10" exists in many municipalities.
    const zones = await searchZones(q, centerRef.current?.() ?? location)
    setZoneResults(zones)
    // A zone number from a sign ("50") is not an address — don't also fly the
    // map to whatever the geocoder makes of it.
    const exactZone = zones.length > 0 && /^(zones*)?[w-]{1,8}$/i.test(q) && /d/.test(q)
    const result = exactZone ? null : await geocode(q)
    setSearching(false)
    if (result) {
      setSearchPos(result.pos)
      setSearchLabel(result.label)
      recenterRef.current?.(result.pos)
    } else if (!zones.length) {
      setSearchErr('Geen locatie of zone gevonden')
    }
  }

  // Choosing a zone by pointing at it: from the search results, or from
  // "Parkeer hier" on a zone's popup. Both resolve the zone under that point
  // and select it, which is what dragging a pin there used to accomplish.
  async function selectZoneAt(pos) {
    recenterRef.current?.(pos)
    if (active) return
    const data = await loadZones()
    const zone = data && zoneForPoint(pos[0], pos[1], data)
    if (zone) handlePickZone(zone, pos)
  }

  function pickZoneResult(z) {
    setZoneResults([])
    selectZoneAt(z.point)
  }

  // Always available, because "the zone is wrong" does not wait for a zone to
  // happen to be within the suggestion radius. Widens the search when the
  // automatic list came back empty.
  async function openPicker() {
    if (!zoneOptions.length && location) {
      const wide = await nearbyZones(location[0], location[1], PICKER_WIDE_M)
      setZoneOptions(wide)
    }
    setPickerOpen(true)
  }

  // Back to the GPS verdict, discarding the driver's correction.
  function clearPickedZone() {
    setPickedZone(null)
    setPickedPos(null)
    if (!location) { setTariffHere(null); return }
    rateForSession(location[0], location[1], getSettings().permitZones, { accuracy })
      .then(setTariffHere)
  }

  // The driver overriding our verdict. Price it immediately so the sheet shows
  // what the correction actually costs before they commit to it.
  function handlePickZone(zone, pos = null) {
    setPickedZone(zone)
    setPickedPos(pos)
    setTariffHere(rateForZone(zone, getSettings().permitZones))
    setPickerOpen(false)
  }

  function toggleCharging() {
    const next = !showCharging
    setShowCharging(next)
    saveSettings({ showCharging: next })
  }

  async function handleRecenter() {
    if (location) recenterRef.current?.(location)
    const fresh = await getCurrentPosition()
    if (fresh) {
      setLocation(fresh.pos)
      setAccuracy(fresh.accuracy)
      recenterRef.current?.(fresh.pos)
    }
  }

  if (!profile) return null

  return (
    <div className="screen screen-home">
      <div className="map-full">
        <MapContainer
          center={openAt}
          zoom={13}
          zoomControl={false}
        >
          <TileLayer url={TILE_URL} attribution={TILE_ATTRIBUTION} />
          <ParkingZones
            onNavigate={setNavDest}
            onPark={active ? null : selectZoneAt}
            here={tariffHere?.zoneId ? { zoneId: tariffHere.zoneId, municipality: tariffHere.municipality } : null}
            focus={focusZone}
          />
          {showCharging && <ChargePoints onNavigate={setNavDest} />}
          <FlyToLocation position={location} />
          <MapController recenterRef={recenterRef} centerRef={centerRef} />
          {location && <Marker position={location} icon={userIcon} />}
          {searchPos && <Marker position={searchPos} />}
        </MapContainer>
        {location && (
          <button
            className="map-recenter"
            onClick={handleRecenter}
            aria-label="Naar mijn locatie"
          >
            <IconLocate size={20} />
          </button>
        )}
        {chargePointsAvailable && (
          <button
            className={`map-charging${showCharging ? ' on' : ''}`}
            onClick={toggleCharging}
            aria-pressed={showCharging}
            aria-label="Laadpunten tonen"
          >
            <IconBolt size={20} />
          </button>
        )}
        <div className="zone-legend">
          <span><i style={{ background: '#4ADE80' }} />tot €1</span>
          <span><i style={{ background: '#FBBF24' }} />€1–2,50</span>
          <span><i style={{ background: '#FB923C' }} />€2,50–4</span>
          <span><i style={{ background: '#E5484D' }} />€4+</span>
          <span><i style={{ background: '#9AA3B8' }} />onbekend</span>
          <em>Tarieven indicatief · demo</em>
        </div>
      </div>

      <div className="topbar">
        <div className="chip-logo"><span>P</span>ParkMatiq</div>
        <div className="avatar">{profile.name?.charAt(0).toUpperCase() || 'P'}</div>
      </div>

      <form className="map-search" onSubmit={handleSearch}>
        <div className="map-search-field">
          <IconSearch size={18} />
          <input
            value={query}
            onChange={e => { setQuery(e.target.value); setSearchErr('') }}
            placeholder="Zoek een straat, plaats of zone…"
            enterKeyHint="search"
            aria-label="Zoek locatie"
          />
          {query && (
            <button
              type="button"
              className="map-search-clear"
              onClick={() => { setQuery(''); setSearchPos(null); setSearchErr(''); setSearchLabel(''); setZoneResults([]) }}
              aria-label="Wissen"
            >✕</button>
          )}
        </div>
        {searching && <span className="map-search-status">Zoeken…</span>}
        {!searching && zoneResults.length > 0 && (
          <div className="map-search-zones">
            {zoneResults.map(z => (
              <button
                key={`${z.municipality}|${z.desc}`}
                type="button"
                className="map-search-zone"
                onClick={() => pickZoneResult(z)}
              >
                <span className="map-search-zone-p">P</span>
                <span className="map-search-zone-name">{z.desc}</span>
                <span className="map-search-zone-meta">
                  {z.municipality}{z.maxRate ? ` · tot ${formatEuro(z.maxRate)}/uur` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
        {searchErr && <span className="map-search-status err">{searchErr}</span>}
        {!searching && !searchErr && searchLabel && (
          <span className="map-search-status found">
            <span className="search-found-label">{searchLabel}</span>
            <button
              type="button"
              className="search-nav-btn"
              onClick={() => setNavDest({ lat: searchPos[0], lon: searchPos[1], label: searchLabel })}
            >
              <IconNavigate size={13} /> Navigeer
            </button>
          </span>
        )}
      </form>

      <div className="sheet">
        <div className="sheet-handle" />
        {!active && vehicles.length > 1 ? (
          <VehiclePicker vehicles={vehicles} value={plate} onChange={setPlate} />
        ) : (
          <div className="vehicle-row">
            <div className="vehicle-id">
              {/* A running session shows the car it was started for. */}
              <PlateBadge plate={active?.plate ?? plate} />
              <div className="vehicle-meta">
                <span className="vehicle-label">Voertuig</span>
                <span className="vehicle-name">
                  {vehicles.find(v => v.plate === (active?.plate ?? plate))?.label || profile.name}
                </span>
              </div>
            </div>
          </div>
        )}
        {active ? (
          <button
            className="btn btn-yellow"
            onClick={() => navigate('/session')}
          >
            <span className="live-dot" /> Naar actieve sessie
          </button>
        ) : (
          <>
            {tariffHere && (
              <p className={`start-hint${FREE_STATES.has(tariffHere.tariff) ? ' free' : ''}`}>
                {pickedZone && <span className="zone-picked-tag">Zelf gekozen</span>}
                {tariffHint(tariffHere)}
              </p>
            )}
            {/* Only where a rate actually applies now: nothing to beat in a
                permit zone, outside paid hours, or where the tariff is
                unknown. */}
            {tariffHere && !FREE_STATES.has(tariffHere.tariff) && tariffHere.rate > 0 && (
              <CheaperNearby
                lat={(pickedPos ?? location)?.[0]}
                lon={(pickedPos ?? location)?.[1]}
                zone={pickedZone}
                onShow={setFocusZone}
              />
            )}
            {/* Correcting a wrong verdict is a choice between named zones, not
                a map-dragging exercise: tap a zone, or pick from the list. */}
            <div className="zone-pick-links">
              <button className="zone-pick-link" onClick={openPicker}>
                {pickedZone ? 'Andere zone kiezen' : 'Klopt de zone niet? Kies een zone'}
              </button>
              {pickedZone && (
                <button className="zone-pick-link" onClick={clearPickedZone}>Terug naar GPS-locatie</button>
              )}
            </div>
            <PurposeToggle value={purpose} onChange={setPurpose} />
            <button
              className="btn btn-yellow"
              onClick={handleStart}
              disabled={starting}
            >
              <IconPlay size={16} />
              {starting ? 'Bezig…' : 'Start parkeren'}
            </button>
            {!locEnabled && (
              <p className="start-hint">Locatie staat uit — het tarief kan niet worden bepaald.</p>
            )}
          </>
        )}
        <BottomNav active="home" />
      </div>

      <NavigateSheet destination={navDest} onClose={() => setNavDest(null)} />

      <ZonePicker
        open={pickerOpen}
        zones={zoneOptions}
        selected={pickedZone}
        onPick={handlePickZone}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  )
}
