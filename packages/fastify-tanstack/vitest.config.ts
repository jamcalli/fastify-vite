import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Never pick up compiled output under dist
    include: ['src/**/*.test.ts'],
    // The build tsconfig excludes test files, so type tests get their own
    typecheck: { tsconfig: './tsconfig.typecheck.json', include: ['src/**/*.test-d.ts'] },
  },
})
