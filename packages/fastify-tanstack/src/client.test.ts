import { beforeEach, describe, expect, it, vi } from 'vitest'

class FakeWindow extends EventTarget {
  location = { reload: vi.fn() }
}

async function setup() {
  vi.resetModules()
  const fakeWindow = new FakeWindow()
  const store = new Map<string, string>()
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  })
  const { installPreloadRecovery } = await import('./client.ts')
  return { fakeWindow, store, installPreloadRecovery }
}

const preloadError = () => new Event('vite:preloadError', { cancelable: true })

describe('installPreloadRecovery', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('reloads once on a preload error', async () => {
    const { fakeWindow, installPreloadRecovery } = await setup()
    installPreloadRecovery()
    const event = preloadError()
    fakeWindow.dispatchEvent(event)
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('lets a second failure inside the window fall through', async () => {
    const { fakeWindow, installPreloadRecovery } = await setup()
    installPreloadRecovery()
    fakeWindow.dispatchEvent(preloadError())
    const second = preloadError()
    fakeWindow.dispatchEvent(second)
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1)
    expect(second.defaultPrevented).toBe(false)
  })

  it('reloads again once the window has passed', async () => {
    const { fakeWindow, store, installPreloadRecovery } = await setup()
    installPreloadRecovery({ storageKey: 'k', windowMs: 1000 })
    fakeWindow.dispatchEvent(preloadError())
    store.set('k', String(Date.now() - 5000))
    fakeWindow.dispatchEvent(preloadError())
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(2)
  })

  it('installs a single listener across repeated calls', async () => {
    const { fakeWindow, installPreloadRecovery } = await setup()
    installPreloadRecovery()
    installPreloadRecovery()
    fakeWindow.dispatchEvent(preloadError())
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1)
  })

  it('falls back to an in-memory timestamp when storage throws', async () => {
    const { fakeWindow, installPreloadRecovery } = await setup()
    const blocked = () => {
      throw new DOMException('storage blocked', 'SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked })
    installPreloadRecovery()
    const first = preloadError()
    fakeWindow.dispatchEvent(first)
    const second = preloadError()
    fakeWindow.dispatchEvent(second)
    expect(fakeWindow.location.reload).toHaveBeenCalledTimes(1)
    expect(first.defaultPrevented).toBe(true)
    expect(second.defaultPrevented).toBe(false)
  })

  it('is a no-op without a window', async () => {
    vi.resetModules()
    vi.stubGlobal('window', undefined)
    const { installPreloadRecovery } = await import('./client.ts')
    expect(() => installPreloadRecovery()).not.toThrow()
  })
})
