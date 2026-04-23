import { defineSibling } from '@fastify/tanstack/sibling'

// Route-level hook; runs after the cascading __root and _auth preHandlers
export default defineSibling({
  hooks: {
    preHandler: async (_req, reply) => {
      reply.header('X-Dashboard-Prehandler', 'ran')
    },
  },
})
