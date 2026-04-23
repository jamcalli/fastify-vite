import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClientEntries, CreateRouteArgs, RuntimeConfig } from '@fastify/vite'
import Fastify from 'fastify'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { createRootRoute, createRoute as createTanStackRoute } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { CATCH_ALL_ROUTE_ID, buildRoutesFromTree } from './build-routes.ts'
import { createRoute, prepareClient } from './routing.ts'
import type { SiblingHooks, SiblingRouteOptions } from './sibling.ts'
import { defineSibling } from './sibling.ts'

const createAppRouter = () => ({}) as never
const scope = {} as FastifyInstance

const entriesWith = (ssr: object) => ({ ssr }) as unknown as ClientEntries

describe('prepareClient', () => {
  it('returns null without an ssr entry', async () => {
    expect(await prepareClient({} as ClientEntries, scope, undefined)).toBe(null)
  })

  it('rejects a non-function createAppRouter', async () => {
    await expect(
      prepareClient(entriesWith({ createAppRouter: 1 }), scope, undefined),
    ).rejects.toThrow(/createAppRouter must be a function/)
  })

  it('appends the catch-all when no route provides one', async () => {
    const client = await prepareClient(
      entriesWith({ createAppRouter, getRoutes: () => [{ path: '/' }] }),
      scope,
      undefined,
    )
    expect(client?.routes?.map((r) => [r.path, r.name])).toEqual([
      ['/', undefined],
      ['/*', CATCH_ALL_ROUTE_ID],
    ])
  })

  it('leaves the array getRoutes returned untouched', async () => {
    const own = [{ path: '/' }]
    const client = await prepareClient(
      entriesWith({ createAppRouter, getRoutes: () => own }),
      scope,
      undefined,
    )
    expect(own).toHaveLength(1)
    expect(client?.routes).toHaveLength(2)
  })

  it('recognizes /{$} as a catch-all', async () => {
    const client = await prepareClient(
      entriesWith({ createAppRouter, getRoutes: () => [{ path: '/' }, { path: '/{$}' }] }),
      scope,
      undefined,
    )
    expect(client?.routes?.map((r) => r.path)).toEqual(['/', '/{$}'])
  })

  it('drops optional variants claimed by another route', async () => {
    const client = await prepareClient(
      entriesWith({
        createAppRouter,
        getRoutes: () => [{ path: '/{-$slug}/end' }, { path: '/end' }],
      }),
      scope,
      undefined,
    )
    const urls = client?.routes?.map((r) => r.urls)
    expect(urls).toEqual([['/:slug/end'], ['/end'], ['/*']])
  })

  it('assigns colliding dropped variants to the first route', async () => {
    const client = await prepareClient(
      entriesWith({
        createAppRouter,
        getRoutes: () => [{ path: '/{-$a}/{-$b}/x' }, { path: '/{-$c}/x' }],
      }),
      scope,
      undefined,
    )
    const urls = client?.routes?.map((r) => r.urls)
    expect(urls).toEqual([['/:a/:b/x', '/x'], ['/:c/x'], ['/*']])
  })

  it('loads the manifest from a custom outDirs.ssr', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-routing-'))
    try {
      await mkdir(join(root, 'custom-ssr'), { recursive: true })
      await writeFile(join(root, 'custom-ssr/manifest.json'), JSON.stringify({ routes: {} }))
      const config = {
        dev: false,
        root,
        viteConfig: {
          root,
          build: { outDir: join(root, 'dist/client') },
          fastify: { outDirs: { ssr: 'custom-ssr' } },
        },
      } as unknown as RuntimeConfig
      const client = await prepareClient(entriesWith({ createAppRouter }), scope, config)
      expect(client?._manifest).toEqual({ routes: {} })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('throws when the production manifest is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-routing-'))
    try {
      const config = {
        dev: false,
        root,
        viteConfig: { root, build: { outDir: join(root, 'dist/client') } },
      } as unknown as RuntimeConfig
      await expect(prepareClient(entriesWith({ createAppRouter }), scope, config)).rejects.toThrow(
        /manifest not found/i,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('falls back to the server dir beside the client outDir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-routing-'))
    try {
      await mkdir(join(root, 'dist/server'), { recursive: true })
      await writeFile(join(root, 'dist/server/manifest.json'), JSON.stringify({ routes: {} }))
      const config = {
        dev: false,
        root,
        viteConfig: { root, build: { outDir: join(root, 'dist/client') } },
      } as unknown as RuntimeConfig
      const client = await prepareClient(entriesWith({ createAppRouter }), scope, config)
      expect(client?._manifest).toEqual({ routes: {} })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reuses the prepared client in dev until the module is re-imported', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-routing-'))
    try {
      await writeFile(join(root, 'index.html'), '<html></html>')
      const devServer = { config: { root }, transformIndexHtml: async () => '' }
      const devScope = { vite: { devServer } } as unknown as FastifyInstance
      const config = { dev: true } as RuntimeConfig
      const source = { createAppRouter, getRoutes: () => [{ path: '/' }] }
      const first = await prepareClient(entriesWith(source), devScope, config)
      const second = await prepareClient(entriesWith(source), devScope, config)
      expect(second).toBe(first)
      const reimported = { ...source, createAppRouter: () => ({}) as never }
      const third = await prepareClient(entriesWith(reimported), devScope, config)
      expect(third).not.toBe(first)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('createRoute', () => {
  const config = {} as RuntimeConfig
  const handler = (req: FastifyRequest, reply: FastifyReply) =>
    reply.send({ render: req.routeOptions.config?.tanstack?.render ?? null })
  const rendererErrorHandler = (_err: Error, _req: FastifyRequest, reply: FastifyReply) =>
    reply.code(500).send('renderer')

  it('registers deduped multi-optional paths that find-my-way accepts', async () => {
    const server = Fastify()
    await createRoute(
      { handler, errorHandler: rendererErrorHandler, route: { path: '/{-$a}/{-$b}/end' } },
      server,
      config,
    )
    await server.ready()
    for (const url of ['/end', '/x/end', '/x/y/end']) {
      const response = await server.inject({ method: 'GET', url })
      expect(response.statusCode).toBe(200)
    }
    await server.close()
  })

  it('routes both slash forms of every path shape to the route that owns them', async () => {
    const client = await prepareClient(
      entriesWith({
        createAppRouter,
        getRoutes: () => [
          { path: '/{-$slug}/end', name: 'optional-first' },
          { path: '/end', name: 'end' },
          { path: '/opt/{-$x}', name: 'optional-last' },
          { path: '/posts/$id', name: 'param' },
          { path: '/files/$', name: 'splat' },
        ],
      }),
      scope,
      undefined,
    )
    const server = Fastify()
    const echo = (req: FastifyRequest, reply: FastifyReply) =>
      reply.send(req.routeOptions.config?.tanstack?.routeId)
    for (const route of client?.routes ?? []) {
      await createRoute(
        { handler: echo, errorHandler: rendererErrorHandler, route },
        server,
        config,
      )
    }
    await server.ready()
    const expected: Record<string, string> = {
      '/end': 'end',
      '/end/': 'end',
      '/a/end': 'optional-first',
      '/a/end/': 'optional-first',
      '/opt': 'optional-last',
      '/opt/': 'optional-last',
      '/opt/y': 'optional-last',
      '/opt/y/': 'optional-last',
      '/posts/1': 'param',
      '/posts/1/': 'param',
      '/files/a/b/': 'splat',
    }
    for (const [url, routeId] of Object.entries(expected)) {
      expect([url, (await server.inject({ method: 'GET', url })).body]).toEqual([url, routeId])
    }
    await server.close()
  })

  it('propagates render mode through route config', async () => {
    const server = Fastify()
    await createRoute(
      {
        handler,
        errorHandler: rendererErrorHandler,
        route: { path: '/page', routeOptions: { render: 'buffered' } },
      },
      server,
      config,
    )
    await server.ready()
    const response = await server.inject({ method: 'GET', url: '/page' })
    expect(response.json()).toEqual({ render: 'buffered' })
    await server.close()
  })

  it('honors a sibling errorHandler over the renderer default', async () => {
    const server = Fastify()
    const boom = () => {
      throw new Error('boom')
    }
    await createRoute(
      {
        handler: boom,
        errorHandler: rendererErrorHandler,
        route: {
          path: '/custom',
          routeOptions: {
            errorHandler: (_err: Error, _req: FastifyRequest, reply: FastifyReply) =>
              reply.code(503).send('sibling'),
          },
        },
      },
      server,
      config,
    )
    await createRoute(
      { handler: boom, errorHandler: rendererErrorHandler, route: { path: '/default' } },
      server,
      config,
    )
    await server.ready()
    const custom = await server.inject({ method: 'GET', url: '/custom' })
    expect(custom.statusCode).toBe(503)
    expect(custom.body).toBe('sibling')
    const fallback = await server.inject({ method: 'GET', url: '/default' })
    expect(fallback.statusCode).toBe(500)
    expect(fallback.body).toBe('renderer')
    await server.close()
  })

  it('no-ops without a path or handler', async () => {
    const server = Fastify()
    await createRoute(
      { handler, errorHandler: rendererErrorHandler, route: undefined },
      server,
      config,
    )
    // Deliberately no handler; createRoute must treat it as a no-op
    await createRoute(
      { errorHandler: rendererErrorHandler, route: { path: '/x' } } as unknown as CreateRouteArgs,
      server,
      config,
    )
    await server.ready()
    expect((await server.inject({ method: 'GET', url: '/x' })).statusCode).toBe(404)
    await server.close()
  })
})

describe('sibling hooks', () => {
  const config = {} as RuntimeConfig
  const handler = (_req: FastifyRequest, reply: FastifyReply) => reply.send('page')
  const errorHandler = (_err: Error, _req: FastifyRequest, reply: FastifyReply) =>
    reply.code(500).send('renderer')

  async function serve(
    routes: Array<{
      path: string
      ancestorHooks?: SiblingHooks[]
      ownHooks?: SiblingHooks
      routeOptions?: SiblingRouteOptions
    }>,
    setup?: (server: FastifyInstance) => void,
    routeHandler = handler,
  ) {
    const server = Fastify()
    setup?.(server)
    for (const route of routes) {
      await createRoute({ handler: routeHandler, errorHandler, route }, server, config)
    }
    await server.ready()
    return server
  }

  it('applies a cascading hook to each child route once per request', async () => {
    let runs = 0
    const layout: SiblingHooks = {
      onRequest: async () => {
        runs++
      },
    }
    const server = await serve(
      ['/a', '/b', '/c'].map((path) => ({ path, ancestorHooks: [layout] })),
    )
    for (const url of ['/a', '/b', '/c']) await server.inject({ method: 'GET', url })
    expect(runs).toBe(3)
    await server.close()
  })

  it('orders ancestor and own hooks before the renderer policy', async () => {
    const order: string[] = []
    const pushing =
      (name: string) => async (_req: FastifyRequest, _reply: FastifyReply, payload: unknown) => {
        order.push(name)
        return payload
      }
    const server = await serve(
      [
        {
          path: '/page',
          ancestorHooks: [{ onSend: pushing('root') }, { onSend: pushing('layout') }],
          ownHooks: {
            onSend: async (_req, reply, payload) => {
              order.push('own')
              reply.header('cache-control', 'public, max-age=60')
              return payload
            },
          },
        },
      ],
      undefined,
      (req, reply) => {
        req.ssrRenderError = new Error('recovered')
        return reply.send('page')
      },
    )
    const res = await server.inject({ method: 'GET', url: '/page' })
    expect(order).toEqual(['root', 'layout', 'own'])
    expect(res.headers['cache-control']).toBe('private, no-store')
    await server.close()
  })

  it('keeps the order of an array-valued hook', async () => {
    const order: string[] = []
    const server = await serve([
      {
        path: '/page',
        ownHooks: {
          preHandler: [
            async () => {
              order.push('first')
            },
            async () => {
              order.push('second')
            },
          ],
        },
      },
    ])
    await server.inject({ method: 'GET', url: '/page' })
    expect(order).toEqual(['first', 'second'])
    await server.close()
  })

  it('lets overwriteHooks cut an inherited cascade', async () => {
    const rootRoute = createRootRoute()
    const plain = createTanStackRoute({ getParentRoute: () => rootRoute, path: '/plain' })
    const layout = createTanStackRoute({ getParentRoute: () => rootRoute, id: '_isolated' })
    const isolated = createTanStackRoute({ getParentRoute: () => layout, path: '/isolated' })
    const tree = rootRoute.addChildren([plain, layout.addChildren([isolated])])
    const tagging = (tag: string): SiblingHooks => ({
      onRequest: async (_req, reply) => {
        reply.header(`x-${tag}`, 'ran')
      },
    })
    const routes = buildRoutesFromTree(tree, {
      './routes/__root.server.ts': {
        default: defineSibling({ hooks: tagging('root'), cascadeHooks: true }),
      },
      './routes/_isolated.server.ts': {
        default: defineSibling({
          hooks: tagging('isolated'),
          cascadeHooks: true,
          overwriteHooks: true,
        }),
      },
    })
    const server = await serve(routes)
    const kept = await server.inject({ method: 'GET', url: '/plain' })
    expect(kept.headers['x-root']).toBe('ran')
    const cut = await server.inject({ method: 'GET', url: '/isolated' })
    expect(cut.headers['x-root']).toBe(undefined)
    expect(cut.headers['x-isolated']).toBe('ran')
    await server.close()
  })

  it('reaches app decorators through request.server', async () => {
    const own: SiblingHooks = {
      onRequest: async (request, reply) => {
        const { label } = request.server.getDecorator<{ label: string }>('siblingConfig')
        reply.header('x-label', label)
      },
    }
    const server = await serve([{ path: '/page', ownHooks: own }], (s) => {
      s.decorate('siblingConfig', { label: 'from-app' })
    })
    const res = await server.inject({ method: 'GET', url: '/page' })
    expect(res.headers['x-label']).toBe('from-app')
    await server.close()
  })

  it('serves GET with the sibling hooks and no other method by default', async () => {
    const own: SiblingHooks = {
      preHandler: async (_req, reply) => {
        reply.header('x-guard', 'ran')
      },
    }
    const server = await serve([{ path: '/page', ownHooks: own }])
    const get = await server.inject({ method: 'GET', url: '/page' })
    expect(get.statusCode).toBe(200)
    expect(get.headers['x-guard']).toBe('ran')
    expect((await server.inject({ method: 'POST', url: '/page' })).statusCode).toBe(404)
    await server.close()
  })

  it('serves every method a GET-first list names, with the sibling hooks', async () => {
    const own: SiblingHooks = {
      preHandler: async (_req, reply) => {
        reply.header('x-guard', 'ran')
      },
    }
    const server = await serve([
      { path: '/page', ownHooks: own, routeOptions: { method: ['GET', 'post', 'HEAD', 'POST'] } },
    ])
    for (const method of ['GET', 'POST', 'HEAD'] as const) {
      const res = await server.inject({ method, url: '/page' })
      expect(res.statusCode).toBe(200)
      expect(res.headers['x-guard']).toBe('ran')
    }
    await server.close()
  })

  it('refuses a method list without GET at boot', async () => {
    const server = Fastify()
    const routeOptions = { method: ['POST'] } as unknown as SiblingRouteOptions
    await expect(
      createRoute(
        { handler, errorHandler, route: { path: '/page', routeOptions } },
        server,
        config,
      ),
    ).rejects.toThrow('Route /page sets routeOptions.method without GET, but a page must serve GET')
    await server.close()
  })
})
