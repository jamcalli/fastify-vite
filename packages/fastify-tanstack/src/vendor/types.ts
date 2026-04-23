// Vendored from @tanstack/start-plugin-core@1.173.1 (MIT, Copyright (c) 2021-present Tanner Linsley).
// Source: https://github.com/TanStack/router/blob/b8fbe03407df72f2c951a40b66255a47ff70635a/packages/start-plugin-core/src/types.ts (subset)
// See ./LICENSE and ./README.md.

export interface NormalizedClientChunk {
  fileName: string
  isEntry: boolean
  /**
   * Chunks this chunk imports statically. Rolldown and Rsbuild report direct
   * imports only, so consumers must walk the graph to reach transitive chunks
   * instead of treating the list as complete.
   */
  imports: Array<string>
  dynamicImports: Array<string>
  css: Array<string>
  routeFilePaths: Array<string>
  hydrationIds: Array<string>
}

export interface NormalizedClientBuild {
  entryChunkFileName: string
  chunksByFileName: ReadonlyMap<string, NormalizedClientChunk>
  cssContentByFileName?: ReadonlyMap<string, string>
}
