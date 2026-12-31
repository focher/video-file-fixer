/**
 * The update gate, through the app rather than through the function.
 *
 * `tests/updates.test.ts` holds `busyReason` to its answers. This holds the
 * app to *asking* it. The two are different failures and only the second one
 * loses a film: a gate nothing calls is a gate that is open, and the shape of
 * that bug — a correct, well-tested unit wired to nothing — is one this
 * project has shipped before.
 *
 * So these drive the real App: a real job arrives over the real `jobs.onUpdate`
 * channel, the real About dialog is opened the way the menu opens it, and the
 * assertion is on the button somebody would actually click.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import App from '../../src/renderer/src/App.js'
import type { Job } from '../../src/shared/types.js'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults.js'

vi.mock('../../src/renderer/src/library.js', async (original) => ({
  ...(await original<typeof import('../../src/renderer/src/library.js')>()),
  loadLibrary: async () => [],
  writeLibrary: async () => undefined
}))

afterEach(cleanup)

function job(state: Job['state']): Job {
  return {
    id: `job-${state}`,
    sourcePath: '/in/Film.mkv',
    outputPath: '/out/Film.mp4',
    strategy: 'remux',
    mode: 'safe-remux',
    state,
    progress: { fraction: 0.4 },
    command: [],
    log: []
  } as unknown as Job
}

/**
 * The bridge, with the three channels these tests actually use live and
 * everything else answering with nothing.
 */
function bridge(): {
  api: unknown
  showAbout: () => void
  sendJob: (job: Job) => void
} {
  let aboutListener: (() => void) | undefined
  let jobListener: ((job: Job) => void) | undefined

  const supplied: Record<string, Record<string, unknown>> = {
    app: {
      about: async () => ({
        version: '0.0.0',
        packaged: true,
        tauri: '2',
        webview: 'test',
        platform: 'darwin',
        arch: 'aarch64',
        systemVersion: '15',
        userDataPath: '/tmp/x'
      }),
      initialPaths: async () => [],
      checkForUpdate: async () => ({ version: '1.1.0' }),
      installUpdate: async () => undefined,
      onShowAbout: (listener: () => void) => {
        aboutListener = listener
        return () => undefined
      }
    },
    jobs: {
      onUpdate: (listener: (job: Job) => void) => {
        jobListener = listener
        return () => undefined
      }
    },
    settings: { get: async () => DEFAULT_SETTINGS },
    overrides: { get: async () => ({}) },
    environment: { get: async () => ({ ready: true }) },
    intake: { list: async () => [], sync: async () => undefined }
  }

  const groups = new Map<string, unknown>()
  const api = new Proxy(
    {},
    {
      get: (_target, group: string) => {
        if (!groups.has(group)) {
          groups.set(
            group,
            new Proxy(supplied[group] ?? {}, {
              get: (own, name: string) =>
                name in own
                  ? (own as Record<string, unknown>)[name]
                  : name.startsWith('on')
                    ? () => () => undefined
                    : () => Promise.resolve(undefined)
            })
          )
        }
        return groups.get(group)
      }
    }
  )

  return {
    api,
    showAbout: () => aboutListener?.(),
    sendJob: (one: Job) => jobListener?.(one)
  }
}

async function openAbout(): Promise<ReturnType<typeof bridge>> {
  const wired = bridge()
  ;(window as unknown as { videofilefixer: unknown }).videofilefixer = wired.api
  render(<App />)
  // The check runs at launch; wait for it to have found the offer.
  await waitFor(() => expect(wired.showAbout).toBeDefined())
  return wired
}

describe('the About panel offers the update it found', () => {
  it('shows it, and offers to install while nothing is running', async () => {
    const wired = await openAbout()
    wired.showAbout()
    await waitFor(() => expect(screen.getByText('1.1.0 is available')).toBeTruthy())
    const install = screen.getByRole('button', { name: /Install and restart/ })
    expect((install as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('the gate holds when the app is busy', () => {
  it('refuses while a repair is running, and says so', async () => {
    const wired = await openAbout()
    wired.sendJob(job('running'))
    wired.showAbout()
    await waitFor(() => expect(screen.getByText('1.1.0 is available')).toBeTruthy())

    const install = screen.getByRole('button', { name: /Install and restart/ })
    expect((install as HTMLButtonElement).disabled).toBe(true)
    // The reason is on screen, not only in the title attribute: a disabled
    // button that does not say why is the thing people file bugs about.
    expect(screen.getByText(/1 repair is running/)).toBeTruthy()
  })

  it('refuses while a repair is only queued', async () => {
    const wired = await openAbout()
    wired.sendJob(job('queued'))
    wired.showAbout()
    await waitFor(() => expect(screen.getByText('1.1.0 is available')).toBeTruthy())
    const install = screen.getByRole('button', { name: /Install and restart/ })
    expect((install as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/waiting in the queue/)).toBeTruthy()
  })

  it('allows it again once that repair is over', async () => {
    const wired = await openAbout()
    wired.sendJob(job('running'))
    wired.showAbout()
    await waitFor(() => expect(screen.getByText('1.1.0 is available')).toBeTruthy())
    expect((screen.getByRole('button', { name: /Install and restart/ }) as HTMLButtonElement).disabled).toBe(
      true
    )

    // Same id, now finished: the queue is empty and the gate opens.
    wired.sendJob({ ...job('running'), state: 'done' })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: /Install and restart/ }) as HTMLButtonElement).disabled
      ).toBe(false)
    )
  })
})
