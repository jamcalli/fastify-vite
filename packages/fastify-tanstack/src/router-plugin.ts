import { tanstackRouter as baseRouter } from '@tanstack/router-plugin/vite'
import type { Config } from '@tanstack/router-plugin/vite'
import type { Plugin } from 'vite'
import { routesManifestPlugin } from './vendor/routes-manifest-plugin.ts'

// `.server.*` siblings hold server-only route config; excluded to prevent client-bundle leak
const SERVER_SIBLING_PATTERN = '\\.server\\.(t|j)sx?$'

// Object form only; upstream also accepts () => Config
type BaseTanstackRouterOptions = Partial<Config>
type GeneratorPluginEntry = NonNullable<BaseTanstackRouterOptions['plugins']>[number]

// target is pinned to 'react' because the renderer binds to @tanstack/react-router
type TanstackRouterOptions = Omit<BaseTanstackRouterOptions, 'target'>

// The router's hot update callback reads window, so server environments must not see route modules as hot boundaries
function serverRouteHmrPlugin(): Plugin {
  return {
    name: 'fastify-tanstack:server-route-hmr',
    apply: 'serve',
    enforce: 'pre',
    applyToEnvironment: (environment) => environment.config.consumer !== 'client',
    transform: {
      filter: { code: { include: 'tsr-route-id' } },
      handler(code) {
        return { code: code.replace(/import\.meta\.hot/g, '/*ssr*/(void 0)'), map: null }
      },
    },
  }
}

// tanstackRouter wrapper with @fastify/tanstack-required defaults
export function tanstackRouter(options: TanstackRouterOptions = {}): Plugin[] {
  const { routeFileIgnorePattern, plugins, ...rest } = options
  const mergedIgnore = routeFileIgnorePattern
    ? `(?:${routeFileIgnorePattern})|(?:${SERVER_SIBLING_PATTERN})`
    : SERVER_SIBLING_PATTERN

  const router = baseRouter({
    routesDirectory: './routes',
    generatedRouteTree: './routeTree.gen.ts',
    ...rest,
    target: 'react',
    routeFileIgnorePattern: mergedIgnore,
    // Inlined GeneratorPlugin is narrower than upstream's; cast at the boundary
    plugins: [routesManifestPlugin() as unknown as GeneratorPluginEntry, ...(plugins ?? [])],
  })
  return [
    ...(Array.isArray(router) ? router : [router]),
    serverRouteHmrPlugin(),
    // Read by @fastify/tanstack/plugin to point sibling discovery at the routes directory
    {
      name: 'fastify-tanstack:router-config',
      api: { routesDirectory: rest.routesDirectory ?? './routes' },
    },
  ]
}
