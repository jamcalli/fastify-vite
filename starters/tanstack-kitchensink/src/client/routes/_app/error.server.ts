import { defineSibling } from '@fastify/tanstack/sibling'

// Error messages can echo request input; escape before interpolating into HTML
const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export default defineSibling<{ Querystring: { fail?: string } }>({
  routeOptions: {
    // A sibling errorHandler wins over the renderer's default (Youch error page in dev)
    errorHandler(error, req, reply) {
      req.log.error(error)
      reply.code(500).type('text/html')
      // React never renders at this layer, so the handler composes its own document
      return reply.send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sibling errorHandler</title><link rel="stylesheet" href="/base.css"></head><body><div id="root"><h1>Sibling errorHandler</h1><p>Caught at the Fastify layer: ${escapeHtml(error.message)}</p><p><a href="/error">Back to the demo</a></p></div></body></html>`,
      )
    },
  },
  hooks: {
    preHandler: async (req) => {
      if (req.query.fail === 'server') throw new Error('Server hook failed on purpose')
    },
  },
})
