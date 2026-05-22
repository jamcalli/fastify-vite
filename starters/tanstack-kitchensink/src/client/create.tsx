import { installPreloadRecovery } from '@fastify/tanstack/client'
import { applyPrimedQueries } from '@fastify/tanstack/prime-query'
import { createRouter } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import type { FastifyRequest } from 'fastify'
import { createQueryClient } from './lib/queryClient.ts'
import { routeTree } from './routes.ts'
import type { RouterContext, Theme } from './types/router.ts'

// Mirrors what __root.server.ts reads server-side, so client and server context agree
function detectClientTheme(): Theme {
  if (typeof document === 'undefined') return 'dark'
  return /(?:^|; )theme=light(?:;|$)/.test(document.cookie) ? 'light' : 'dark'
}

// Called per SSR request on the server and once at hydration on the client
export function createAppRouter(req?: FastifyRequest) {
  installPreloadRecovery()
  const queryClient = createQueryClient()
  applyPrimedQueries(req, queryClient)
  // Node fetch rejects relative URLs; resolve loader fetches against the request origin on the server
  const fetchImpl: typeof fetch = req
    ? (input, init) =>
        globalThis.fetch(new URL(String(input), `${req.protocol}://${req.host}`), init)
    : globalThis.fetch.bind(globalThis)
  // Buffered routes authorize scripts by hash; a nonce would be dead weight in cached HTML
  const nonce = req?.routeOptions.config.tanstack?.render === 'buffered' ? undefined : req?.cspNonce
  const router = createRouter({
    routeTree,
    defaultNotFoundComponent: () => <p>Not found</p>,
    defaultErrorComponent: ({ error }) => <p>Something went wrong: {error.message}</p>,
    ssr: { nonce },
    context: {
      queryClient,
      fetch: fetchImpl,
      theme: req?.ssrTheme ?? detectClientTheme(),
    } satisfies RouterContext,
  })
  setupRouterSsrQueryIntegration({ router, queryClient })
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
