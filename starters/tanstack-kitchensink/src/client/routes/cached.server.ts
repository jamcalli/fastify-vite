import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'

export default defineSibling({
  // 'buffered' renders the full tree into one body and swaps the script-src nonce for hashes
  routeOptions: { render: 'buffered' },
  // Drop inherited cascades so per-user hooks can never leak into publicly cached HTML
  overwriteHooks: true,
  hooks: {
    onRequest: async (_req, reply) => {
      // Hash-authorized HTML stays valid in shared caches; a replayed nonce proves nothing
      reply.header('cache-control', 'public, s-maxage=60, stale-while-revalidate=300')
    },
    preHandler: async (req) => {
      primeQuery(req, { queryKey: ['renderedAt'] }, new Date().toISOString())
    },
  },
})
