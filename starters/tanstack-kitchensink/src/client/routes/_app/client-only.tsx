import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/client-only')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Client Only Page' }] }),
  component: ClientOnly,
})

function ClientOnly() {
  return (
    <>
      <h1>Client-Only Rendering</h1>
      <p>This route is rendered on the client only!</p>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        With <code>ssr: false</code>, neither the loader nor the component runs on the server; the
        response carries only the document shell.
      </p>
      <p>
        See the output of <code>curl http://localhost:3005/client-only</code>.
      </p>
    </>
  )
}
