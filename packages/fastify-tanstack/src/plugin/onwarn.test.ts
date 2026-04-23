import type { Plugin, Rollup, UserConfig } from 'vite'
import { describe, expect, it } from 'vitest'
import viteFastifyTanstackPlugin from './index.ts'

const NOISE = {
  code: 'PLUGIN_WARNING',
  message: 'this dynamic import will not move module into another chunk',
} as Rollup.RollupLog

const OTHER = { code: 'CIRCULAR_DEPENDENCY', message: 'circular' } as Rollup.RollupLog

function applyConfigHook(config: UserConfig) {
  const plugin = viteFastifyTanstackPlugin().find(
    (p) => p.name === 'vite-plugin-tanstack-fastify',
  ) as Plugin
  const hook = plugin.config as (config: UserConfig, env: { command: string }) => void
  hook(config, { command: 'build' })
  return config.build?.rollupOptions?.onwarn as NonNullable<
    NonNullable<NonNullable<UserConfig['build']>['rollupOptions']>['onwarn']
  >
}

describe('configHook onwarn', () => {
  it('filters the known-noise warning and defaults the rest', () => {
    const seen: unknown[] = []
    const onwarn = applyConfigHook({})
    onwarn(NOISE, (warning) => seen.push(warning))
    onwarn(OTHER, (warning) => seen.push(warning))
    expect(seen).toEqual([OTHER])
  })

  it('defers to a user-provided onwarn instead of clobbering it', () => {
    const seen: unknown[] = []
    const userOnwarn = (warning: Rollup.RollupLog) => seen.push(warning)
    const onwarn = applyConfigHook({ build: { rollupOptions: { onwarn: userOnwarn } } })
    onwarn(NOISE, () => seen.push('default'))
    onwarn(OTHER, () => seen.push('default'))
    expect(seen).toEqual([OTHER])
  })
})
