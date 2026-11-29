import { useEffect, useRef, useState } from 'react'
import type { PhotoEntry } from '@shared/types'
import { api, type ExportStatus } from '../api'

interface Props {
  photos: PhotoEntry[]
  index: number
  onSelect: (i: number) => void
  exportStatus: Record<string, ExportStatus>
}

function Thumb({ photo }: { photo: PhotoEntry }) {
  const [url, setUrl] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    const el = ref.current
    if (!el) return
    // Only extract previews for thumbnails that scroll into view.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect()
        api
          .getPreview(photo.path)
          .then((p) => !cancelled && setUrl(p.url))
          .catch(() => undefined)
      }
    })
    io.observe(el)
    return () => {
      cancelled = true
      io.disconnect()
    }
  }, [photo.path])
  return <div className="thumb-img" ref={ref} style={url ? { backgroundImage: `url("${url}")` } : undefined} />
}

const STATUS_LABEL: Record<ExportStatus['state'], string> = {
  queued: 'Queued',
  rendering: 'Rendering…',
  done: 'Saved to edited',
  error: 'Export failed'
}

export function Filmstrip({ photos, index, onSelect, exportStatus }: Props) {
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <div className="filmstrip">
      {photos.map((p, i) => {
        const st = exportStatus[p.path]
        return (
          <button
            key={p.path}
            ref={i === index ? activeRef : undefined}
            className={i === index ? 'thumb active' : 'thumb'}
            onClick={() => onSelect(i)}
            title={p.name}
          >
            <Thumb photo={p} />
            <div className="thumb-meta">
              <span className="thumb-name">{p.name}</span>
              {p.isRaw && <span className="badge">RAW</span>}
              {p.edited && <span className="badge edited">Edited</span>}
            </div>
            {st && <div className={`thumb-status ${st.state}`}>{STATUS_LABEL[st.state]}</div>}
          </button>
        )
      })}
    </div>
  )
}
