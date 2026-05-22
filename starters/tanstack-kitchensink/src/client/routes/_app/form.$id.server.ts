import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'

export default defineSibling<{ Params: { id: string }; Body: { number?: string } }>({
  // A page must serve GET; this one also takes the form's POST back to itself
  routeOptions: { method: ['GET', 'POST'] },
  hooks: {
    preHandler: async (req) => {
      if (req.method !== 'POST') return
      const number = req.body?.number ?? ''
      // Invalid input re-renders with the value echoed back instead of redirecting away
      primeQuery(req, { queryKey: ['form', req.params.id] }, { number, error: number !== '42' })
    },
  },
})
