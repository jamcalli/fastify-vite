import { Await, createFileRoute, Link } from '@tanstack/react-router'
import { Suspense } from 'react'

export const Route = createFileRoute('/_app/full/{-$topic}')({
  head: () => ({ meta: [{ title: 'Full-Tree Rendering' }] }),
  // Same unawaited-promise shape as /streaming; render: 'full' waits it out server-side
  loader: ({ context }) => ({
    value: context
      .fetch('/api/slow-resource')
      .then((res) => res.json())
      .then((data: { value: string }) => data.value),
  }),
  component: FullTree,
})

function FullTree() {
  const { topic } = Route.useParams()
  const { value } = Route.useLoaderData()
  return (
    <>
      <h2>Full-Tree Rendering</h2>
      <p>
        Optional param: <code>{topic ?? '(none)'}</code>
      </p>
      <Suspense fallback={<p>Waiting for the slow resource…</p>}>
        <Await promise={value}>
          {(v) => (
            <p>
              Resolved: <code>{v}</code>
            </p>
          )}
        </Await>
      </Suspense>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        This route uses the exact Suspense-and-unawaited-promise shape as{' '}
        <Link to="/streaming">/streaming</Link>, but the sibling sets <code>render: 'full'</code>:
        the server waits for <code>onAllReady</code> and sends the finished tree in one response.{' '}
        <code>curl localhost:3005/full</code> takes ~1.5s and the body never contains the fallback.
      </p>
      <p>
        The <code>{'{-$topic}'}</code> segment is an optional path param: this single TanStack route
        registers both <code>/full</code> and <code>/full/:topic</code> with Fastify. Try{' '}
        <Link to="/full/{-$topic}" params={{ topic: 'ssr' }}>
          /full/ssr
        </Link>{' '}
        and <Link to="/full/{-$topic}">/full</Link>.
      </p>
    </>
  )
}
