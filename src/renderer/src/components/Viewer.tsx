import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PointEdit } from '@shared/types'
import { maskOutline } from '@shared/maskOps'

/** A new pin being placed: the click, and the selection candidates the model offered. */
export interface DraftState {
  x: number
  y: number
  masking: boolean
  /** Candidate selections, smallest first (once the model has answered). */
  masks?: Float32Array[]
  /** Which candidate is used. */
  pick?: number
  fallback?: boolean
  /** Made by painting with the brush (the mask is final, no model edge snapping). */
  painted?: boolean
  /** Where the prompt box opens (0..1): beside the end of the stroke. */
  ax?: number
  ay?: number
}

/** Editing a pin's selection by hand. */
export type MaskTool = 'add' | 'subtract' | 'brush' | 'erase'

interface Props {
  width: number
  height: number
  rendered: ImageData | null
  original: HTMLCanvasElement | null
  showOriginal: boolean
  pins: PointEdit[]
  selectedId: string | null
  draft: DraftState | null
  /** What the edit affects (with its blend), tinted over the photo. */
  overlayMask: Float32Array | null
  /** The selection itself; its outline is drawn so the edge is easy to judge. */
  outlineMask?: Float32Array | null
  /** Selection editing: clicks add / subtract, drags paint. */
  maskTool?: MaskTool | null
  /** Brush radius as a fraction of the photo's long edge. */
  brushSize?: number
  onBrush?: (phase: 'down' | 'move' | 'up', x: number, y: number) => void
  /** Brush-to-select: drag paints a new selection, a prompt box opens on release. */
  paintSelect?: boolean
  onPaintSelect?: (phase: 'down' | 'move' | 'up', x: number, y: number) => void
  onDraftPick?: (pick: number) => void
  /** Generated layers (full-frame transparent images), drawn over the photo in pin order. */
  genUrls: string[]
  /** Crop outline (four corners in 0-1 photo coordinates); outside it is dimmed. */
  crop?: Array<[number, number]> | null
  onClickImage: (x: number, y: number) => void
  onSelectPin: (id: string) => void
  onSubmitDraft: (text: string) => void
  onCancelDraft: () => void
  /** Pinch (or Ctrl+wheel) to zoom in at a spot, given as a fraction (0-1) of the viewer's size. */
  onZoomGesture?: (fx: number, fy: number, deltaY: number) => void
}

export function Viewer(props: Props) {
  const { width, height, rendered, original, showOriginal, pins, selectedId, draft, overlayMask } = props
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [text, setText] = useState('')

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const pad = 32
      const cw = el.clientWidth - pad
      const ch = el.clientHeight - pad
      const s = Math.min(cw / width, ch / height)
      setBox({ w: Math.max(1, Math.floor(width * s)), h: Math.max(1, Math.floor(height * s)) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [width, height])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    if (showOriginal && original) ctx.drawImage(original, 0, 0)
    else if (rendered && rendered.width === width && rendered.height === height) ctx.putImageData(rendered, 0, 0)
    else if (rendered) {
      // Low-res drag proxy: stretch it over the full-size canvas.
      const tmp = document.createElement('canvas')
      tmp.width = rendered.width
      tmp.height = rendered.height
      tmp.getContext('2d')!.putImageData(rendered, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(tmp, 0, 0, width, height)
    }
    else if (original) ctx.drawImage(original, 0, 0)
  }, [rendered, original, showOriginal, width, height])

  const outlineMask = props.outlineMask ?? null
  useEffect(() => {
    const c = overlayRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    const fill = overlayMask && overlayMask.length === width * height ? overlayMask : null
    const line = outlineMask && outlineMask.length === width * height ? maskOutline(outlineMask, width, height) : null
    if (!fill && !line) return
    const id = ctx.createImageData(width, height)
    // Lightroom-style red tint where the edit applies (stronger where it applies more), and a
    // bright outline on the selection's edge so it can be judged against the photo.
    // Outline thickness scales with the canvas so it stays visible when the photo is shown small.
    const thick = Math.max(1, Math.round(Math.max(width, height) / 900))
    for (let i = 0; i < width * height; i++) {
      const a = fill ? fill[i] : 0
      id.data[i * 4] = 255
      id.data[i * 4 + 1] = 40
      id.data[i * 4 + 2] = 70
      id.data[i * 4 + 3] = Math.round(a * 125)
    }
    if (line) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          if (!line[y * width + x]) continue
          for (let dy = 0; dy < thick; dy++)
            for (let dx = 0; dx < thick; dx++) {
              const xx = Math.min(width - 1, x + dx)
              const yy = Math.min(height - 1, y + dy)
              const o = (yy * width + xx) * 4
              // Alternate white / dark so the edge shows on light and dark photos alike.
              const dark = ((x + y) >> 3) & 1
              id.data[o] = dark ? 20 : 255
              id.data[o + 1] = dark ? 20 : 255
              id.data[o + 2] = dark ? 20 : 255
              id.data[o + 3] = 230
            }
        }
    }
    ctx.putImageData(id, 0, 0)
  }, [overlayMask, outlineMask, width, height])

  const painting = !!props.paintSelect || props.maskTool === 'brush' || props.maskTool === 'erase'
  const strokeFn = props.paintSelect ? props.onPaintSelect : props.onBrush
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const down = useRef(false)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  // Extending a painted selection moves focus to the photo: give it back to the prompt.
  useEffect(() => {
    if (draft?.painted) promptRef.current?.focus()
  }, [draft?.masks])
  const toPhoto = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, rw: r.width, rh: r.height }
  }

  // A native listener, so a laptop touchpad pinch zooms the photo instead of the window.
  const zoomGesture = useRef(props.onZoomGesture)
  zoomGesture.current = props.onZoomGesture
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !zoomGesture.current) return
      e.preventDefault()
      if (e.deltaY >= 0) return
      const r = el.getBoundingClientRect()
      zoomGesture.current((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // A new draft starts with an empty box; extending a painted selection keeps what was typed.
  const draftKey = draft ? (draft.painted ? 'painted' : `${draft.x},${draft.y}`) : ''
  useEffect(() => {
    setText('')
  }, [draftKey])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (painting) return
    const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    if (x < 0 || y < 0 || x > 1 || y > 1) return
    props.onClickImage(x, y)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (text.trim()) props.onSubmitDraft(text.trim())
    } else if (e.key === 'Escape') props.onCancelDraft()
  }

  return (
    <div className="viewer" ref={wrapRef}>
      <div
        className={['stage', props.paintSelect ? 'mask-brush paint-select' : props.maskTool ? `mask-${props.maskTool}` : ''].join(' ')}
        style={{ width: box.w, height: box.h }}
        onClick={handleClick}
        onPointerDown={(e) => {
          if (!painting || e.button !== 0) return
          // Pins and the prompt box are clicked, not painted over.
          if ((e.target as HTMLElement).closest('.pin, .draft-box')) return
          const p = toPhoto(e)
          down.current = true
          ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
          strokeFn?.('down', p.x, p.y)
        }}
        onPointerMove={(e) => {
          if (!painting) return
          const p = toPhoto(e)
          setCursor({ x: p.x, y: p.y })
          if (down.current) strokeFn?.('move', p.x, p.y)
        }}
        onPointerUp={(e) => {
          if (!painting || !down.current) return
          down.current = false
          const p = toPhoto(e)
          strokeFn?.('up', p.x, p.y)
        }}
        onPointerLeave={() => setCursor(null)}
      >
        <canvas ref={canvasRef} width={width} height={height} className="photo-canvas" />
        {!showOriginal && props.genUrls.map((u) => <img key={u} src={u} className="gen-layer" alt="" draggable={false} />)}
        <canvas ref={overlayRef} width={width} height={height} className="overlay-canvas" />
        {painting && cursor && (
          <div
            className={`brush-cursor ${props.paintSelect ? 'brush' : props.maskTool}`}
            style={{
              left: `${cursor.x * 100}%`,
              top: `${cursor.y * 100}%`,
              width: `${((props.brushSize ?? 0.03) * 2 * Math.max(width, height) * box.w) / width}px`,
              height: `${((props.brushSize ?? 0.03) * 2 * Math.max(width, height) * box.w) / width}px`
            }}
          />
        )}
        {props.crop && !showOriginal && (
          <svg className="crop-shade" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
            <path
              fillRule="evenodd"
              d={`M0 0H1V1H0Z M${props.crop.map(([x, y]) => `${x} ${y}`).join(' L')} Z`}
              fill="rgba(0,0,0,0.62)"
            />
            <polygon points={props.crop.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {pins.map((p, i) => (
          <button
            key={p.id}
            className={[
              'pin',
              p.id === selectedId ? 'selected' : '',
              p.status === 'thinking' ? 'thinking' : '',
              p.status === 'error' ? 'error' : '',
              p.enabled ? '' : 'disabled'
            ].join(' ')}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
            onClick={(e) => {
              e.stopPropagation()
              props.onSelectPin(p.id)
            }}
            title={p.thread[0]?.text}
          >
            {i + 1}
          </button>
        ))}
        {draft && (
          <>
            <div className="pin draft" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
              +
            </div>
            <div
              className={`draft-box ${(draft.ax ?? draft.x) > 0.6 ? 'left' : ''} ${(draft.ay ?? draft.y) > 0.7 ? 'up' : ''}`}
              style={{ left: `${(draft.ax ?? draft.x) * 100}%`, top: `${(draft.ay ?? draft.y) * 100}%` }}
              onClick={(e) => e.stopPropagation()}
            >
              <textarea
                ref={promptRef}
                autoFocus
                placeholder={draft.painted ? 'What should change in the painted area? e.g. “warmer and brighter” or “make the dress red”' : 'What should change here? e.g. “sky is too bright, bring back the clouds”'}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKey}
                rows={3}
              />
              {!draft.masking && draft.masks && draft.masks.length > 1 && (
                <div className="draft-select" title="The red area is what this edit will change. Step through the model's other guesses.">
                  <span>Selection</span>
                  <button className="ghost small" disabled={(draft.pick ?? 0) <= 0} onClick={() => props.onDraftPick?.((draft.pick ?? 0) - 1)}>
                    Smaller
                  </button>
                  <button
                    className="ghost small"
                    disabled={(draft.pick ?? 0) >= draft.masks.length - 1}
                    onClick={() => props.onDraftPick?.((draft.pick ?? 0) + 1)}
                  >
                    Bigger
                  </button>
                </div>
              )}
              <div className="draft-actions">
                <span className="hint">{draft.masking ? 'Selecting…' : draft.fallback ? 'No object found: soft circle' : draft.painted ? 'Keep painting to add more · Enter to apply' : 'Enter to apply'}</span>
                <button className="ghost" onClick={props.onCancelDraft}>
                  Cancel
                </button>
                <button className="primary" disabled={!text.trim()} onClick={() => props.onSubmitDraft(text.trim())}>
                  Apply
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
