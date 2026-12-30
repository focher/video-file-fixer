/**
 * The Test button beside every connection, driven the way a person drives it.
 *
 * The thing most worth pinning here is not any one probe — those have their
 * own tests — but the **seam**. A registry of eight probes with seven buttons
 * is a feature that passes every test it has and quietly cannot be used for
 * the eighth service, which is exactly the shape of defect this project keeps
 * finding. So the button list is derived from the registry rather than typed
 * out: adding a connection with no button fails here, and so does removing a
 * button for one that still exists.
 *
 * The rest is what somebody actually sees: the button is dead until there is
 * something to test, it says what it is doing while it does it, and the answer
 * — including the long sentence a failure is — stays on screen afterwards.
 */

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConnectionsSection, type SettingsPanelProps } from '../../src/renderer/src/components/SettingsPanel.js'
import { CONNECTIONS, type ConnectionCheck, type ConnectionId } from '@shared/connections.js'
import { DEFAULT_SETTINGS } from '@shared/defaults.js'
import type { AppSettings } from '@shared/types.js'

afterEach(cleanup)

Element.prototype.scrollIntoView = vi.fn()

let answered: ConnectionCheck
let asked: string[]

beforeEach(() => {
  asked = []
  answered = { ok: true, detail: 'It answered.' }
  ;(window as unknown as { videofilefixer: unknown }).videofilefixer = {
    connections: {
      test: async (id: string) => {
        asked.push(id)
        return answered
      }
    }
  }
})

function Harness({ initial }: { initial?: Partial<AppSettings> }): React.JSX.Element {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS, ...initial })
  const props = {
    settings,
    onChange: (patch: Partial<AppSettings>) => setSettings((previous) => ({ ...previous, ...patch })),
    environment: undefined
  } as unknown as SettingsPanelProps
  return <ConnectionsSection {...props} />
}

/** Settings with every connection filled in, so every button is live. */
const everythingSetUp: Partial<AppSettings> = {
  radarrUrl: 'http://radarr.test:7878',
  radarrApiKey: 'key',
  sonarrUrl: 'http://sonarr.test:8989',
  sonarrApiKey: 'key',
  bazarrUrl: 'http://bazarr.test:6767',
  bazarrApiKey: 'key',
  tmdbCredential: 'key',
  tvdbApiKey: 'key',
  openSubtitlesKey: 'key',
  openSubtitlesUsername: 'someone',
  openSubtitlesPassword: 'secret',
  transcriptionEngine: 'groq',
  subtitleTranscriptionCredential: 'token',
  translationEngine: 'anthropic',
  subtitleTranslationCredential: 'token'
}

const row = (id: ConnectionId): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-connection="${id}"]`)
  if (!found) throw new Error(`no Test button for ${id}`)
  return found
}

const buttonFor = (id: ConnectionId): HTMLButtonElement => {
  const found = row(id).querySelector('button')
  if (!found) throw new Error(`no button inside the ${id} row`)
  return found
}

describe('every connection has a way to test it', () => {
  for (const id of Object.keys(CONNECTIONS) as ConnectionId[]) {
    it(`${CONNECTIONS[id].name} has a Test button`, () => {
      render(<Harness initial={everythingSetUp} />)
      expect(buttonFor(id).textContent).toBe('Test')
    })

    it(`${CONNECTIONS[id].name}'s button asks about ${id} and nothing else`, async () => {
      render(<Harness initial={everythingSetUp} />)
      await userEvent.click(buttonFor(id))
      await waitFor(() => expect(asked).toEqual([id]))
    })
  }

  /*
   * The registry is the list, and the panel is held to it. Written as a
   * count so that a button for an id nobody declared fails too — a stray
   * `<TestConnection id="plex" />` would otherwise sit there being pressed
   * and answering "there is no test for that connection".
   */
  it('has exactly as many buttons as there are connections', () => {
    render(<Harness initial={everythingSetUp} />)
    expect(document.querySelectorAll('[data-connection]')).toHaveLength(Object.keys(CONNECTIONS).length)
  })
})

describe('what the button does', () => {
  it('is dead while there is nothing to test, and says why', () => {
    render(<Harness />)
    const button = buttonFor('radarr')
    expect(button.disabled).toBe(true)
    expect(button.title).toContain('Radarr')
  })

  it('comes alive once the address and the key are both there', () => {
    render(<Harness initial={{ radarrUrl: 'http://radarr.test:7878', radarrApiKey: 'key' }} />)
    expect(buttonFor('radarr').disabled).toBe(false)
    // And its tooltip is now what pressing it will do, which is the thing
    // somebody wants to know before pressing a button aimed at a service.
    expect(buttonFor('radarr').title).toBe(CONNECTIONS.radarr.asks)
  })

  it('is still only half-set-up with an address and no key', () => {
    render(<Harness initial={{ radarrUrl: 'http://radarr.test:7878' }} />)
    expect(buttonFor('radarr').disabled).toBe(true)
  })

  it('shows what the service said when it worked', async () => {
    answered = { ok: true, detail: 'Radarr 5.14 answered.' }
    render(<Harness initial={everythingSetUp} />)
    await userEvent.click(buttonFor('radarr'))
    await waitFor(() => expect(row('radarr').textContent).toContain('Radarr 5.14 answered.'))
    expect(row('radarr').textContent).toContain('Works')
  })

  /*
   * The whole reason the button exists. A failure has to say what went
   * wrong *and* what to do, and both have to stay on screen — a result that
   * faded would be unreadable for exactly the long sentences that matter.
   */
  it('shows why it did not work, and what to do about it', async () => {
    answered = { ok: false, detail: 'Radarr refused the key.', hint: 'Check the API key.' }
    render(<Harness initial={everythingSetUp} />)
    await userEvent.click(buttonFor('radarr'))

    await waitFor(() => expect(row('radarr').textContent).toContain('Radarr refused the key.'))
    expect(row('radarr').textContent).toContain('Did not work')
    expect(row('radarr').textContent).toContain('Check the API key.')
    expect(row('radarr').querySelector('.connection-result')?.className).toContain('bad')
  })

  it('reports a bridge that threw rather than going silent', async () => {
    ;(window as unknown as { videofilefixer: { connections: { test: () => Promise<never> } } }).videofilefixer = {
      connections: {
        test: async () => {
          throw new Error('the window went away')
        }
      }
    }
    render(<Harness initial={everythingSetUp} />)
    await userEvent.click(buttonFor('tmdb'))
    await waitFor(() => expect(row('tmdb').textContent).toContain('the window went away'))
  })

  it('keeps each service’s answer to itself', async () => {
    answered = { ok: false, detail: 'Sonarr refused the key.' }
    render(<Harness initial={everythingSetUp} />)
    await userEvent.click(buttonFor('sonarr'))

    await waitFor(() => expect(row('sonarr').textContent).toContain('Sonarr refused the key.'))
    expect(row('radarr').querySelector('.connection-result')).toBeNull()
  })

  it('says it is working while it is', async () => {
    let release: (check: ConnectionCheck) => void = () => undefined
    ;(window as unknown as { videofilefixer: unknown }).videofilefixer = {
      connections: {
        test: () =>
          new Promise<ConnectionCheck>((resolve) => {
            release = resolve
          })
      }
    }
    render(<Harness initial={everythingSetUp} />)
    await userEvent.click(buttonFor('bazarr'))

    await waitFor(() => expect(buttonFor('bazarr').textContent).toBe('Testing…'))
    expect(buttonFor('bazarr').disabled).toBe(true)

    release({ ok: true, detail: 'Bazarr answered.' })
    await waitFor(() => expect(buttonFor('bazarr').textContent).toBe('Test'))
  })
})

describe('the two rows whose connection depends on an engine', () => {
  /*
   * Whisper on this machine is not a connection: it is two files on this
   * disk. The button has to be dead for it, or pressing it reports a
   * network failure for something that was never going to use the network.
   */
  it('cannot test speech-to-text while Whisper is running locally', () => {
    render(<Harness initial={{ transcriptionEngine: 'whisper-local', subtitleTranscriptionCredential: 'token' }} />)
    expect(buttonFor('transcription').disabled).toBe(true)
  })

  it('can test it once a hosted service is chosen and given a token', () => {
    render(<Harness initial={{ transcriptionEngine: 'groq', subtitleTranscriptionCredential: 'token' }} />)
    expect(buttonFor('transcription').disabled).toBe(false)
  })

  /*
   * The mirror image: Ollama runs locally but is still reached over HTTP,
   * so it is testable with no key at all — which is the one case a "has a
   * key" rule would have got wrong.
   */
  it('can test a local Ollama, which needs no key but is still a connection', () => {
    render(<Harness initial={{ translationEngine: 'ollama', subtitleTranslationCredential: '' }} />)
    expect(buttonFor('translation').disabled).toBe(false)
  })

  it('cannot test a hosted translation engine with no key', () => {
    render(<Harness initial={{ translationEngine: 'anthropic', subtitleTranslationCredential: '' }} />)
    expect(buttonFor('translation').disabled).toBe(true)
  })
})

describe('the remote host, which had the only Test button before these', () => {
  it('still has its own, and is not counted among them', () => {
    render(<Harness initial={{ remoteHost: 'plex@nas.local' }} />)
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeDefined()
    expect(document.querySelector('[data-connection="remote"]')).toBeNull()
  })
})
