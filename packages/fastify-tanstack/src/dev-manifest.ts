import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { rootRouteId } from '@tanstack/router-core'
import type { ManifestScript, ServerManifest } from '@tanstack/router-core'
import type { ViteDevServer } from 'vite'
import { scanTags } from './csp.ts'

export const DEV_STYLES_PATH = '/@fastify-tanstack/dev-styles.css'

export function buildDevStylesHref(routeIds: ReadonlyArray<string>): string {
  return `${DEV_STYLES_PATH}?routes=${encodeURIComponent(routeIds.join(','))}`
}

// Dev counterpart to the vendored manifest-builder; <Scripts /> renders the result
export async function buildDevManifest(devServer: ViteDevServer): Promise<ServerManifest> {
  const indexHtmlPath = join(devServer.config.root, 'index.html')
  const indexHtml = await readFile(indexHtmlPath, 'utf8')
  const transformed = await devServer.transformIndexHtml('/', indexHtml)
  return {
    routes: { [rootRouteId]: { scripts: extractScriptTags(transformed) } },
  }
}

function extractScriptTags(html: string): ManifestScript[] {
  return scanTags(html)
    .filter((tag) => tag.name === 'script')
    .map((tag) => {
      const attrs = Object.fromEntries(tag.attrs.map((attr) => [attr.name, attr.value ?? '']))
      const content = tag.body ? html.slice(tag.body.start, tag.body.end) : ''
      return content.trim() ? { attrs, children: content } : { attrs }
    })
}
