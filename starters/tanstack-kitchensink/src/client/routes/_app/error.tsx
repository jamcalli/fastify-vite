import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/error')({
  head: () => ({ meta: [{ title: 'Error Handling' }] }),
  validateSearch: (search: Record<string, unknown>) => ({
    fail: search.fail === 'loader' ? ('loader' as const) : undefined,
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => {
    if (deps.fail === 'loader') throw new Error('Loader failed on purpose')
  },
  errorComponent: ({ error }) => (
    <>
      <h2>Route error boundary</h2>
      <p>
        Caught by this route's <code>errorComponent</code>: <code>{error.message}</code>
      </p>
      <p>
        <Link to="/error">Reset the demo</Link>
      </p>
    </>
  ),
  component: ErrorDemo,
})

function ErrorDemo() {
  return (
    <>
      <h2>Error Handling</h2>
      <p>Two layers can fail, and each has its own boundary:</p>
      <ul>
        <li>
          <Link to="/error" search={{ fail: 'loader' }}>
            Throw in the loader
          </Link>{' '}
          - caught by this route's <code>errorComponent</code>, during SSR and on client-side
          navigation alike. Routes without one fall back to the router's{' '}
          <code>defaultErrorComponent</code>.
        </li>
        <li>
          <a href="/error?fail=server">Throw in a Fastify hook</a> - fails before React renders, so
          the sibling's <code>errorHandler</code> answers instead. Plain link on purpose: this one
          is a full request, not a router navigation.
        </li>
      </ul>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        The sibling <code>error.server.ts</code> exports <code>routeOptions.errorHandler</code>,
        which overrides the renderer's default for this route only. Without it, dev mode shows a
        Youch error page and production returns Fastify's standard 500. The handler sends its own
        small document (reusing the app stylesheet) because the React tree never renders at this
        layer.
      </p>
    </>
  )
}
