import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'
import { authQueryKey } from '../lib/auth.ts'

// Scoped to the _auth subtree; routes that never render the flag stay user-agnostic
export default defineSibling({
  cascadeHooks: true,
  hooks: {
    preHandler: async (req) => {
      primeQuery(req, { queryKey: authQueryKey }, !!req.cookies.session)
    },
  },
})
