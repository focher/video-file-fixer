/** Time display helpers shared by the UI. */

/** How long ago a timestamp was, e.g. "just now", "5 min ago", "3 h ago", "2 d ago". */
export function formatAgo(timestamp: number | undefined, now: number): string {
  if (timestamp == null || !Number.isFinite(timestamp)) return '—'
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return `${Math.floor(hours / 24)} d ago`
}

/**
 * A stopwatch reading for something still running: "0:42", "12:05", "1:04:17".
 *
 * Minutes and seconds always, hours only once there are any, so a number that
 * is being watched does not change width every time it ticks past a boundary.
 */
export function formatStopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const tail = `${String(minutes).padStart(hours > 0 ? 2 : 1, '0')}:${String(seconds).padStart(2, '0')}`
  return hours > 0 ? `${hours}:${tail}` : tail
}

/**
 * How long something took, for a sentence: "38 seconds", "4 min 12 s", "2 h 5 min".
 *
 * Coarser the longer it ran, which is how anybody would say it: the seconds
 * matter in a half-minute job and nobody reads them in a two-hour one.
 */
export function formatTaken(ms: number): string {
  // Read before rounding: half a second rounds up to one, and "1 second" for
  // something that did not take one is a small lie told very often.
  if (ms < 1000) return 'under a second'
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 60) return `${total} second${total === 1 ? '' : 's'}`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

/**
 * What is left of a run, from how long it has taken and how far it has got.
 *
 * Nothing is said until a twentieth of the way in: the first moments of a
 * transcription are the model loading, and a figure extrapolated from them
 * says four hours and then immediately says twenty minutes, which is worse
 * than saying nothing. `undefined` means exactly that — say nothing.
 */
export function remainingFrom(elapsedMs: number, fraction: number | undefined): number | undefined {
  if (fraction === undefined || !Number.isFinite(fraction)) return undefined
  if (fraction < 0.05 || fraction >= 1) return undefined
  return (elapsedMs / fraction) * (1 - fraction)
}
