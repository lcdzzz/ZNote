import { useEffect, useRef } from 'react'

export function useFindShortcut(open: (replace: boolean) => void, canReplace = true) {
  const action = useRef(open)
  action.current = open
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
          document.querySelector('dialog[open]')) return
      const key = event.key.toLowerCase()
      if (key !== 'f' && (key !== 'r' || !canReplace)) return
      event.preventDefault()
      action.current(key === 'r')
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [canReplace])
}
