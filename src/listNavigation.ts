export function nextListIndex(key: string, count: number, current: number) {
  if (!count || (key !== 'ArrowDown' && key !== 'ArrowUp')) return null
  const index = Math.min(current, count - 1)
  return (index + (key === 'ArrowDown' ? 1 : -1) + count) % count
}
