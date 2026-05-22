import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/data-only')({
  ssr: 'data-only',
  head: () => ({ meta: [{ title: 'Data-Only SSR' }] }),
  loader: () => ({ loaderTime: new Date().toISOString() }),
  component: DataOnly,
})

function DataOnly() {
  const { loaderTime } = Route.useLoaderData()
  return (
    <>
      <h1>Data-Only SSR</h1>
      <p>
        Loader ran at <code>{loaderTime}</code>.
      </p>
      <p>
        Rendered by <code>{navigator.userAgent}</code>.
      </p>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        With <code>ssr: 'data-only'</code>, <code>beforeLoad</code> and <code>loader</code> run
        server-side on a full page load and arrive dehydrated, but the component only ever renders
        in the browser. That's why the line above reads <code>navigator.userAgent</code> with no{' '}
        <code>typeof window</code> guard; under <code>ssr: true</code> it would crash the server
        render. On client-side navigations the same loader runs in the browser instead; loaders stay
        isomorphic.
      </p>
      <p>
        See <code>curl http://localhost:3005/data-only</code>: the body contains no component
        markup, only the dehydrated loader data. Useful when a component has browser-only deps you
        don't want in the SSR bundle.
      </p>
    </>
  )
}
