import { Await, createFileRoute, Link } from '@tanstack/react-router'
import { Suspense } from 'react'

export const Route = createFileRoute('/_app/streaming')({
  head: () => ({ meta: [{ title: 'Streaming SSR' }] }),
  // Returning an unawaited promise lets onShellReady flush before the fetch resolves
  loader: ({ context }) => ({
    message: context
      .fetch('/api/streaming-message')
      .then((res) => res.json())
      .then((data: { message: string }) => data.message),
  }),
  component: Streaming,
})

function Streaming() {
  const { message } = Route.useLoaderData()
  return (
    <>
      <h1>Streaming SSR</h1>
      <Suspense fallback={<p>Waiting for content (the API takes 5 seconds)</p>}>
        <Await promise={message}>{(value) => <p>{value}</p>}</Await>
      </Suspense>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        The loader returns an unawaited promise, so the shell flushes on <code>onShellReady</code>{' '}
        with the Suspense fallback while <code>/api/streaming-message</code> is still pending; five
        seconds later React streams the resolved content down the same response. The sibling sets{' '}
        <code>render: 'stream'</code>, which is also the default.
      </p>
      <p>
        Watch it happen with <code>curl -N -A Mozilla/5.0 localhost:3005/streaming</code>: the
        fallback arrives immediately and the delayed chunk follows. The <code>-A</code> flag matters
        because bot user agents, curl's default included, are excluded from streaming; they get the
        full tree so crawlers never index the fallback.
      </p>
    </>
  )
}
