import { useEffect, useState } from 'react'
import type { UsageSummary } from '@shared/usage'
import { api, type AppSettings } from '../api'

interface Props {
  settings: AppSettings
  onChange: (s: AppSettings) => void
  onClose: () => void
}

const FORMATS: Array<{ id: 'psd' | 'tiff' | 'jpeg'; label: string }> = [
  { id: 'tiff', label: 'TIFF (16-bit, flattened)' },
  { id: 'jpeg', label: 'JPEG (max quality)' }
]

const KIND_LABEL: Record<string, string> = {
  comment: 'Pin comments (Claude)',
  'auto-colour': 'Auto colour',
  image: 'Image AI edits',
  preset: 'Suggested looks',
  culling: 'AI culling',
  fixes: 'Suggested fixes'
}
const money = (n: number) => (n < 0.01 && n > 0 ? '<$0.01' : '$' + n.toFixed(2))
const monthName = (ym: string) => new Date(ym + '-15').toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

export function SettingsDialog({ settings, onChange, onClose }: Props) {
  const [key, setKey] = useState('')
  const [oaKey, setOaKey] = useState('')
  const [ps, setPs] = useState<string | null>(null)
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [costTab, setCostTab] = useState<'month' | 'project' | 'kind'>('month')
  useEffect(() => {
    api.usageSummary().then(setUsage).catch(() => setUsage(null))
  }, [])

  const patch = async (p: Partial<AppSettings>) => onChange(await api.updateSettings(p))

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Settings</h2>

        <section>
          <h3>Claude</h3>
          <p className="muted">
            {settings.hasApiKey ? 'An API key is saved (encrypted with your Windows account).' : 'Paste your Anthropic API key to enable AI edits.'}
          </p>
          <div className="row">
            <input
              type="password"
              placeholder={settings.hasApiKey ? '••••••••  (enter a new key to replace)' : 'sk-ant-...'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              className="primary"
              disabled={!key.trim()}
              onClick={async () => {
                onChange(await api.setApiKey(key.trim()))
                setKey('')
              }}
            >
              Save key
            </button>
            {settings.hasApiKey && (
              <button className="ghost" onClick={async () => onChange(await api.setApiKey(null))}>
                Remove
              </button>
            )}
          </div>
          <label className="field">
            Model
            <input value={settings.model} onChange={(e) => patch({ model: e.target.value })} />
          </label>
        </section>

        <section>
          <h3>Image AI (add, remove, replace)</h3>
          <p className="muted">
            Used when you ask to add, remove or replace something. Claude plans the change and the image AI paints just the area
            around your pin; the rest of the photo is untouched. Each of these edits costs a few cents on your OpenAI account.
          </p>
          <p className="muted">{settings.hasOpenAiKey ? 'An OpenAI key is saved (encrypted with your Windows account).' : 'Paste an OpenAI API key (platform.openai.com).'}</p>
          <div className="row">
            <input
              type="password"
              placeholder={settings.hasOpenAiKey ? '••••••••  (enter a new key to replace)' : 'sk-...'}
              value={oaKey}
              onChange={(e) => setOaKey(e.target.value)}
            />
            <button
              className="primary"
              disabled={!oaKey.trim()}
              onClick={async () => {
                onChange(await api.setOpenAiKey(oaKey.trim()))
                setOaKey('')
              }}
            >
              Save key
            </button>
            {settings.hasOpenAiKey && (
              <button className="ghost" onClick={async () => onChange(await api.setOpenAiKey(null))}>
                Remove
              </button>
            )}
          </div>
          <label className="field">
            Image model
            <input value={settings.imageModel} onChange={(e) => patch({ imageModel: e.target.value })} />
          </label>
        </section>

        <section>
          <h3>Saving and export</h3>
          <p className="muted">
            Every change is saved automatically. Finished files go to an <b>edited</b> folder next to your originals, which are never
            modified.
          </p>
          <label className="check">
            <input type="checkbox" checked={settings.autoExport} onChange={(e) => patch({ autoExport: e.target.checked })} />
            Export the JPEG to the edited folder automatically a few seconds after I stop editing
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.syncLightroom} onChange={(e) => patch({ syncLightroom: e.target.checked })} />
            Sync whole-photo edits to Lightroom (.xmp sidecar next to raw files; your existing Lightroom settings are kept and backed up)
          </label>
          <div className="formats">
            {FORMATS.map((f) => (
              <label className="check" key={f.id}>
                <input
                  type="checkbox"
                  checked={settings.formats.includes(f.id)}
                  onChange={(e) => {
                    const next = (e.target.checked ? [...settings.formats, f.id] : settings.formats.filter((x) => x !== f.id)).filter((x) => x !== 'psd')
                    if (next.length) patch({ formats: next })
                  }}
                />
                {f.label}
              </label>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.askPsd} onChange={(e) => patch({ askPsd: e.target.checked })} />
            Ask me when I click Export if I also want a layered PSD (16-bit, masks editable). Automatic exports stay JPEG only.
          </label>
        </section>

        <section>
          <h3>Costs</h3>
          <p className="muted">
            What the AI has cost so far, worked out from each call's token count and the published prices. Image AI edits use the estimate
            below because OpenAI bills them per image. Your Anthropic and OpenAI bills are the final word.
          </p>
          {usage && usage.calls > 0 ? (
            <>
              <div className="cost-total">
                <span className="cost-big">{money(usage.total)}</span>
                <span className="muted">
                  {usage.calls} AI {usage.calls === 1 ? 'call' : 'calls'} in total
                </span>
              </div>
              <div className="side-tabs">
                {(
                  [
                    ['month', 'By month'],
                    ['project', 'By project'],
                    ['kind', 'By feature']
                  ] as const
                ).map(([id, label]) => (
                  <button key={id} className={costTab === id ? 'active' : ''} onClick={() => setCostTab(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <table className="cost-table">
                <tbody>
                  {(costTab === 'month'
                    ? usage.byMonth.map((m) => ({ k: m.month, label: monthName(m.month), cost: m.cost, calls: m.calls }))
                    : costTab === 'project'
                      ? usage.byProject.map((p) => ({ k: p.projectId ?? '-', label: p.name, cost: p.cost, calls: p.calls }))
                      : usage.byKind.map((x) => ({ k: x.kind, label: KIND_LABEL[x.kind] ?? x.kind, cost: x.cost, calls: x.calls }))
                  ).map((r) => (
                    <tr key={r.k}>
                      <td>{r.label}</td>
                      <td className="muted">{r.calls}</td>
                      <td className="num">{money(r.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="muted">Nothing spent yet. Costs appear here after your first AI edit.</p>
          )}
          <label className="field">
            Estimated cost per image AI edit (US$)
            <input
              type="number"
              min={0}
              step={0.01}
              value={settings.imageEditCost}
              onChange={(e) => patch({ imageEditCost: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
        </section>

        <section>
          <h3>Photoshop</h3>
          <p className="muted">Full-quality files are rendered by your installed Photoshop using Adobe Camera Raw.</p>
          <div className="row">
            <button
              className="ghost"
              onClick={async () => {
                setPs('Checking…')
                const r = await api.detectPhotoshop()
                setPs(r.ok ? `Connected to Photoshop ${r.version}` : `Not available: ${r.error}`)
              }}
            >
              Test connection
            </button>
            {ps && <span className="muted">{ps}</span>}
          </div>
        </section>

        <div className="modal-actions">
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
