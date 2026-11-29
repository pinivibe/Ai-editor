import { useState } from 'react'
import { api, type AppSettings } from '../api'

interface Props {
  settings: AppSettings
  onChange: (s: AppSettings) => void
  onClose: () => void
}

const FORMATS: Array<{ id: 'psd' | 'tiff' | 'jpeg'; label: string }> = [
  { id: 'psd', label: 'Layered PSD (16-bit, masks editable)' },
  { id: 'tiff', label: 'TIFF (16-bit, flattened)' },
  { id: 'jpeg', label: 'JPEG (max quality)' }
]

export function SettingsDialog({ settings, onChange, onClose }: Props) {
  const [key, setKey] = useState('')
  const [oaKey, setOaKey] = useState('')
  const [ps, setPs] = useState<string | null>(null)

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
            Render to the edited folder automatically when I move to another photo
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
                    const next = e.target.checked ? [...settings.formats, f.id] : settings.formats.filter((x) => x !== f.id)
                    if (next.length) patch({ formats: next })
                  }}
                />
                {f.label}
              </label>
            ))}
          </div>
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
