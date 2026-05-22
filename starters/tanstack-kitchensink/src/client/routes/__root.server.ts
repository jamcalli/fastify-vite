import { defineSibling } from '@fastify/tanstack/sibling'
import type { Theme } from '../types/router.ts'

// create.tsx reads req.ssrTheme into the router context
declare module 'fastify' {
  interface FastifyRequest {
    ssrTheme?: Theme
  }
}

// Theme only; per-user data primed here would leak into publicly cached HTML like /cached
export default defineSibling({
  cascadeHooks: true,
  hooks: {
    preHandler: async (req) => {
      req.ssrTheme = req.cookies.theme === 'light' ? 'light' : 'dark'
    },
  },
})
