import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { CULL_ISSUE_LABEL, type CullFlag, type PhotoEntry } from '@shared/types'
import { api, type ExportStatus } from '../api'
import { busyTitle, type AiBusy } from '../aiJobs'

export type CullFilter = 'all' | 'picks' | 'best' | 'issues' | 'rejected' | 'unflagged' | 'unrated' | '1' | '2' | '3' | '4' | '5'

export const FILTER_LABEL: Record<CullFilter, string> = {
  all: 'All photos',
  picks: 'Picks',
  best: 'Best of each burst',
  issues: 'Has problems',
  '5': '★★★★★',
  '4': '★★★★ and up',
  '3': '★★★ and up',
  '2': '★★ and up',
  '1': '★ and up',
  unrated: 'No stars yet',
  unflagged: 'Not flagged',
  rejected: 'Rejected'
}

export function passesFilter(p: PhotoEntry, f: CullFilter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'picks':
      return p.flag === 'pick'
    case 'rejected':
      return p.flag === 'reject'
    case 'unflagged':
      return !p.flag
    case 'unrated':
      return !p.stars
    case 'best':
      // Photos on their own, plus only the best frame of each burst.
      return !p.burst || !!p.bestOfBurst
    case 'issues':
      return !!p.cullIssues?.length
    default:
      return (p.stars ?? 0) >= Number(f)
  }
}

interface Props {
  photos: PhotoEntry[]
  /** Indexes into `photos` that pass the filter, in order. */
  visible: number[]
  index: number
  selected: Set<string>
  onSelect: (i: number, e: MouseEvent) => void
  onStars: (i: number, stars: number) => void
  onFlag: (i: number, flag: CullFlag | undefined) => void
  onRemoveCopy: (i: number) => void
  exportStatus: Record<string, ExportStatus>
  filter: CullFilter
  onFilter: (f: CullFilter) => void
  cullBusy: string | null
  onAiCull: () => void
  /** AI jobs still running, by photo. */
  aiBusy: AiBusy
  /** Photos with AI results that arrived while another photo was open. */
  aiFresh: Set<string>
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

export function Filmstrip({ photos, visible, index, selected, onSelect, onStars, onFlag, onRemoveCopy, exportStatus, filter, onFilter, cullBusy, onAiCull, aiBusy, aiFresh }: Props) {
  const activeRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  const picks = photos.filter((p) => p.flag === 'pick').length
  return (
    <div className="filmstrip-wrap">
      <div className="cull-bar">
        <select value={filter} onChange={(e) => onFilter(e.target.value as CullFilter)} title="Show only some photos">
          {(Object.keys(FILTER_LABEL) as CullFilter[]).map((f) => (
            <option key={f} value={f}>
              {FILTER_LABEL[f]}
            </option>
          ))}
        </select>
        <button className="small" onClick={onAiCull} disabled={!!cullBusy} title="Finds bursts and blurry shots (free, on your computer), then Claude Sonnet rates every photo without stars: focus, closed eyes, expression, and the best of each burst. You can change any rating.">
          {cullBusy ?? 'AI cull'}
        </button>
      </div>
      <div className="cull-count muted">
        {visible.length} of {photos.length}
        {picks ? ` · ${picks} pick${picks === 1 ? '' : 's'}` : ''}
        {selected.size > 1 ? ` · ${selected.size} selected` : ''}
      </div>
      <div className="filmstrip">
        {visible.map((i) => {
          const p = photos[i]
          const st = exportStatus[p.path]
          const jobs = aiBusy[p.path]
          const cls = ['thumb', i === index ? 'active' : '', selected.has(p.path) && i !== index ? 'selected' : '', p.flag === 'reject' ? 'rejected' : '']
            .filter(Boolean)
            .join(' ')
          return (
            <div
              key={p.path}
              ref={i === index ? activeRef : undefined}
              className={cls}
              role="button"
              tabIndex={0}
              onClick={(e) => onSelect(i, e)}
              title={p.cullReason ? `${p.name}\nAI: ${p.cullReason}` : p.name}
            >
              <Thumb photo={p} />
              {jobs ? (
                <span className="ai-badge busy" title={busyTitle(jobs)}>
                  <span className="spinner" /> AI{jobs.length > 1 ? ` ×${jobs.length}` : ''}
                </span>
              ) : aiFresh.has(p.path) ? (
                <span className="ai-badge fresh" title="AI edits finished here while you were on another photo">
                  New
                </span>
              ) : null}
              <div className="thumb-meta">
                <span className="thumb-name">{p.name}</span>
                {p.isRaw && <span className="badge">RAW</span>}
                {p.copy ? <span className="badge copy">Copy {p.copy}</span> : null}
                {p.edited && <span className="badge edited">Edited</span>}
              </div>
              <div className="cull-row" onClick={(e) => e.stopPropagation()}>
                <span className="stars" title="Rate (keys 1-5, 0 clears)">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} className={(p.stars ?? 0) >= n ? 'star on' : 'star'} onClick={() => onStars(i, p.stars === n ? 0 : n)} aria-label={`${n} stars`}>
                      ★
                    </button>
                  ))}
                </span>
                {p.cullReason && <span className="ai-mark" title={`AI: ${p.cullReason}`}>AI</span>}
                <button
                  className={p.flag === 'pick' ? 'flag on pick' : 'flag'}
                  onClick={() => onFlag(i, p.flag === 'pick' ? undefined : 'pick')}
                  title="Pick (P)"
                  aria-label="Pick"
                >
                  ⚑
                </button>
                <button
                  className={p.flag === 'reject' ? 'flag on reject' : 'flag'}
                  onClick={() => onFlag(i, p.flag === 'reject' ? undefined : 'reject')}
                  title="Reject (X)"
                  aria-label="Reject"
                >
                  ✕
                </button>
                {p.copy ? (
                  <button className="flag" onClick={() => onRemoveCopy(i)} title="Remove this virtual copy (the original photo stays)" aria-label="Remove copy">
                    🗑
                  </button>
                ) : null}
              </div>
              {(!!p.burst || !!p.cullIssues?.length) && (
                <div className="cull-chips">
                  {p.burst ? (
                    <span className={p.bestOfBurst ? 'chip burst best' : 'chip burst'} title={p.bestOfBurst ? 'The best frame of this burst' : 'Part of a burst; another frame is better'}>
                      {p.bestOfBurst ? 'Best of burst' : 'Burst'}
                    </span>
                  ) : null}
                  {p.cullIssues?.map((k) => (
                    <span key={k} className="chip issue">
                      {CULL_ISSUE_LABEL[k] ?? k}
                    </span>
                  ))}
                </div>
              )}
              {st && <div className={`thumb-status ${st.state}`}>{STATUS_LABEL[st.state]}</div>}
            </div>
          )
        })}
        {!visible.length && <p className="muted side-empty">No photos match this filter.</p>}
      </div>
    </div>
  )
}
