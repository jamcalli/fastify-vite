import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadVirtualModule, prefix, resolveId } from './virtual.ts'

describe('resolveId', () => {
  it('anchors built-in $app modules at the Vite root', async () => {
    const resolved = await resolveId.call({ root: '/nonexistent' }, '$app/routes.ts')
    expect(resolved).toBe('/$app/routes.ts')
    const [, virtual] = (resolved as string).split(prefix)
    expect(loadVirtualModule(virtual as string)?.code).toContain('createRootRoute')
  })

  it('normalizes prefixed and unprefixed specifiers to one id', async () => {
    const bare = await resolveId.call({ root: '/nonexistent' }, '$app/index.ts')
    const slashed = await resolveId.call({ root: '/nonexistent' }, '/$app/index.ts')
    expect(bare).toBe('/$app/index.ts')
    expect(slashed).toBe(bare)
  })

  it('leaves project overrides as real files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-virtual-'))
    try {
      const override = join(root, 'routes.ts')
      await writeFile(override, 'export default {}')
      expect(await resolveId.call({ root }, '$app/routes.ts')).toBe(override)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('ignores ids outside the $app prefix', async () => {
    expect(await resolveId.call({ root: '/nonexistent' }, './relative.ts')).toBe(undefined)
  })
})

describe('loadVirtualModule', () => {
  it('rewrites sibling discovery to the configured routes directory', () => {
    expect(loadVirtualModule('index.ts', 'src/routes')?.code).toContain("glob('/src/routes/**")
    expect(loadVirtualModule('index.ts')?.code).toContain("glob('/routes/**")
  })

  it('rejects near-miss names instead of reading nonexistent files', () => {
    expect(loadVirtualModule('index.tsx')).toBe(undefined)
    expect(loadVirtualModule('routes.tsx')).toBe(undefined)
    expect(loadVirtualModule('index.ts?t=1234')?.code).toContain('createAppRouter')
  })
})
