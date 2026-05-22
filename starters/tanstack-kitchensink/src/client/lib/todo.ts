export const todoListQueryKey = ['todoList'] as const

// queryFn for client-side navigations; SSR reads the primed value instead
export async function fetchTodoList(): Promise<string[]> {
  const res = await fetch('/api/todo/items')
  return res.json()
}
