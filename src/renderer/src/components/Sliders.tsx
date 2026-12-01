import { ToneCurve } from './ToneCurve'
import { ADJUSTMENT_KEYS, ADJUSTMENT_RANGES, type AdjustmentKey, type Adjustments } from '@shared/types'

interface Props {
  values: Partial<Adjustments>
  onChange: (key: AdjustmentKey, value: number) => void
  /** Only show these keys (plus any non-zero ones). */
  keys?: AdjustmentKey[]
  compact?: boolean
  /** Reset several sliders at once (one undo step). Falls back to onChange per slider. */
  onReset?: (keys: AdjustmentKey[]) => void
}

const GROUPS: Array<{ title: string; keys: AdjustmentKey[] }> = [
  { title: 'Light', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] },
  { title: 'Color', keys: ['temperature', 'tint', 'vibrance', 'saturation'] },
  { title: 'Tone curve', keys: ['curveHighlights', 'curveLights', 'curveDarks', 'curveShadows'] },
  { title: 'Presence', keys: ['texture', 'clarity', 'dehaze'] },
  { title: 'Detail', keys: ['sharpening', 'noiseReduction', 'colorNoise'] }
]

function format(key: AdjustmentKey, v: number): string {
  if (key === 'exposure') return (v > 0 ? '+' : '') + v.toFixed(2)
  return (v > 0 ? '+' : '') + Math.round(v)
}

export function Sliders({ values, onChange, keys, compact, onReset }: Props) {
  const reset = (ks: AdjustmentKey[]) => (onReset ? onReset(ks) : ks.forEach((k) => onChange(k, 0)))
  const visible = keys ? ADJUSTMENT_KEYS.filter((k) => keys.includes(k) || values[k]) : ADJUSTMENT_KEYS
  return (
    <div className={compact ? 'sliders compact' : 'sliders'}>
      {GROUPS.map((g) => {
        const ks = g.keys.filter((k) => visible.includes(k))
        if (!ks.length) return null
        return (
          <div className="slider-group" key={g.title}>
            {!compact && (
              <div className="slider-group-title">
                <span>{g.title}</span>
                {ks.some((k) => values[k]) && (
                  <button className="link-button" onClick={() => reset(ks)} title={`Set every ${g.title.toLowerCase()} slider back to zero`}>
                    Reset
                  </button>
                )}
              </div>
            )}
            {!compact && g.title === 'Tone curve' && <ToneCurve values={values} />}
            {!compact && g.title === 'Detail' && <div className="muted small-note detail-note">Zoom to 100% (Z) to see sharpening and noise reduction.</div>}
            {ks.map((k) => {
              const r = ADJUSTMENT_RANGES[k]
              const v = values[k] ?? 0
              return (
                <label className={`slider-row slider-${k}`} key={k} onDoubleClick={() => onChange(k, 0)} title="Double-click to reset">
                  <span className="slider-label">{r.label}</span>
                  <input
                    type="range"
                    min={r.min}
                    max={r.max}
                    step={r.step}
                    value={v}
                    onChange={(e) => onChange(k, Number(e.target.value))}
                  />
                  <span className={v ? 'slider-value changed' : 'slider-value'}>{format(k, v)}</span>
                </label>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
