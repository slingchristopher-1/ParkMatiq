// "There is a cheaper zone next to this one" — said before parking, not after.
//
// The history screen has priced this walk retrospectively for a while. Saying
// it here is the same lookup at the only moment the driver can still act on
// it. Silent unless the zone next door is genuinely cheaper and genuinely
// adjacent: a suggestion that sends someone on a pointless walk costs more
// trust than it saves money.
//
// Answers for whichever zone the start panel is currently pricing. Usually
// that is the one the driver is standing in, but picking a zone on the map or
// from the list repoints it — otherwise it would quietly keep comparing
// against where the phone happens to be, which is not where they are going.

import { useEffect, useState } from 'react'
import { cheaperZoneAt, cheaperZoneNextTo } from '../../../utils/insights'
import { loadZones } from '../../../utils/zones'
import { formatEuro } from '../../../services/tariffs'

export default function CheaperNearby({ lat, lon, zone, onShow }) {
  const [alt, setAlt] = useState(null)
  const zoneKey = zone ? `${zone.areaid}|${zone.municipality || ''}` : null

  useEffect(() => {
    let live = true
    setAlt(null)
    if (!zone && (lat == null || lon == null)) return
    const from = lat != null && lon != null ? [lat, lon] : null
    // The polygons are several MB and load lazily, so this fills in after the
    // rest of the screen rather than holding it up.
    loadZones().then(data => {
      if (!live || !data) return
      setAlt(zone
        ? cheaperZoneNextTo(zone, data, from)
        : cheaperZoneAt(lat, lon, data))
    })
    return () => { live = false }
  }, [lat, lon, zoneKey])

  if (!alt) return null

  const saving = alt.hereRate - alt.rate
  const walk = alt.metres === 0 ? 'grenst hieraan' : `${alt.metres} m verderop`

  // Tapping hands the zone to the map, which frames it and opens its own
  // popup — the same "Parkeer hier / Navigeer" any zone gives when tapped.
  // Better one way of acting on a zone than two that drift apart.
  return (
    <button
      type="button"
      className="cheaper-nearby"
      // A fresh object each tap: the same reference would be treated as no
      // change, and the popup would not reopen after being dismissed.
      onClick={() => onShow?.({ ...alt, tappedAt: Date.now() })}
    >
      <span>
        <strong>{formatEuro(saving)}/uur goedkoper</strong> in {alt.label} — {walk}
      </span>
      <span className="cheaper-nearby-sub">
        {formatEuro(alt.rate)}/uur in plaats van {formatEuro(alt.hereRate)}/uur.
        Tik om de zone te zien.
      </span>
    </button>
  )
}
