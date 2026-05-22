import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Outlet } from '@tanstack/react-router'
import { authQueryKey, authenticate, fetchSession } from '../lib/auth.ts'

export const Route = createFileRoute('/_auth')({
  component: AuthLayout,
})

function AuthLayout() {
  const queryClient = useQueryClient()
  // Primed by _auth.server.ts during SSR; client-side navigation fetches instead
  const { data: authenticated } = useQuery({
    queryKey: authQueryKey,
    queryFn: fetchSession,
    staleTime: Number.POSITIVE_INFINITY,
  })
  if (authenticated === undefined) return <p>Checking session…</p>
  if (!authenticated) {
    return (
      <>
        <p>This route needs authentication.</p>
        <button onClick={() => authenticate(queryClient)}>
          Click this button to authenticate.
        </button>
      </>
    )
  }
  return <Outlet />
}
