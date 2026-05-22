import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'
import { authQueryKey } from '../../lib/auth.ts'

// beforeLoad reads this during SSR; client-side navigation falls back to /api/session
export default defineSibling({
  hooks: {
    preHandler: async (req) => {
      primeQuery(req, { queryKey: authQueryKey }, !!req.cookies.session)
    },
  },
})
