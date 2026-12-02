import { FIX_CATEGORY_LABEL, type FixSuggestion } from '@shared/fixes'
import type { Geometry } from '@shared/geometry'

export interface FixesState {
  fixes: FixSuggestion[]
  /** Ids the photographer kept ticked. */
  checked: string[]
  /** Applied fixes: fix id -> the pin id it became, or "crop". */
  applied: Record<string, string>
  /** The crop from before a suggested crop was applied, so removing it puts that back. */
  cropBefore?: Geometry
}

interface Props {
  state: FixesState | null
  busy: boolean
  applying: boolean
  onSuggest: () => void
  onToggle: (id: string) => void
  onApply: () => void
  onRemove: (id: string) => void
}

/** "Suggest fixes": Claude's list for this photo, with checkboxes and one "Apply" button. */
export function FixesPanel({ state, busy, applying, onSuggest, onToggle, onApply, onRemove }: Props) {
  const pending = state ? state.fixes.filter((f) => !state.applied[f.id]) : []
  const chosen = state ? pending.filter((f) => state.checked.includes(f.id)) : []
  return (
    <div className="suggest-box fixes-box">
      <div className="panel-header">
        <span className="panel-title">Suggested fixes</span>
        <button className="small" onClick={onSuggest} disabled={busy || applying} title="Claude Sonnet looks at this photo and lists what it would fix: colour, light, crop, retouching and distractions to remove">
          {busy ? 'Looking…' : state ? 'Suggest again' : 'Suggest fixes'}
        </button>
      </div>
      {!state ? (
        <p className="muted">Claude reviews this photo and lists what it would fix. Untick anything you don’t want, then apply the rest in one click. Each fix becomes its own edit you can remove.</p>
      ) : !state.fixes.length ? (
        <p className="muted">Nothing to fix: this photo already looks finished.</p>
      ) : (
        <>
          <div className="suggest-list">
            {state.fixes.map((f) => {
              const done = !!state.applied[f.id]
              return (
                <div key={f.id} className={done ? 'fix-item done' : 'fix-item'}>
                  {done ? (
                    <span className="fix-check" aria-label="Applied">
                      ✓
                    </span>
                  ) : (
                    <input type="checkbox" checked={state.checked.includes(f.id)} onChange={() => onToggle(f.id)} disabled={applying} aria-label={`Include: ${f.title}`} />
                  )}
                  <div className="fix-text">
                    <div>
                      <b>{f.title}</b> <span className="pin-kind">{FIX_CATEGORY_LABEL[f.category]}</span>
                    </div>
                    {f.why && <div className="muted">{f.why}</div>}
                  </div>
                  {done && (
                    <button className="link-button" onClick={() => onRemove(f.id)} title="Take this fix back out">
                      Remove
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          {pending.length > 0 && (
            <button className="primary fix-apply" onClick={onApply} disabled={applying || !chosen.length}>
              {applying ? 'Applying…' : chosen.length === pending.length ? `Apply all ${chosen.length}` : `Apply ${chosen.length} of ${pending.length}`}
            </button>
          )}
        </>
      )}
    </div>
  )
}
