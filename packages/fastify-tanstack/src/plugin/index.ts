import { relative, resolve } from 'node:path'
import viteFastify from '@fastify/vite/plugin'
import type { Plugin, ResolvedConfig, UserConfig } from 'vite'
import {
  prefix,
  resolveId,
  loadSource,
  loadVirtualModule,
  createPlaceholderExports,
} from './virtual.ts'
import {
  captureClientBundle,
  closeBundle as closeBundleImpl,
  type PreloadState,
} from './preload.ts'
import { collectDevStyles, fetchCssFromModule } from '../vendor/dev-styles.ts'
import { DEV_STYLES_PATH } from '../dev-manifest.ts'

interface PluginContext extends PreloadState {
  root: string
  routesDirectory: string
  resolvedConfig: ResolvedConfig | null
}

export default function viteFastifyTanstackPlugin(): Plugin[] {
  const context: PluginContext = {
    root: '',
    routesDirectory: 'routes',
    resolvedConfig: null,
  }
  return [
    viteFastify({
      clientModule: '$app/index.ts',
    }),
    {
      name: 'vite-plugin-tanstack-fastify',
      // Shared instance across envs so client generateBundle's capture survives to ssr closeBundle
      sharedDuringBuild: true,
      config: configHook,
      configResolved: configResolved.bind(context),
      resolveId: resolveId.bind(context),
      async load(id) {
        if (id.includes('?server') && !this.environment.config.build?.ssr) {
          const source = loadSource(id)
          return createPlaceholderExports(source)
        }
        if (id.includes('?client') && this.environment.config.build?.ssr) {
          const source = loadSource(id)
          return createPlaceholderExports(source)
        }
        if (prefix.test(id)) {
          const [, virtual] = id.split(prefix)
          if (virtual) {
            return loadVirtualModule(virtual, context.routesDirectory)
          }
        }
      },
      configureServer(viteDevServer) {
        viteDevServer.middlewares.use(async (req, res, next) => {
          const url = req.url ?? ''
          const pathname = url.split('?')[0]
          if (!pathname?.endsWith(DEV_STYLES_PATH)) {
            return next()
          }
          try {
            const urlObj = new URL(url, 'http://localhost')
            const routesParam = urlObj.searchParams.get('routes')
            const routeIds = routesParam ? routesParam.split(',') : []

            const entries: Array<string> = []
            const routesManifest = globalThis.TSS_ROUTES_MANIFEST
            if (routesManifest && routeIds.length > 0) {
              for (const routeId of routeIds) {
                const route = routesManifest[routeId]
                if (route?.filePath) {
                  entries.push(route.filePath)
                }
              }
            }

            const { client, ssr } = viteDevServer.environments
            // Route modules run in ssr, so its graph finds the CSS; only client transforms embed the CSS text
            const css =
              entries.length > 0
                ? await collectDevStyles({
                    serverEnvironment: ssr,
                    rootDirectory: viteDevServer.config.root,
                    entries,
                    loadCssContents: (cssUrl) => fetchCssFromModule(client, cssUrl),
                  })
                : undefined

            res.setHeader('Content-Type', 'text/css')
            res.setHeader('Cache-Control', 'no-store')
            res.end(css ?? '')
          } catch (e) {
            console.error('[fastify-tanstack] Error collecting dev styles:', e)
            res.setHeader('Content-Type', 'text/css')
            res.setHeader('Cache-Control', 'no-store')
            res.end(`/* Error collecting styles: ${e instanceof Error ? e.message : String(e)} */`)
          }
        })
      },
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          captureClientBundle.call(this, context, bundle)
        },
      },
      async closeBundle() {
        await closeBundleImpl.call(this, context)
      },
    },
  ]
}

function configResolved(this: PluginContext, config: ResolvedConfig) {
  this.resolvedConfig = config
  this.root = config.root
  this.routesDirectory = resolveRoutesDirectory(config)
}

// Root-relative so $app/index.ts can glob it; import.meta.glob cannot reach outside the Vite root
function resolveRoutesDirectory(config: ResolvedConfig): string {
  const marker = config.plugins.find((p) => p.name === 'fastify-tanstack:router-config')
  const dir = (marker?.api as { routesDirectory?: string } | undefined)?.routesDirectory
  if (!dir) {
    return 'routes'
  }
  const rootRelative = relative(config.root, resolve(config.root, dir)).replace(/\\/g, '/')
  if (!rootRelative.startsWith('..')) {
    return rootRelative || 'routes'
  }
  console.warn(
    `[fastify-tanstack] routesDirectory "${dir}" is outside the Vite root and will not be ` +
      'scanned for .server.* siblings; override $app/index.ts to relocate sibling discovery.',
  )
  return 'routes'
}

function configHook(config: UserConfig, { command }: { command: string }) {
  if (command === 'build') {
    if (!config.build) {
      config.build = {}
    }
    if (!config.build.rollupOptions) {
      config.build.rollupOptions = {}
    }
    config.build.rollupOptions.onwarn = chainOnwarn(config.build.rollupOptions.onwarn)
  }
}

type OnwarnFn = NonNullable<NonNullable<UserConfig['build']>['rollupOptions']>['onwarn']

// Filters the renderer's known-noise warning, then defers to the user's own onwarn
function chainOnwarn(userOnwarn: OnwarnFn): NonNullable<OnwarnFn> {
  return (warning, defaultHandler) => {
    if (
      warning.code === 'PLUGIN_WARNING' &&
      warning.message?.includes?.('dynamic import will not move module into another chunk')
    ) {
      return
    }
    if (userOnwarn) {
      userOnwarn(warning, defaultHandler)
    } else {
      defaultHandler(warning)
    }
  }
}
