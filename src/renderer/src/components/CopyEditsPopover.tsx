import { COPY_GROUPS, DEFAULT_COPY_GROUPS, type CopyGroup } from '@shared/copyEdits'

interface Props {
  fromName: string
  groups: CopyGroup[]
  onGroups: (g: CopyGroup[]) => void
  /** Name of the next photo in the strip, if there is one. */
  nextName: string | null
  /** Other selected photos (not counting this one). */
  selectedCount: number
  /** Every other photo shown in the strip. */
  allCount: number
  filtered: boolean
  busy: string | null
  clipFrom: string | null
  undoLabel: string | null
  onNext: () => void
  onSelected: () => void
  onAll: () => void
  onCopy: () => void
  onPaste: () => void
  onPastePrevious: () => void
  onUndo: () => void
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** One place to send this photo's look somewhere else: the next photo, a selection, or the gallery. */
export function CopyEditsPopover(p: Props) {
  const has = new Set(p.groups)
  const toggle = (id: CopyGroup) => p.onGroups(COPY_GROUPS.map((g) => g.id).filter((g) => (g === id ? !has.has(g) : has.has(g))))
  const lookOnly = p.groups.length === DEFAULT_COPY_GROUPS.length && DEFAULT_COPY_GROUPS.every((g) => has.has(g))
  const nothing = p.groups.length === 0
  return (
    <div className="copy-pop" role="dialog" aria-label="Copy edits" onPointerDown={(e) => e.stopPropagation()}>
      <div className="copy-pop-head">
        <div className="copy-pop-title">Copy edits</div>
        <div className="copy-pop-sub">from {p.fromName}</div>
      </div>

      <div className="copy-targets">
        <button className="copy-target" onClick={p.onNext} disabled={!p.nextName || nothing || !!p.busy}>
          <span className="copy-target-icon">→</span>
          <span className="copy-target-text">
            <span className="copy-target-name">Next photo</span>
            <span className="copy-target-meta">{p.nextName ?? 'This is the last photo'}</span>
          </span>
          <kbd>Ctrl+Shift+→</kbd>
        </button>
        <button className="copy-target" onClick={p.onSelected} disabled={!p.selectedCount || nothing || !!p.busy}>
          <span className="copy-target-icon">◫</span>
          <span className="copy-target-text">
            <span className="copy-target-name">Selected photos</span>
            <span className="copy-target-meta">{p.selectedCount ? plural(p.selectedCount, 'photo') : 'Ctrl+click or Shift+click photos in the strip'}</span>
          </span>
          <kbd>Ctrl+Shift+S</kbd>
        </button>
        <button className="copy-target primary-target" onClick={p.onAll} disabled={!p.allCount || nothing || !!p.busy}>
          <span className="copy-target-icon">▦</span>
          <span className="copy-target-text">
            <span className="copy-target-name">{p.filtered ? 'All photos shown' : 'All photos'}</span>
            <span className="copy-target-meta">{p.allCount ? `${plural(p.allCount, 'other photo')}${p.filtered ? ' in this filter' : ''}` : 'No other photos'}</span>
          </span>
          <kbd>Ctrl+Shift+A</kbd>
        </button>
      </div>
      {p.busy && (
        <div className="copy-busy">
          <span className="spinner" /> {p.busy}
        </div>
      )}

      <div className="copy-what-head">
        <span>What to copy</span>
        <span className="copy-presets">
          <button className={`link-button ${lookOnly ? 'on' : ''}`} onClick={() => p.onGroups([...DEFAULT_COPY_GROUPS])}>
            Look only
          </button>
          <span className="dot">·</span>
          <button className="link-button" onClick={() => p.onGroups(COPY_GROUPS.map((g) => g.id))}>
            Everything
          </button>
        </span>
      </div>
      <div className="copy-groups">
        {COPY_GROUPS.map((g) => (
          <label key={g.id} className={`copy-group ${g.byDefault ? '' : 'extra'}`} title={g.hint}>
            <input type="checkbox" checked={has.has(g.id)} onChange={() => toggle(g.id)} />
            <span>{g.label}</span>
          </label>
        ))}
      </div>
      <p className="copy-note">AI additions and removals stay on the photo they were made for.</p>

      <div className="copy-foot">
        <button className="copy-foot-btn" onClick={p.onCopy}>
          Copy <kbd>Ctrl+Shift+C</kbd>
        </button>
        <button className="copy-foot-btn" onClick={p.onPaste} disabled={!p.clipFrom || !!p.busy} title={p.clipFrom ? `Paste what you copied from ${p.clipFrom}` : 'Copy a photo first'}>
          Paste <kbd>Ctrl+Shift+V</kbd>
        </button>
        <button className="copy-foot-btn" onClick={p.onPastePrevious} disabled={!!p.busy} title="Give this photo the look of the photo before it">
          From previous <kbd>Ctrl+Alt+V</kbd>
        </button>
      </div>
      {p.undoLabel && (
        <button className="copy-undo" onClick={p.onUndo} disabled={!!p.busy}>
          ↶ Undo {p.undoLabel}
        </button>
      )}
    </div>
  )
}
