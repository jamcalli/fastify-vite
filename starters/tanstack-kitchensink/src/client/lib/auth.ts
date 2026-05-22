import type { QueryClient } from '@tanstack/react-query'
import { sendJSON } from './fetch.ts'

export const authQueryKey = ['authenticated'] as const

// queryFn for client-side navigations; SSR reads the primed value instead
export async function fetchSession(): Promise<boolean> {
  const res = await fetch('/api/session')
  const { authenticated } = await res.json()
  return authenticated
}

// Cookie persists across reloads; setQueryData flips the cache for instant UI
export async function authenticate(queryClient: QueryClient) {
  await sendJSON('/api/authenticate', { method: 'POST' })
  queryClient.setQueryData(authQueryKey, true)
}

export async function logout(queryClient: QueryClient) {
  await sendJSON('/api/logout', { method: 'POST' })
  queryClient.setQueryData(authQueryKey, false)
}
