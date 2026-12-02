import { useState, type CSSProperties } from 'react'
import { ToneCurve } from './ToneCurve'
import { ADJUSTMENT_KEYS, ADJUSTMENT_RANGES, COLOR_BANDS, type AdjustmentKey, type Adjustments } from '@shared/types'

interface Props {
  values: Partial<Adjustments>
  onChange: (key: AdjustmentKey, value: number) => void
  /** Only show these keys (plus any non-zero ones). */
  keys?: AdjustmentKey[]
  compact?: boolean
  /** Reset several sliders at once (one undo step). Falls back to onChange per slider. */
  onReset?: (keys: AdjustmentKey[]) => void
}

const MIXER_KEYS = (['hue', 'sat', 'lum'] as const).flatMap((m) => COLOR_BANDS.map((b) => `${m}${b}` as AdjustmentKey))
const ZONES = [
  { id: 'Shadow', label: 'Shadows' },
  { id: 'Mid', label: 'Midtones' },
  { id: 'High', label: 'Highlights' },
  { id: 'Global', label: 'Global' }
] as const
const GRADE_KEYS = [...ZONES.flatMap((z) => ['Hue', 'Sat', 'Lum'].map((p) => `grade${z.id}${p}` as AdjustmentKey)), 'gradeBlending', 'gradeBalance'] as AdjustmentKey[]

const GROUPS: Array<{ title: string; keys: AdjustmentKey[] }> = [
  { title: 'Light', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] },
  { title: 'Color', keys: ['temperature', 'tint', 'vibrance', 'saturation'] },
  { title: 'Color mixer', keys: MIXER_KEYS },
  { title: 'Color grading', keys: GRADE_KEYS },
  { title: 'Tone curve', keys: ['curveHighlights', 'curveLights', 'curveDarks', 'curveShadows'] },
  { title: 'Presence', keys: ['texture', 'clarity', 'dehaze'] },
  { title: 'Detail', keys: ['sharpening', 'noiseReduction', 'colorNoise'] }
]

const BAND_COLOR: Record<string, string> = {
  Red: '#e04545',
  Orange: '#e8923a',
  Yellow: '#e6d03a',
  Green: '#4caf50',
  Aqua: '#3ac4c8',
  Blue: '#3a6fe0',
  Purple: '#8a52d8',
  Magenta: '#d042b0'
}
const RAINBOW = 'linear-gradient(90deg, #f00, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00)'
const hsl = (deg: number, s = 80, l = 55) => `hsl(${deg}, ${s}%, ${l}%)`

/** Colour hint on a slider's track, so each one shows what it does. */
function track(key: AdjustmentKey, values: Partial<Adjustments>): string | undefined {
  const m = /^(hue|sat|lum)(\w+)$/.exec(key)
  if (m && BAND_COLOR[m[2]]) {
    const i = COLOR_BANDS.indexOf(m[2] as (typeof COLOR_BANDS)[number])
    const c = BAND_COLOR[m[2]]
    if (m[1] === 'hue') return `linear-gradient(90deg, ${BAND_COLOR[COLOR_BANDS[(i + 7) % 8]]}, ${c}, ${BAND_COLOR[COLOR_BANDS[(i + 1) % 8]]})`
    if (m[1] === 'sat') return `linear-gradient(90deg, #888, ${c})`
    return `linear-gradient(90deg, #222, ${c}, #fff)`
  }
  const g = /^grade(\w+?)(Hue|Sat)$/.exec(key)
  if (g) return g[2] === 'Hue' ? RAINBOW : `linear-gradient(90deg, #888, ${hsl(values[`grade${g[1]}Hue` as AdjustmentKey] ?? 0)})`
  return undefined
}

function format(key: AdjustmentKey, v: number): string {
  if (key === 'exposure') return (v > 0 ? '+' : '') + v.toFixed(2)
  if (ADJUSTMENT_RANGES[key].min >= 0) return String(Math.round(v))
  return (v > 0 ? '+' : '') + Math.round(v)
}

function Row({ k, values, onChange, label }: { k: AdjustmentKey; values: Partial<Adjustments>; onChange: Props['onChange']; label?: string }) {
  const r = ADJUSTMENT_RANGES[k]
  const v = values[k] ?? 0
  const t = track(k, values)
  return (
    <label
      className={`slider-row slider-${k}${t ? ' tracked' : ''}`}
      style={t ? ({ '--track': t } as CSSProperties) : undefined}
      onDoubleClick={() => onChange(k, 0)}
      title="Double-click to reset"
    >
      <span className="slider-label">{label ?? r.label}</span>
      <input type="range" min={r.min} max={r.max} step={r.step} value={v} onChange={(e) => onChange(k, Number(e.target.value))} />
      <span className={v ? 'slider-value changed' : 'slider-value'}>{format(k, v)}</span>
    </label>
  )
}

/** Lightroom's colour mixer: hue, saturation or luminance of each of the eight colours. */
function ColorMixer({ values, onChange }: { values: Partial<Adjustments>; onChange: Props['onChange'] }) {
  const [mode, setMode] = useState<'hue' | 'sat' | 'lum'>('sat')
  return (
    <>
      <div className="seg">
        {(['hue', 'sat', 'lum'] as const).map((m) => (
          <button key={m} className={m === mode ? 'seg-on' : ''} onClick={() => setMode(m)}>
            {m === 'hue' ? 'Hue' : m === 'sat' ? 'Saturation' : 'Luminance'}
            {COLOR_BANDS.some((b) => values[`${m}${b}` as AdjustmentKey]) ? ' •' : ''}
          </button>
        ))}
      </div>
      {COLOR_BANDS.map((b) => (
        <Row key={b} k={`${mode}${b}` as AdjustmentKey} values={values} onChange={onChange} />
      ))}
    </>
  )
}

/** Colour grading: a hue and strength for shadows, midtones, highlights and the whole photo. */
function ColorGrading({ values, onChange }: { values: Partial<Adjustments>; onChange: Props['onChange'] }) {
  const [zone, setZone] = useState<(typeof ZONES)[number]['id']>('Shadow')
  const z = ZONES.find((x) => x.id === zone)!
  return (
    <>
      <div className="seg">
        {ZONES.map((x) => (
          <button key={x.id} className={x.id === zone ? 'seg-on' : ''} onClick={() => setZone(x.id)}>
            <span className="grade-dot" style={{ background: values[`grade${x.id}Sat` as AdjustmentKey] ? hsl(values[`grade${x.id}Hue` as AdjustmentKey] ?? 0) : 'transparent' }} />
            {x.label}
          </button>
        ))}
      </div>
      <Row k={`grade${z.id}Hue` as AdjustmentKey} values={values} onChange={onChange} label="Hue" />
      <Row k={`grade${z.id}Sat` as AdjustmentKey} values={values} onChange={onChange} label="Saturation" />
      <Row k={`grade${z.id}Lum` as AdjustmentKey} values={values} onChange={onChange} label="Luminance" />
      <Row k="gradeBlending" values={values} onChange={onChange} />
      <Row k="gradeBalance" values={values} onChange={onChange} />
    </>
  )
}

export function Sliders({ values, onChange, keys, compact, onReset }: Props) {
  const reset = (ks: AdjustmentKey[]) => (onReset ? onReset(ks) : ks.forEach((k) => onChange(k, 0)))
  const visible = keys ? ADJUSTMENT_KEYS.filter((k) => keys.includes(k) || values[k]) : ADJUSTMENT_KEYS
  // Mixer and grading panels are opened on demand to keep the panel short.
  const [open, setOpen] = useState<Record<string, boolean>>({})
  return (
    <div className={compact ? 'sliders compact' : 'sliders'}>
      {GROUPS.map((g) => {
        const ks = g.keys.filter((k) => visible.includes(k))
        if (!ks.length) return null
        const panel = !compact && (g.title === 'Color mixer' || g.title === 'Color grading')
        const used = ks.some((k) => values[k])
        const isOpen = !panel || open[g.title] || false
        return (
          <div className="slider-group" key={g.title}>
            {!compact && (
              <div className="slider-group-title">
                {panel ? (
                  <button className="link-button group-toggle" onClick={() => setOpen((o) => ({ ...o, [g.title]: !isOpen }))}>
                    {isOpen ? '▾' : '▸'} {g.title}
                    {used && !isOpen ? ' •' : ''}
                  </button>
                ) : (
                  <span>{g.title}</span>
                )}
                {used && (
                  <button className="link-button" onClick={() => reset(ks)} title={`Set every ${g.title.toLowerCase()} slider back to zero`}>
                    Reset
                  </button>
                )}
              </div>
            )}
            {!compact && g.title === 'Tone curve' && <ToneCurve values={values} />}
            {!compact && g.title === 'Detail' && <div className="muted small-note detail-note">Zoom to 100% (Z) to see sharpening and noise reduction.</div>}
            {panel && isOpen && g.title === 'Color mixer' && <ColorMixer values={values} onChange={onChange} />}
            {panel && isOpen && g.title === 'Color grading' && <ColorGrading values={values} onChange={onChange} />}
            {!panel &&
              ks.map((k) => (
                <Row
                  key={k}
                  k={k}
                  values={values}
                  onChange={onChange}
                  label={compact && (MIXER_KEYS.includes(k) || GRADE_KEYS.includes(k)) ? compactLabel(k) : undefined}
                />
              ))}
          </div>
        )
      })}
    </div>
  )
}

/** In a pin's short list, mixer and grading sliders need their group in the name. */
function compactLabel(k: AdjustmentKey): string {
  const m = /^(hue|sat|lum)(\w+)$/.exec(k)
  if (m) return `${m[2]} ${m[1] === 'hue' ? 'hue' : m[1] === 'sat' ? 'sat.' : 'lum.'}`
  return ADJUSTMENT_RANGES[k].label.replace('saturation', 'sat.').replace('luminance', 'lum.')
}
