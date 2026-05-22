import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'

function formQueryOptions(id: string) {
  return {
    queryKey: ['form', id] as const,
    queryFn: (): { number: string; error?: boolean } => ({ number: '' }),
  }
}

export const Route = createFileRoute('/_app/form/$id')({
  loader: ({ params, context }) => context.queryClient.ensureQueryData(formQueryOptions(params.id)),
  component: Form,
})

function Form() {
  const { id } = Route.useParams()
  const { data } = useSuspenseQuery(formQueryOptions(id))
  return (
    <>
      <h1>Form example with dynamic URL</h1>
      <form method="post">
        <label htmlFor="number">Magic number:</label>
        <br />
        <input type="text" id="number" name="number" defaultValue={data.number} />
        <br />
        {data.error && (
          <p>
            <code>{data.number || '(empty)'}</code> is not the magic number. Try 42.
          </p>
        )}
        <small>
          Submit "42" to see the primed value echoed back; anything else shows an error.
        </small>
        <br />
        <input type="submit" value="Submit" />
      </form>
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        The sibling <code>form.$id.server.ts</code> opts this URL into POST via{' '}
        <code>routeOptions.method</code>, so the form posts back to itself with no client JS. A{' '}
        <code>preHandler</code> reads the body parsed by <code>@fastify/formbody</code> and primes{' '}
        <code>['form', id]</code> with the result; the server-rendered response echoes your input,
        valid or not.
      </p>
    </>
  )
}
