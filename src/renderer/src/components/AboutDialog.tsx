/**
 * About: what is running, in enough detail to answer a bug report.
 *
 * The version alone is rarely the answer to "why does it behave differently on
 * your machine?" — the ffmpeg build and where it came from usually are, so
 * they are here beside it, and `Copy details` puts the lot on the clipboard.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { AboutInfo, EnvironmentInfo } from '@shared/types.js'
import { PRODUCT_NAME, RELEASES_URL, aboutRows, buildAboutText, versionLine } from '@shared/about.js'
import { type UpdateState, describeUpdate } from '@shared/updates.js'
import TvdbCredit from './TvdbCredit.js'

export default function AboutDialog({
  about,
  environment,
  onClose,
  onWhatsNew,
  update,
  updateBlockedBy,
  onCheckForUpdate,
  onInstallUpdate
}: {
  about?: AboutInfo
  environment?: EnvironmentInfo
  onClose: () => void
  /** Opens the release notes for this version; absent when there are none. */
  onWhatsNew?: () => void
  /** Where the check has got to. Absent in a build with no updater. */
  update?: UpdateState
  /**
   * Why installing is refused right now, if it is.
   *
   * Passed in rather than worked out here: the rule is about the repair
   * queue and the arrivals conveyor, neither of which this dialog can see,
   * and it is shown rather than merely obeyed — a greyed-out button that
   * does not say why is the thing people file bugs about.
   */
  updateBlockedBy?: string
  onCheckForUpdate?: () => void
  onInstallUpdate?: () => void
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const closeButton = useRef<HTMLButtonElement>(null)

  // Escape closes, as every other dialog on both platforms does. Bound to the
  // window rather than the panel so it works wherever focus happens to be.
  // Focus on mount only: see the note in MetadataDialog. Keyed on `onClose`,
  // which parents pass as an inline arrow, this stole focus back on every
  // render of the parent.
  useEffect(() => {
    closeButton.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const copy = useCallback(async () => {
    if (!about) return
    try {
      await navigator.clipboard.writeText(buildAboutText(about, environment))
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard can be refused; everything is on screen to select by hand.
      setCopied(false)
    }
  }, [about, environment])

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="dialog about"
        role="dialog"
        aria-modal="true"
        aria-label={`About ${PRODUCT_NAME}`}
        // The backdrop closes; a click that started inside the panel is not a
        // click on the backdrop, however far the mouse travelled.
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>{PRODUCT_NAME}</h2>
        {about ? (
          <>
            <div className="about-version">{versionLine(about)}</div>
            <dl className="about-rows">
              {aboutRows(about, environment).map((row) => (
                <React.Fragment key={row.label}>
                  <dt>{row.label}</dt>
                  <dd className={row.mono ? 'mono' : undefined}>{row.value}</dd>
                </React.Fragment>
              ))}
            </dl>
          </>
        ) : (
          <div className="muted">Reading version details…</div>
        )}

        {update && onCheckForUpdate ? (
          <div className="about-update">
            <span className={update.kind === 'failed' ? 'warn' : undefined}>{describeUpdate(update)}</span>
            {update.kind === 'available' || update.kind === 'ready' ? (
              <button
                onClick={onInstallUpdate}
                disabled={updateBlockedBy != null}
                title={
                  updateBlockedBy
                    ? `Cannot restart while ${updateBlockedBy}`
                    : 'Download, install and restart into the new version'
                }
              >
                {update.kind === 'ready' ? 'Restart now' : 'Install and restart'}
              </button>
            ) : (
              <button onClick={onCheckForUpdate} disabled={update.kind === 'checking' || update.kind === 'downloading'}>
                Check again
              </button>
            )}
            {updateBlockedBy ? (
              <p className="muted about-note">
                Waiting until the app is idle: {updateBlockedBy}. Installing replaces the program and
                restarts it, and a repair that is interrupted leaves its film under a temporary name.
              </p>
            ) : null}
          </div>
        ) : null}

        <p className="muted about-note">
          MIT licensed. The bundled FFmpeg binaries are GPL builds, and qt-faststart is public
          domain; all are shipped as separate executables and run as subprocesses — see NOTICE.md
          in the repository.
        </p>

        {/*
          Unconditional here, unlike everywhere else it appears.

          Every other site shows it because a TheTVDB answer is on the screen,
          which is what the licence asks for; this one is the backstop that no
          code path can reason its way out of. Somebody who has never ticked
          TheTVDB sees a credit for a service they are not using, which costs
          a line — against a release that could otherwise ship the source with
          its attribution behind a condition that happened to be false.
        */}
        <TvdbCredit className="muted about-note" />

        <div className="about-actions">
          <a href={RELEASES_URL} target="_blank" rel="noreferrer">
            Releases
          </a>
          {onWhatsNew ? (
            <button onClick={onWhatsNew} title="What changed in this version">
              What&rsquo;s new
            </button>
          ) : null}
          <span className="spacer" />
          <button onClick={() => void copy()} disabled={!about} title="Copy these details for a bug report">
            {copied ? 'Copied ✓' : 'Copy details'}
          </button>
          <button ref={closeButton} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
