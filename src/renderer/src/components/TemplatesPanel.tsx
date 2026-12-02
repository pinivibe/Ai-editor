import { useEffect, useRef, useState } from 'react'
import type { StyleTemplate } from '@shared/templates'

interface Props {
  templates: StyleTemplate[]
  /** The look being tried on in the preview, if any. */
  previewId: string | null
  /** The look this photo has now. */
  appliedId: string | null
  /** Small pictures of this photo in each look, by template id ('current' = as it is now). */
  thumbs: Record<string, string>
  /** Try a look on in the preview without changing the photo (null goes back to the photo). */
  onPreview: (t: StyleTemplate | null) => void
  photoCount: number
  editedCount: number
  busy: string | null
  onSave: (name: string) => void
  onLearn: (name: string) => void
  onApply: (t: StyleTemplate, all: boolean) => void
  onImport: () => void
  onShare: (t: StyleTemplate) => void
  onDelete: (t: StyleTemplate) => void
}

const SOURCE: Record<StyleTemplate['source'], string> = { mine: 'Saved look', learned: 'Learned', imported: 'Imported' }

/**
 * Save a look once and apply it anywhere; learn one from your edits; use other people's.
 * Hovering a look, or moving through the list with the arrow keys, shows it on the photo at
 * once; click or Return applies it, Esc goes back to the photo as it was.
 */
export function TemplatesPanel(p: Props) {
  const [selected, setSelected] = useState<string>('')
  const [naming, setNaming] = useState<null | 'save' | 'learn'>(null)
  const [name, setName] = useState('')
  const [filter, setFilter] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  /** True while browsing with the keys: then moving the mouse away keeps the look shown. */
  const byKeys = useRef(false)
  const q = filter.trim().toLowerCase()
  const shown = q ? p.templates.filter((x) => x.name.toLowerCase().includes(q) || SOURCE[x.source].toLowerCase().includes(q)) : p.templates
  const t = p.templates.find((x) => x.id === (p.previewId ?? selected)) ?? p.templates.find((x) => x.id === p.appliedId) ?? p.templates[0]

  // Keep the look being browsed in view.
  useEffect(() => {
    if (!p.previewId) return
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(p.previewId)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [p.previewId])

  const submit = () => {
    const n = name.trim()
    if (!n || !naming) return
    if (naming === 'save') p.onSave(n)
    else p.onLearn(n)
    setNaming(null)
    setName('')
  }

  const apply = (x: StyleTemplate) => {
    setSelected(x.id)
    p.onApply(x, false)
  }

  /** Arrow keys browse the looks (each one shown on the photo), Return applies, Esc reverts. */
  const onKey = (e: React.KeyboardEvent) => {
    if (p.busy || !shown.length) return
    const at = shown.findIndex((x) => x.id === p.previewId)
    const from = at >= 0 ? at : shown.findIndex((x) => x.id === (selected || p.appliedId))
    let next = -1
    if (e.key === 'ArrowDown') next = from < 0 ? 0 : Math.min(shown.length - 1, from + 1)
    else if (e.key === 'ArrowUp') next = from < 0 ? shown.length - 1 : Math.max(0, from - 1)
    else if (e.key === 'Home' || e.key === 'PageUp') next = 0
    else if (e.key === 'End' || e.key === 'PageDown') next = shown.length - 1
    else if (e.key === 'Enter') {
      const x = at >= 0 ? shown[at] : shown.length === 1 ? shown[0] : null
      if (x) {
        e.preventDefault()
        e.stopPropagation()
        apply(x)
      }
      return
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (p.previewId) p.onPreview(null)
      else if (filter) setFilter('')
      else (e.target as HTMLElement).blur()
      return
    } else return
    e.preventDefault()
    e.stopPropagation()
    if (e.target instanceof HTMLInputElement) listRef.current?.focus()
    byKeys.current = true
    setSelected(shown[next].id)
    p.onPreview(shown[next])
  }

  return (
    <div className="templates">
      <div className="panel-header looks-header">
        <span className="section-title">Templates{p.templates.length ? ` · ${p.templates.length}` : ''}</span>
        {p.thumbs.current && (
          <span className="look-before" title="This photo as it is now">
            <img src={p.thumbs.current} alt="" />
          </span>
        )}
      </div>
      {p.templates.length > 0 ? (
        <>
          {p.templates.length > 6 && (
            <input
              className="look-filter"
              type="search"
              placeholder="Filter looks"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={onKey}
            />
          )}
          <div
            ref={listRef}
            className="look-list"
            role="listbox"
            aria-label="Templates"
            aria-activedescendant={p.previewId ? `look-${p.previewId}` : undefined}
            tabIndex={0}
            onKeyDown={onKey}
            onMouseLeave={() => {
              // Moving the mouse away goes back to the photo, unless you're browsing with the keys.
              if (!byKeys.current) p.onPreview(null)
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(':hover')) p.onPreview(null)
            }}
          >
            {shown.map((x) => {
              const thumb = p.thumbs[x.id]
              const cls = ['look-row', x.id === p.previewId ? 'previewing' : '', x.id === (selected || p.appliedId) && !p.previewId ? 'selected' : ''].filter(Boolean).join(' ')
              return (
                <div
                  key={x.id}
                  id={`look-${x.id}`}
                  data-id={x.id}
                  role="option"
                  aria-selected={x.id === p.previewId}
                  className={cls}
                  onMouseEnter={() => {
                    if (p.busy) return
                    byKeys.current = false
                    p.onPreview(x)
                  }}
                  onClick={() => !p.busy && apply(x)}
                  title={x.crs ? 'Includes Lightroom settings with no slider here; the exported file gets the full look.' : 'Click to apply'}
                >
                  <span className="look-thumb">{thumb ? <img src={thumb} alt="" /> : <span className="look-thumb-empty" />}</span>
                  <span className="look-text">
                    <span className="look-name">{x.name}</span>
                    <span className="look-source">
                      {SOURCE[x.source]}
                      {x.learnedFrom ? ` from ${x.learnedFrom} photos` : ''}
                      {x.crs ? ' · partial preview' : ''}
                    </span>
                  </span>
                  {x.id === p.appliedId && <span className="look-check" aria-label="Applied">✓</span>}
                </div>
              )
            })}
            {!shown.length && <p className="muted small-text look-none">No looks match “{filter}”.</p>}
          </div>
          <p className="muted small-text look-hint">
            Hover or use <kbd>↑</kbd> <kbd>↓</kbd> to see each look on the photo · click or <kbd>↵</kbd> to apply · <kbd>esc</kbd> to go back
          </p>
          {t?.crs && (
            <p className="muted small-text">
              “{t.name}” includes Lightroom settings with no slider here (curves, film colour, grain). The exported file gets the full look; the preview shows
              the main sliders only.
            </p>
          )}
          {t && <div className="look-selected">{t.name}</div>}
          <div className="template-actions">
            <button className="small" disabled={!t || !!p.busy || p.photoCount < 2} onClick={() => t && p.onApply(t, true)} title={t ? `Apply “${t.name}” to every photo` : undefined}>
              Apply to all {p.photoCount}
            </button>
            <button className="small ghost" disabled={!t || !!p.busy} onClick={() => t && p.onShare(t)} title="Save as a file to share">
              Share
            </button>
            <button className="small ghost" disabled={!t || !!p.busy} onClick={() => t && p.onDelete(t)} title={t ? `Delete “${t.name}”` : undefined}>
              Delete
            </button>
          </div>
        </>
      ) : (
        <p className="muted small-text">Save a look once, then apply it to any photo. You can also import other people’s templates and Lightroom presets.</p>
      )}
      {naming ? (
        <div className="template-name">
          <input
            autoFocus
            placeholder={naming === 'save' ? 'Name this look' : 'Name your style'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
              if (e.key === 'Escape') setNaming(null)
            }}
          />
          <button className="small primary" disabled={!name.trim()} onClick={submit}>
            Save
          </button>
          <button className="small ghost" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="template-actions">
          <button className="small" disabled={!!p.busy} onClick={() => setNaming('save')} title="Save this photo's whole-photo look">
            Save this look
          </button>
          <button
            className="small"
            disabled={!!p.busy || p.editedCount < 2}
            onClick={() => setNaming('learn')}
            title={p.editedCount < 2 ? 'Edit at least 2 photos first' : `Learn the typical look of your ${p.editedCount} edited photos`}
          >
            Learn my style
          </button>
          <button className="small ghost" disabled={!!p.busy} onClick={p.onImport} title="AI Photo Editor templates or Lightroom .xmp presets">
            Import…
          </button>
        </div>
      )}
      {p.busy && <p className="muted small-text">{p.busy}</p>}
    </div>
  )
}
