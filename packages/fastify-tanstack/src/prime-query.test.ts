import type { DataTag } from '@tanstack/query-core'
import type { FastifyRequest } from 'fastify'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { applyPrimedQueries, primeQuery } from './prime-query.ts'

const makeRequest = () => ({}) as FastifyRequest

describe('primeQuery', () => {
  it('accumulates entries on the request', () => {
    const request = makeRequest()
    primeQuery(request, { queryKey: ['a'] }, 1)
    primeQuery(request, { queryKey: ['b'] }, 2)
    expect(request.ssrQueryCache).toEqual([
      { queryKey: ['a'], data: 1 },
      { queryKey: ['b'], data: 2 },
    ])
  })

  it('types data from a tagged queryOptions() key', () => {
    const request = makeRequest()
    const queryKey = ['card'] as unknown as DataTag<['card'], { name: string }>
    primeQuery(request, { queryKey }, { name: 'Bolt' })
    // @ts-expect-error data must match the tagged shape
    primeQuery(request, { queryKey }, { name: 1 })
    // @ts-expect-error an explicit type argument checks data behind an untagged key
    primeQuery<{ name: string }>(request, { queryKey: ['x'] }, { nope: true })
    expectTypeOf(primeQuery<number>)
      .parameter(2)
      .toEqualTypeOf<number>()
  })
})

describe('applyPrimedQueries', () => {
  it('drains entries into the query client', () => {
    const request = makeRequest()
    primeQuery(request, { queryKey: ['a'] }, 1)
    const applied: unknown[][] = []
    applyPrimedQueries(request, {
      setQueryData(queryKey, updater) {
        applied.push([queryKey, (updater as () => unknown)()])
      },
    })
    expect(applied).toEqual([[['a'], 1]])
  })

  it('stores function-valued data instead of invoking it', () => {
    const request = makeRequest()
    const fn = () => 'x'
    primeQuery(request, { queryKey: ['f'] }, fn)
    let stored: unknown
    applyPrimedQueries(request, {
      setQueryData(_queryKey, updater) {
        stored = (updater as () => unknown)()
      },
    })
    expect(stored).toBe(fn)
  })

  it('tolerates a missing request', () => {
    expect(() => applyPrimedQueries(undefined, { setQueryData() {} })).not.toThrow()
  })
})
