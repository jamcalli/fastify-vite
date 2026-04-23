/// <reference lib="dom" />

export interface PreloadRecoveryOptions {
  storageKey?: string
  windowMs?: number
}

let installed = false
let lastReloadAt = 0

// Blocked storage throws on access, so the timestamp also lives in memory for this page
function readLastReload(storageKey: string): number {
  try {
    return Number(sessionStorage.getItem(storageKey) ?? 0)
  } catch {
    return lastReloadAt
  }
}

function writeLastReload(storageKey: string, at: number): void {
  lastReloadAt = at
  try {
    sessionStorage.setItem(storageKey, String(at))
  } catch {}
}

// A deploy rotates chunk hashes out from under open tabs; a reload picks up the new names
export function installPreloadRecovery(options: PreloadRecoveryOptions = {}): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const storageKey = options.storageKey ?? '@fastify/tanstack:chunk-reload'
  const windowMs = options.windowMs ?? 30_000
  window.addEventListener('vite:preloadError', (event) => {
    // A second failure inside the window falls through to the router error boundary
    if (Date.now() - readLastReload(storageKey) < windowMs) return
    writeLastReload(storageKey, Date.now())
    event.preventDefault()
    window.location.reload()
  })
}
