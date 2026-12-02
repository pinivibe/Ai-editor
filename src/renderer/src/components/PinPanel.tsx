import { useState, type KeyboardEvent } from 'react'
import type { AdjustmentKey, PointEdit } from '@shared/types'
import { Sliders } from './Sliders'
import type { MaskTool } from './Viewer'

export type MaskOp = 'invert' | 'expand' | 'contract' | 'refine'

interface Props {
  pin: PointEdit
  index: number
  onReply: (text: string) => void
  onAdjust: (key: AdjustmentKey, value: number) => void
  onUpdate: (patch: Partial<PointEdit>) => void
  onDelete: () => void
  onClose: () => void
  showMask: boolean
  onToggleMask: () => void
  onRegenerate: () => void
  maskTool: MaskTool | null
  onMaskTool: (t: MaskTool | null) => void
  brushSize: number
  onBrushSize: (v: number) => void
  autoMask: boolean
  onAutoMask: (v: boolean) => void
  onMaskOp: (op: MaskOp) => void
  maskBusy: boolean
}

const TOOL_HELP: Record<MaskTool, string> = {
  add: 'Click on anything to add it to the selection.',
  subtract: 'Click on anything to take it out of the selection.',
  brush: 'Paint over the photo to add to the selection.',
  erase: 'Paint over the photo to remove from the selection.'
}

const GEN_LABEL = { remove: 'Removed by the image AI', paint: 'Painted by the image AI' } as const

export function PinPanel(props: Props) {
  const { pin, index, onReply, onAdjust, onUpdate, onDelete, onClose, showMask, onToggleMask, onRegenerate } = props
  const { maskTool, onMaskTool, maskBusy } = props
  // The selection can be edited for tonal edits and removals (paint edits have their own area).
  const canEditMask = pin.scope === 'local' && (!pin.gen || pin.gen.kind === 'remove')
  const tool = (t: MaskTool, label: string, title: string) => (
    <button className={maskTool === t ? 'ghost small active' : 'ghost small'} title={title} onClick={() => onMaskTool(maskTool === t ? null : t)}>
      {label}
    </button>
  )
  const [text, setText] = useState('')
  const send = () => {
    if (!text.trim() || pin.status === 'thinking' || pin.gen?.status === 'working') return
    onReply(text.trim())
    setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }
  const keys = Object.keys(pin.adjustments) as AdjustmentKey[]
  return (
    <div className="pin-panel">
      <div className="panel-header">
        <span className="pin-badge">{index + 1}</span>
        <span className="panel-title">{pin.gen ? 'AI edit' : pin.scope === 'local' ? 'Point edit' : 'Whole-photo edit'}</span>
        <button className="ghost small" onClick={onClose} title="Close (Esc)">
          ✕
        </button>
      </div>

      <div className="thread">
        {pin.thread.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
          </div>
        ))}
        {pin.status === 'thinking' && <div className="msg assistant thinking">Working on it…</div>}
        {pin.status === 'error' && <div className="msg error">{pin.error}</div>}
        {pin.gen?.status === 'working' && (
          <div className="msg assistant thinking">
            {pin.gen.kind === 'remove' ? 'The image AI is removing it…' : 'The image AI is painting it…'}
          </div>
        )}
        {pin.gen?.status === 'error' && <div className="msg error">{pin.gen.error}</div>}
      </div>

      {pin.gen && pin.gen.status !== 'working' && (
        <div className="gen-box">
          <div className="gen-title">
            {pin.gen.description} · <span className="muted">{GEN_LABEL[pin.gen.kind]}</span>
          </div>
          <div className="row">
            <button className="ghost small" onClick={onRegenerate}>
              {pin.gen.status === 'error' ? 'Try again' : 'Make another version'}
            </button>
          </div>
        </div>
      )}

      <div className="reply">
        <textarea
          rows={2}
          placeholder="Reply, e.g. “a bit less” or “warmer too”"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <button className="primary" onClick={send} disabled={!text.trim() || pin.status === 'thinking' || pin.gen?.status === 'working'}>
          Send
        </button>
      </div>

      <div className="pin-controls">
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={pin.enabled} onChange={(e) => onUpdate({ enabled: e.target.checked })} />
            On
          </label>
          <select value={pin.scope} onChange={(e) => onUpdate({ scope: e.target.value as PointEdit['scope'] })}>
            <option value="local">Selected area</option>
            <option value="global">Whole photo</option>
          </select>
          {pin.scope === 'local' && (
            <button className={showMask ? 'ghost small active' : 'ghost small'} onClick={onToggleMask}>
              {showMask ? 'Hide mask' : 'Show mask'}
            </button>
          )}
        </div>
        {canEditMask && (
          <div className="mask-tools">
            <div className="row">
              <span className="section-title" style={{ margin: 0, flex: 1 }}>
                Selection
              </span>
              {maskBusy && <span className="spinner" />}
            </div>
            <div className="row">
              {tool('add', '+ Add', 'Click something on the photo to add it to the selection')}
              {tool('subtract', '− Subtract', 'Click something on the photo to take it out of the selection')}
              {tool('brush', 'Brush', 'Paint the selection on by hand')}
              {tool('erase', 'Erase', 'Paint the selection away by hand')}
            </div>
            <div className="row">
              <button className="ghost small" disabled={maskBusy} onClick={() => props.onMaskOp('expand')} title="Grow the selection a little all round">
                Expand
              </button>
              <button className="ghost small" disabled={maskBusy} onClick={() => props.onMaskOp('contract')} title="Shrink the selection a little all round">
                Contract
              </button>
              <button className="ghost small" disabled={maskBusy} onClick={() => props.onMaskOp('invert')} title="Select everything that isn't selected now">
                Invert
              </button>
              <button className="ghost small" disabled={maskBusy} onClick={() => props.onMaskOp('refine')} title="Snap the edge to the photo's edges (hair, branches)">
                Refine edge
              </button>
            </div>
            {(maskTool === 'brush' || maskTool === 'erase') && (
              <>
                <label className="slider-row">
                  <span className="slider-label">Size</span>
                  <input type="range" min={0.004} max={0.12} step={0.001} value={props.brushSize} onChange={(e) => props.onBrushSize(Number(e.target.value))} />
                  <span className="slider-value">{Math.round(props.brushSize * 1000) / 10}%</span>
                </label>
                <label className="check" title="Only paint over colours like the one under the brush centre, so the brush stops at edges">
                  <input type="checkbox" checked={props.autoMask} onChange={(e) => props.onAutoMask(e.target.checked)} />
                  Auto mask (stop at edges)
                </label>
              </>
            )}
            {maskTool && <div className="mask-note">{TOOL_HELP[maskTool]} Esc when done.</div>}
            {!maskTool && (
              <div className="mask-note">
                Wrong area? Fix it here, or just say so below (“include her hair”, “not the trees”).
              </div>
            )}
          </div>
        )}
        {pin.scope === 'local' && (
          <label className="slider-row">
            <span className="slider-label" title="How far the edit fades out into the area around it">Blend</span>
            <input
              type="range"
              min={0}
              max={0.15}
              step={0.001}
              value={pin.feather}
              onChange={(e) => onUpdate({ feather: Number(e.target.value) })}
            />
            <span className="slider-value">{Math.round(pin.feather * 1000) / 10}%</span>
          </label>
        )}
      </div>

      {keys.length > 0 && (
        <>
          <div className="section-title">Light and colour in this area</div>
          <Sliders values={pin.adjustments} onChange={onAdjust} keys={keys} compact />
        </>
      )}
      <details className="more-sliders">
        <summary>{keys.length ? 'More sliders for this area' : 'Adjust light and colour in this area'}</summary>
        <Sliders values={pin.adjustments} onChange={onAdjust} compact />
      </details>

      <button className="danger" onClick={onDelete}>
        Delete this edit
      </button>
    </div>
  )
}
