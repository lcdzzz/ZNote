import { type FormEvent, type ReactNode, useEffect, useId, useRef } from 'react'
import { File, FileCode2, FileSpreadsheet, FileText, Folder, Image, Presentation, X } from 'lucide-react'
import type { Kind } from './api'

export function KindIcon({ kind, size = 16 }: { kind: Kind; size?: number }) {
  if (kind === 'folder') return <Folder size={size} className="kind-folder" />
  if (kind === 'sheet') return <FileSpreadsheet size={size} className="kind-sheet" />
  if (kind === 'image') return <Image size={size} />
  if (kind === 'office') return <Presentation size={size} />
  if (kind === 'text') return <FileCode2 size={size} />
  if (kind === 'file') return <File size={size} />
  return <FileText size={size} className={kind === 'note' ? 'kind-note' : undefined} />
}

export function Dialog({ title, children, onClose, onSubmit, error }: {
  title: string
  children: ReactNode
  onClose: () => void
  onSubmit?: (event: FormEvent) => void
  error?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const field = dialog.querySelector<HTMLElement>('input:checked') ?? dialog.querySelector<HTMLElement>('input, textarea, select')
    field?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onClick={event => { if (event.target === event.currentTarget) closeRef.current() }}
      onCancel={event => { event.preventDefault(); closeRef.current() }}
    >
      <div className="dialog-inner">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button aria-label="关闭" className="icon-button" type="button" onClick={onClose}><X size={17} /></button>
        </header>
        {error && <div className="dialog-error" role="alert">{error}</div>}
        {onSubmit ? <form onSubmit={onSubmit}>{children}</form> : children}
      </div>
    </dialog>
  )
}
