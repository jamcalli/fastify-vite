import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/_app/actions/form')({
  head: () => ({ meta: [{ title: 'Form Actions' }] }),
  validateSearch: (search: Record<string, unknown>) => ({
    error: search.error ? true : undefined,
  }),
  component: ActionForm,
})

function ActionForm() {
  const { error } = Route.useSearch()
  return (
    <>
      <h1>Using a server POST handler</h1>
      <form action="/api/admin-check" method="post">
        <label htmlFor="username">Username:</label>
        <input type="text" id="username" name="username" />
        <input type="submit" value="submit" />
      </form>
      {error && (
        <p>
          Invalid username. Try <code>admin</code>.
        </p>
      )}
      <p>
        <Link to="/">Go back to the index</Link>
      </p>
      <p>⁂</p>
      <p>
        This form targets the <code>POST /api/admin-check</code> endpoint the app server registers.
        Submitting <code>admin</code> sets the session cookie and redirects to <code>/admin</code>;
        anything else redirects back here with <code>?error=true</code> (POST-redirect-GET).
        Contrast with{' '}
        <Link to="/form/$id" params={{ id: '123' }}>
          /form/123
        </Link>
        , whose page route also takes POST through its sibling's routeOptions.method.
      </p>
    </>
  )
}
