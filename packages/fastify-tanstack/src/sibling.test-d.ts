import type { FastifyRequest } from 'fastify'
import { describe, expectTypeOf, it } from 'vitest'
import { defineSibling } from './sibling.ts'
import type { PageMethod, SiblingDefinition, SiblingRouteOptions } from './sibling.ts'

declare module 'fastify' {
  interface FastifyInstance {
    siblingTypeTestDb: { rows: string[] }
  }
  interface FastifyContextConfig {
    siblingTypeTestFlag?: number
  }
}

describe('defineSibling hooks', () => {
  it('types request params from the route generic', () => {
    defineSibling<{ Params: { id: string } }>({
      hooks: {
        preHandler: async (request) => {
          expectTypeOf(request.params.id).toEqualTypeOf<string>()
        },
      },
    })
  })

  it('gives Fastify the default request without a type argument', () => {
    defineSibling({
      hooks: {
        onRequest: async (request) => {
          expectTypeOf(request).toExtend<FastifyRequest>()
          expectTypeOf(request.params).toEqualTypeOf<unknown>()
        },
      },
    })
  })

  it('reaches app decorators through request.server', () => {
    defineSibling({
      hooks: {
        preHandler: async (request) => {
          expectTypeOf(request.server.siblingTypeTestDb.rows).toEqualTypeOf<string[]>()
        },
      },
    })
  })

  it('accepts an array of handlers', () => {
    defineSibling({ hooks: { preHandler: [async () => {}, async () => {}] } })
  })

  it('refuses hook names that are not request lifecycle hooks', () => {
    // @ts-expect-error onRoute is an application hook
    defineSibling({ hooks: { onRoute: () => {} } })
    // @ts-expect-error onReady is an application hook
    defineSibling({ hooks: { onReady: async () => {} } })
    // @ts-expect-error a misspelled hook is caught
    defineSibling({ hooks: { preHandlr: async () => {} } })
  })

  it('takes hooks as data, not a function', () => {
    // @ts-expect-error hooks is an object of lifecycle hooks
    defineSibling({ hooks: async () => {} })
  })
})

describe('defineSibling options', () => {
  it('checks every option of the default export', () => {
    expectTypeOf(
      defineSibling({
        hooks: { onRequest: async () => {} },
        routeOptions: { render: 'full' },
        cascadeHooks: true,
        overwriteHooks: false,
      }),
    ).toEqualTypeOf<SiblingDefinition>()
    // @ts-expect-error a misspelled option is caught
    defineSibling({ cascadeHook: true })
    // @ts-expect-error hooks is the only name for them
    defineSibling({ plugin: async () => {} })
  })
})

describe('SiblingRouteOptions', () => {
  it('requires GET in the method', () => {
    // @ts-expect-error a page must serve GET
    const post: SiblingRouteOptions = { method: 'POST' }
    // @ts-expect-error a method list must start with GET
    const list: SiblingRouteOptions = { method: ['POST'] }
    expectTypeOf([post, list]).toEqualTypeOf<SiblingRouteOptions[]>()
  })

  it('accepts GET alone or first, render modes and app route config', () => {
    const get: SiblingRouteOptions = { method: 'GET' }
    const options: SiblingRouteOptions = {
      render: 'buffered',
      method: ['GET', 'POST'],
      config: { siblingTypeTestFlag: 1 },
    }
    expectTypeOf(get.method).toEqualTypeOf<PageMethod | undefined>()
    expectTypeOf(options.render).toEqualTypeOf<'stream' | 'full' | 'buffered' | undefined>()
  })

  it('keeps url, handler and hooks out', () => {
    // @ts-expect-error the renderer owns the url
    const url: SiblingRouteOptions = { url: '/x' }
    // @ts-expect-error hooks belong in the sibling's hooks
    const hook: SiblingRouteOptions = { preHandler: async () => {} }
    expectTypeOf([url, hook]).toEqualTypeOf<SiblingRouteOptions[]>()
  })

  it('takes the route generic too', () => {
    defineSibling<{ Params: { id: string } }>({
      routeOptions: {
        errorHandler(_error, request) {
          expectTypeOf(request.params.id).toEqualTypeOf<string>()
        },
      },
    })
  })
})
