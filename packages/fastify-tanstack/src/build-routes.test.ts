import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { buildRoutes, buildRoutesFromTree, normalizeConfigKey } from './build-routes.ts'
import { defineSibling } from './sibling.ts'

describe('normalizeConfigKey', () => {
  it('maps root index to /', () => {
    expect(normalizeConfigKey('./routes/index.server.ts')).toBe('/')
  })

  it('maps __root to the sentinel id', () => {
    expect(normalizeConfigKey('./routes/__root.server.ts')).toBe('__root__')
  })

  it('maps plain routes', () => {
    expect(normalizeConfigKey('./routes/login.server.ts')).toBe('/login')
    expect(normalizeConfigKey('./routes/_app/cards/$id.server.ts')).toBe('/_app/cards/$id')
  })

  it('maps nested index to the index route id, not the parent', () => {
    expect(normalizeConfigKey('./routes/_app/index.server.ts')).toBe('/_app/')
    expect(normalizeConfigKey('./routes/posts/index.server.tsx')).toBe('/posts/')
  })

  it('returns null outside the routes dir or for non-server files', () => {
    expect(normalizeConfigKey('./lib/index.server.ts')).toBe(null)
    expect(normalizeConfigKey('./routes/index.ts')).toBe(null)
  })

  it('unescapes [.] to a literal dot', () => {
    expect(normalizeConfigKey('./routes/sitemap[.]xml.server.ts')).toBe('/sitemap.xml')
    expect(normalizeConfigKey('./routes/files/robots[.]txt.server.ts')).toBe('/files/robots.txt')
  })
})

describe('buildRoutes', () => {
  const hooks = { onRequest: async () => {} }

  // Mirrors processRouteTree: trimmed-path keys, pathless layouts excluded
  const makeRouter = () => {
    const detail = { id: '/_app/posts/$id', path: '$id', fullPath: '/posts/$id' }
    const postsIndex = { id: '/_app/posts/', path: '/', fullPath: '/posts/' }
    const rootIndex = { id: '/_app/', path: '/', fullPath: '/' }
    const layout = {
      id: '/_app',
      fullPath: '/',
      children: [rootIndex, postsIndex, detail],
    }
    const routeTree = { id: '__root__', fullPath: '/', children: [layout] }
    return {
      routeTree,
      routesByPath: { '/': rootIndex, '/posts': postsIndex, '/posts/$id': detail },
    }
  }

  it('emits nested index routes despite the trailing-slash fullPath', () => {
    const routes = buildRoutes(makeRouter(), {
      './routes/_app/posts/index.server.ts': { default: defineSibling({ hooks }) },
    })
    const postsIndex = routes.find((r) => r.name === '/_app/posts/')
    expect(postsIndex?.path).toBe('/posts/')
    expect(postsIndex?.ownHooks).toBe(hooks)
  })

  it('emits the root index but not the pathless layout sharing fullPath "/"', () => {
    const routes = buildRoutes(makeRouter(), {})
    expect(routes.map((r) => r.name)).toEqual([
      '/_app/',
      '/_app/posts/',
      '/_app/posts/$id',
      '__catch_all__',
    ])
  })

  it('still rejects a non-cascading sibling on a pathless layout', () => {
    expect(() =>
      buildRoutes(makeRouter(), {
        './routes/_app.server.ts': { default: defineSibling({ hooks }) },
      }),
    ).toThrow(/Set `cascadeHooks: true` in its `defineSibling/)
  })

  it('overwriteHooks starts a new cascade for the node and its subtree', () => {
    const rootHooks = { onRequest: async () => {} }
    const appHooks = { onRequest: async () => {} }
    const routes = buildRoutes(makeRouter(), {
      './routes/__root.server.ts': {
        default: defineSibling({ hooks: rootHooks, cascadeHooks: true }),
      },
      './routes/_app.server.ts': {
        default: defineSibling({ hooks: appHooks, cascadeHooks: true, overwriteHooks: true }),
      },
    })
    for (const name of ['/_app/', '/_app/posts/', '/_app/posts/$id']) {
      expect(routes.find((r) => r.name === name)?.ancestorHooks).toEqual([appHooks])
    }
    // The catch-all hangs off the root, outside the overwritten subtree
    expect(routes.find((r) => r.name === '__catch_all__')?.ancestorHooks).toEqual([rootHooks])
  })

  it('overwriteHooks on a leaf drops inherited hooks for that route only', () => {
    const rootHooks = { onRequest: async () => {} }
    const ownHooks = { onRequest: async () => {} }
    const routes = buildRoutes(makeRouter(), {
      './routes/__root.server.ts': {
        default: defineSibling({ hooks: rootHooks, cascadeHooks: true }),
      },
      './routes/_app/posts/$id.server.ts': {
        default: defineSibling({ hooks: ownHooks, overwriteHooks: true }),
      },
    })
    const detail = routes.find((r) => r.name === '/_app/posts/$id')
    expect(detail?.ancestorHooks).toEqual([])
    expect(detail?.ownHooks).toBe(ownHooks)
    expect(routes.find((r) => r.name === '/_app/')?.ancestorHooks).toEqual([rootHooks])
  })

  it('appends a catch-all carrying the root cascade stack', () => {
    const routes = buildRoutes(makeRouter(), {
      './routes/__root.server.ts': { default: defineSibling({ hooks, cascadeHooks: true }) },
    })
    const catchAll = routes.find((r) => r.name === '__catch_all__')
    expect(catchAll?.path).toBe('/*')
    expect(catchAll?.ancestorHooks).toHaveLength(1)
  })

  it('rejects a sibling module that does not export a definition', () => {
    expect(() =>
      buildRoutes(makeRouter(), {
        './routes/_app/posts/index.server.ts': { default: async () => {} },
      }),
    ).toThrow(/must export default defineSibling/)
  })

  it('rejects unknown and malformed sibling options', () => {
    const build = (definition: object) =>
      buildRoutes(makeRouter(), { './routes/_app/posts/index.server.ts': { default: definition } })
    expect(() => build({ hooks, cascadeHook: true })).toThrow(
      /unknown sibling option 'cascadeHook'/,
    )
    expect(() => build({ hooks: async () => {} })).toThrow(
      /'hooks' must be an object of lifecycle hooks/,
    )
    expect(() => build({ hooks: { onRoute: async () => {} } })).toThrow(
      /unknown hook 'onRoute'; hooks takes onRequest, preParsing/,
    )
    expect(() => build({ hooks: { preHandler: [async () => {}, 'x'] } })).toThrow(
      /hook 'preHandler' must be a function or an array of functions/,
    )
    expect(() => build({ hooks, overwriteHooks: 'yes' })).toThrow(
      /'overwriteHooks' must be a boolean/,
    )
    expect(() => build({ cascadeHooks: true })).toThrow(/cascadeHooks without hooks/)
  })

  it('rejects route options the renderer owns', () => {
    for (const key of ['url', 'handler']) {
      expect(() =>
        buildRoutes(makeRouter(), {
          './routes/_app/posts/index.server.ts': {
            default: { hooks, routeOptions: { [key]: 'POST' } },
          },
        }),
      ).toThrow(`sets routeOptions.${key}, which the renderer owns`)
    }
  })

  it('rejects a hook placed in routeOptions', () => {
    expect(() =>
      buildRoutes(makeRouter(), {
        './routes/_app/posts/index.server.ts': {
          default: { routeOptions: { preHandler: async () => {} } },
        },
      }),
    ).toThrow(
      "./routes/_app/posts/index.server.ts sets routeOptions.preHandler; move the hook into the sibling's hooks",
    )
  })

  it('fails on a plugin key like any unknown option', () => {
    expect(() =>
      buildRoutes(makeRouter(), {
        './routes/_app/posts/index.server.ts': { default: { plugin: hooks } },
      }),
    ).toThrow(/unknown sibling option 'plugin'/)
  })

  it('rejects a method list that leaves out GET', () => {
    for (const method of ['POST', ['POST', 'PUT']]) {
      expect(() =>
        buildRoutes(makeRouter(), {
          './routes/_app/posts/index.server.ts': { default: { hooks, routeOptions: { method } } },
        }),
      ).toThrow(
        './routes/_app/posts/index.server.ts sets routeOptions.method without GET, but a page must serve GET',
      )
    }
  })

  it('accepts a definition with route options and no hooks', () => {
    const routes = buildRoutes(makeRouter(), {
      './routes/_app/posts/index.server.ts': {
        default: defineSibling({ routeOptions: { render: 'buffered' } }),
      },
    })
    const postsIndex = routes.find((r) => r.name === '/_app/posts/')
    expect(postsIndex?.ownHooks).toBe(undefined)
    expect(postsIndex?.routeOptions).toEqual({ render: 'buffered' })
  })

  it('skips the catch-all when the tree already has one', () => {
    const splat = { id: '/$', path: '$', fullPath: '/$' }
    const routeTree = { id: '__root__', fullPath: '/', children: [splat] }
    const routes = buildRoutes({ routeTree, routesByPath: { '/$': splat } }, {})
    expect(routes.map((r) => r.name)).toEqual(['/$'])
  })
})

describe('buildRoutesFromTree', () => {
  const makeTree = () => {
    const rootRoute = createRootRoute()
    const layout = createRoute({ getParentRoute: () => rootRoute, id: '_app' })
    const index = createRoute({ getParentRoute: () => layout, path: '/' })
    const detail = createRoute({ getParentRoute: () => layout, path: 'posts/$id' })
    return rootRoute.addChildren([layout.addChildren([index, detail])])
  }

  it('emits the tree routes and skips the pathless layout', () => {
    const routes = buildRoutesFromTree(makeTree())
    expect(routes.map((r) => [r.path, r.name])).toEqual([
      ['/', '/_app/'],
      ['/posts/$id', '/_app/posts/$id'],
      ['/*', '__catch_all__'],
    ])
  })

  it('leaves the server route-tree cache for the app router to seed', () => {
    const routeTree = makeTree()
    globalThis.__TSR_CACHE__ = undefined
    buildRoutesFromTree(routeTree)
    expect(globalThis.__TSR_CACHE__).toBe(undefined)
    createRouter({ routeTree, caseSensitive: true })
    const seeded = globalThis.__TSR_CACHE__
    expect(seeded?.routeTree).toBe(routeTree)
    buildRoutesFromTree(routeTree)
    expect(globalThis.__TSR_CACHE__).toBe(seeded)
    globalThis.__TSR_CACHE__ = undefined
  })
})
