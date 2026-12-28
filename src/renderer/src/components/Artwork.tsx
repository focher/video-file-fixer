/**
 * A picture a file carries, on screen.
 *
 * Four places show artwork — the file detail pane, the arrivals detail pane
 * and the two metadata dialogs — and two of them show a second picture beside
 * the first, labelled as what is there and what would be written. Written out
 * four times that would be four slightly different layouts and four chances
 * to forget the one thing that actually matters here, which is the object URL.
 *
 * `URL.createObjectURL` hands out a reference that lives as long as the
 * document unless it is revoked. These panes are clicked constantly, so a URL
 * made on every open and never released is a copy of every poster ever looked
 * at, kept until the window closes. It is made and revoked in one effect, so
 * the release cannot drift away from the thing it releases.
 *
 * The bytes arrive as a prop. Nothing here reads a file: whoever owns the
 * host call owns it, and this stays presentation. Pass a value held in state
 * rather than one built during render — a fresh object every render would
 * re-run the effect and rebuild the URL on every render with it.
 */

import React, { useEffect, useState } from 'react'
import type { Artwork as ArtworkBytes } from '@shared/plex/itunes-atoms.js'

/** The row the pictures sit in: one, or two side by side, or none at all. */
export function ArtworkRow({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="artwork-row">{children}</div>
}

export default function Artwork({
  artwork,
  label,
  size = 'tile',
  children
}: {
  /** Nothing to show is the ordinary case — a file with no picture, or a read that failed. */
  artwork?: ArtworkBytes
  /** What this picture is: the caption, and the alt text. */
  label: string
  /**
   * `tile` is the detail panes and the dialogs, captioned. `thumb` is a row in
   * a list, where the row already says which file this is and a caption under
   * every one of them would be three lines of repetition; the label is still
   * carried as the alt text and the tooltip.
   */
  size?: 'tile' | 'thumb'
  /** Room for a control or two beneath the caption. */
  children?: React.ReactNode
}): React.JSX.Element {
  const [url, setUrl] = useState<string>()

  useEffect(() => {
    if (!artwork) {
      setUrl(undefined)
      return
    }
    // Copied into a buffer of its own: a `Uint8Array` may be backed by a
    // `SharedArrayBuffer` as far as the types know, and `Blob` will not take
    // one. A poster is a few hundred kilobytes, so the copy costs nothing.
    const copy = new Uint8Array(artwork.bytes)
    const blob = new Blob([copy], { type: artwork.kind === 'png' ? 'image/png' : 'image/jpeg' })
    const made = URL.createObjectURL(blob)
    setUrl(made)
    return () => {
      URL.revokeObjectURL(made)
    }
  }, [artwork])

  /*
   * No picture is still a place.
   *
   * A file without one, a malformed `covr` and a read that could not be made
   * all land here, and none of them is a failure — but none of them is
   * nothing on screen either. A file with no artwork is exactly the file
   * somebody wants to give one to, so the slot and its label stay, which is
   * where the control to do that will go. The same box covers the frame
   * between the bytes arriving and the object URL being made, so the picture
   * appears in a space already the right width.
   */
  if (!artwork || !url) {
    return (
      <figure className={size === 'thumb' ? 'artwork thumb empty' : 'artwork empty'}>
        <div className="artwork-blank" title={label}>
          {size === 'tile' ? 'No picture' : null}
        </div>
        {size === 'tile' ? <figcaption>{label}</figcaption> : null}
        {children}
      </figure>
    )
  }

  return (
    <figure className={size === 'thumb' ? 'artwork thumb' : 'artwork'}>
      <img src={url} alt={label} title={label} />
      {size === 'tile' ? <figcaption>{label}</figcaption> : null}
      {children}
    </figure>
  )
}
