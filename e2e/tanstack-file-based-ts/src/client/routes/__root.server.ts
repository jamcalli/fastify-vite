import { defineSibling } from '@fastify/tanstack/sibling'

// App-wide hooks; cascadeHooks applies them to every descendant route
export default defineSibling({
  cascadeHooks: true,
  hooks: {
    onRequest: async (_req, reply) => {
      reply.header('X-Powered-By', '@fastify/tanstack')
    },
    onSend: async (_req, reply, payload) => {
      reply.header('X-Frame-Options', 'DENY')
      return payload
    },
    preHandler: async (_req, reply) => {
      reply.header('X-Root-Prehandler', 'ran')
    },
  },
})
