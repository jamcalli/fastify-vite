import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rootRouteId } from '@tanstack/router-core'
import type { ViteDevServer } from 'vite'
import { describe, expect, it } from 'vitest'
import { buildDevManifest, buildDevStylesHref, DEV_STYLES_PATH } from './dev-manifest.ts'

describe('buildDevStylesHref', () => {
  it('encodes route ids into the query string', () => {
    expect(buildDevStylesHref(['/', '/posts/$id'])).toBe(
      `${DEV_STYLES_PATH}?routes=${encodeURIComponent('/,/posts/$id')}`,
    )
  })
})

describe('buildDevManifest', () => {
  it('collects transformed index.html scripts under the root route', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-dev-manifest-'))
    try {
      await writeFile(join(root, 'index.html'), '<html><body></body></html>')
      const devServer = {
        config: { root },
        transformIndexHtml: async () =>
          '<script type="module" src="/@vite/client"></script><script>init()</script>',
      } as unknown as ViteDevServer
      const manifest = await buildDevManifest(devServer)
      expect(manifest.routes[rootRouteId]?.scripts).toEqual([
        { attrs: { type: 'module', src: '/@vite/client' } },
        { attrs: {}, children: 'init()' },
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
