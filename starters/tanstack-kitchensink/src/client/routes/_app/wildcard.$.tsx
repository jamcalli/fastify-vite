import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/wildcard/$')({
  head: () => ({ meta: [{ title: 'Wildcard' }] }),
  component: Wildcard,
})

function Wildcard() {
  const { _splat = '' } = Route.useParams()
  const segments = _splat.replace(/\/$/, '').split('/')
  return (
    <>
      <h1>Wildcard example that matches /wildcard/*</h1>
      <p>
        Splat: <code>{_splat}</code>, {segments.length} segments: <code>{segments.join(', ')}</code>
      </p>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
    </>
  )
}
