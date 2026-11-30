import { useState } from 'react'
import type { StyleTemplate } from '@shared/templates'

interface Props {
  templates: StyleTemplate[]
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

/** Save a look once and apply it anywhere; learn one from your edits; use other people's. */
export function TemplatesPanel(p: Props) {
  const [selected, setSelected] = useState<string>('')
  const [naming, setNaming] = useState<null | 'save' | 'learn'>(null)
  const [name, setName] = useState('')
  const t = p.templates.find((x) => x.id === selected) ?? p.templates[0]

  const submit = () => {
    const n = name.trim()
    if (!n || !naming) return
    if (naming === 'save') p.onSave(n)
    else p.onLearn(n)
    setNaming(null)
    setName('')
  }

  return (
    <div className="templates">
      <div className="section-title">Templates</div>
      {p.templates.length > 0 ? (
        <>
          <select value={t?.id ?? ''} onChange={(e) => setSelected(e.target.value)} disabled={!!p.busy}>
            {p.templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} · {SOURCE[x.source]}
                {x.learnedFrom ? ` from ${x.learnedFrom} photos` : ''}
              </option>
            ))}
          </select>
          {t?.crs && (
            <p className="muted small-text">
              Includes Lightroom settings with no slider here (colour mixer, curves, film colour, grain). The exported file gets the full look; the
              preview shows the main sliders only.
            </p>
          )}
          <div className="template-actions">
            <button className="small primary" disabled={!t || !!p.busy} onClick={() => t && p.onApply(t, false)} title="Apply to this photo">
              Apply
            </button>
            <button className="small" disabled={!t || !!p.busy || p.photoCount < 2} onClick={() => t && p.onApply(t, true)}>
              Apply to all {p.photoCount}
            </button>
            <button className="small ghost" disabled={!t || !!p.busy} onClick={() => t && p.onShare(t)} title="Save as a file to share">
              Share
            </button>
            <button className="small ghost" disabled={!t || !!p.busy} onClick={() => t && p.onDelete(t)}>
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
