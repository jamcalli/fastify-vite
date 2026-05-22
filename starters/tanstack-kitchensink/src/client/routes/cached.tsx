import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/cached')({
  head: () => ({ meta: [{ title: 'Buffered Rendering' }] }),
  loader: ({ context }) =>
    context.queryClient.ensureQueryData({
      queryKey: ['renderedAt'],
      queryFn: fetchRenderedAt,
    }),
  pendingComponent: () => <p>Loading…</p>,
  component: Cached,
})

async function fetchRenderedAt(): Promise<string> {
  const res = await fetch('/api/rendered-at')
  const { renderedAt } = await res.json()
  return renderedAt
}

function Cached() {
  const { data: renderedAt } = useSuspenseQuery({
    queryKey: ['renderedAt'],
    queryFn: fetchRenderedAt,
  })
  return (
    <>
      <h2>Buffered Rendering</h2>
      <p>
        This page was rendered at <code>{renderedAt}</code>.
      </p>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        The sibling <code>cached.server.ts</code> sets <code>render: 'buffered'</code>: the full
        tree renders into a single response body, and the renderer replaces the CSP{' '}
        <code>script-src</code> nonce with <code>sha256</code> hashes of the inline scripts it
        actually sent. Nonces are per-request, so nonce-authorized HTML can never be cached; hashes
        authorize the same scripts no matter who replays the response.
      </p>
      <p>
        That makes this page safe to hold in a shared cache; the sibling also sends{' '}
        <code>cache-control: public, s-maxage=60, stale-while-revalidate=300</code> for CDNs.
      </p>
      <p>
        Hashes only make the CSP replay-safe; the body has to be replay-safe too. That's why this
        route lives outside the <code>_app</code> layout (no theme indicator) and why the auth flag
        is primed only in the subtrees that render it: a publicly cached page must serve identical
        HTML to every user. The sibling also sets <code>overwriteHooks</code>, dropping every
        inherited server hook so root-level per-user state can never reach this route.
      </p>
      <p>
        See <code>curl -sI http://localhost:3005/cached</code>: <code>script-src</code> carries
        hashes and no nonce, while streamed pages like <code>/</code> carry a fresh nonce per
        request.
      </p>
    </>
  )
}
