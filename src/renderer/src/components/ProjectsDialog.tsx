import { useState } from 'react'
import type { Project } from '@shared/projects'
import { nextEncouragement } from '../encouragement'

interface Props {
  projects: Project[]
  activeId: string | null
  onOpen: (p: Project) => void
  onLocate: (p: Project) => void
  onAdd: () => void
  onRename: (p: Project, name: string) => void
  onRemove: (p: Project) => void
  onClose?: () => void
}

const when = (iso: string): string => {
  const d = new Date(iso)
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days} days ago`
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** Every folder you've worked in, most recent first, so you can jump straight back in. */
export function ProjectsDialog({ projects, activeId, onOpen, onLocate, onAdd, onRename, onRemove, onClose }: Props) {
  const [editing, setEditing] = useState<string | null>(null)
  const [name, setName] = useState('')
  // A kind word for Esther each time this opens. Click it for another.
  const [note, setNote] = useState(nextEncouragement)
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal projects" onClick={(e) => e.stopPropagation()}>
        <div className="projects-head">
          <h2>Projects</h2>
          <button className="primary" onClick={onAdd}>
            Add a folder…
          </button>
        </div>
        <button className="projects-note" title="Another one" onClick={() => setNote(nextEncouragement())}>
          <span className="projects-note-mark" aria-hidden>♥</span>
          <span key={note} className="projects-note-text">{note}</span>
        </button>
        {projects.length === 0 ? (
          <div className="projects-empty">
            <p>Each project is a folder of photos on this PC, like “Rubenfeld family shoot”.</p>
            <p className="muted">Your edits are saved inside the folder, so everything is still there when you come back.</p>
          </div>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.id} className={`project-row${p.id === activeId ? ' active' : ''}${p.missing ? ' missing' : ''}`}>
                <button className="project-main" onClick={() => (p.missing ? onLocate(p) : onOpen(p))} disabled={editing === p.id}>
                  {editing === p.id ? (
                    <input
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') {
                          onRename(p, name)
                          setEditing(null)
                        } else if (e.key === 'Escape') setEditing(null)
                      }}
                      onBlur={() => {
                        onRename(p, name)
                        setEditing(null)
                      }}
                    />
                  ) : (
                    <span className="project-name">{p.name}</span>
                  )}
                  <span className="project-meta">
                    {p.missing ? 'Folder not found. Click to find it.' : `${when(p.lastOpened)} · ${p.folder}`}
                  </span>
                </button>
                <span className="project-actions">
                  {p.missing && (
                    <button className="small" onClick={() => onLocate(p)}>
                      Locate…
                    </button>
                  )}
                  <button
                    className="ghost small"
                    onClick={() => {
                      setName(p.name)
                      setEditing(p.id)
                    }}
                  >
                    Rename
                  </button>
                  <button className="ghost small" title="Remove from this list. The folder and its photos stay untouched." onClick={() => onRemove(p)}>
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {onClose && (
          <div className="modal-actions">
            <button onClick={onClose}>Close</button>
          </div>
        )}
      </div>
    </div>
  )
}
