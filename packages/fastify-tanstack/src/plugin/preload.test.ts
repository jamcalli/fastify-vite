import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rollup } from 'vite'
import { describe, expect, it } from 'vitest'
import { normalizeViteClientBuild } from '../vendor/normalized-client-build.ts'
import { closeBundle } from './preload.ts'

const makeContext = (name: string, root: string, outDir: string) => ({
  environment: { name, config: { base: '/', root, build: { outDir } } },
  warn: () => {},
  error: (message: string): never => {
    throw new Error(message)
  },
})

describe('closeBundle', () => {
  it('writes the manifest into the ssr environment outDir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-preload-'))
    try {
      const entryChunk = {
        type: 'chunk',
        fileName: 'assets/entry.js',
        isEntry: true,
        imports: [],
        dynamicImports: [],
        moduleIds: [],
      } as unknown as Rollup.OutputChunk
      const bundle = { 'assets/entry.js': entryChunk } as unknown as Rollup.OutputBundle
      const state = { capturedClientBuild: normalizeViteClientBuild(bundle) }
      await closeBundle.call(makeContext('ssr', root, 'out/ssr-bundle'), state)
      const manifestPath = join(root, 'out/ssr-bundle/manifest.json')
      expect(existsSync(manifestPath)).toBe(true)
      expect(() => JSON.parse(readFileSync(manifestPath, 'utf8'))).not.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('follows transitive static imports for root preloads and stylesheets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-preload-'))
    try {
      const chunk = (fileName: string, imports: string[], css: string[], isEntry = false) =>
        ({
          type: 'chunk',
          fileName,
          isEntry,
          imports,
          dynamicImports: [],
          moduleIds: [],
          viteMetadata: { importedCss: new Set(css), importedAssets: new Set() },
        }) as unknown as Rollup.OutputChunk
      const bundle = {
        'assets/entry.js': chunk('assets/entry.js', ['assets/a.js'], ['assets/entry.css'], true),
        'assets/a.js': chunk('assets/a.js', ['assets/b.js'], ['assets/a.css']),
        'assets/b.js': chunk('assets/b.js', [], ['assets/b.css']),
      } as unknown as Rollup.OutputBundle
      const state = { capturedClientBuild: normalizeViteClientBuild(bundle) }
      await closeBundle.call(makeContext('ssr', root, 'out'), state)
      const manifest = JSON.parse(readFileSync(join(root, 'out/manifest.json'), 'utf8'))
      const rootRoute = manifest.routes.__root__
      expect(rootRoute.preloads).toEqual(['/assets/entry.js', '/assets/a.js', '/assets/b.js'])
      expect(rootRoute.css).toEqual(['/assets/b.css', '/assets/a.css', '/assets/entry.css'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('ignores non-ssr environments', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-preload-'))
    try {
      await closeBundle.call(makeContext('client', root, 'out/client'), {})
      expect(existsSync(join(root, 'out/client/manifest.json'))).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
