import { createFileRoute, Outlet } from '@tanstack/react-router'
import type { PropsWithChildren } from 'react'
import { ThemeProvider, useTheme } from '../lib/theme.tsx'

export const Route = createFileRoute('/_app')({
  component: AppLayout,
})

function AppLayout() {
  const { theme } = Route.useRouteContext()
  return (
    <ThemeProvider defaultTheme={theme}>
      <AppShell>
        <ThemeIndicator />
        <Outlet />
      </AppShell>
    </ThemeProvider>
  )
}

// Reads live theme, so it must sit below ThemeProvider
function AppShell({ children }: PropsWithChildren) {
  const { theme } = useTheme()
  return (
    <div className="app-shell" data-theme={theme}>
      {children}
    </div>
  )
}

function ThemeIndicator() {
  const { theme } = useTheme()
  return (
    <div className="theme-indicator">
      theme: <code>{theme}</code>
    </div>
  )
}
