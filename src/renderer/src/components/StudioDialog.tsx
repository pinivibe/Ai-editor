import { useEffect, useState } from 'react'
import type { Project } from '@shared/projects'
import type { ProofChoice, StudioClient, StudioGallery, StudioLink, StudioStatus, SyncProgress, SyncResult } from '@shared/studio'
import { api } from '../api'

interface Props {
  project: Project
  onClose: () => void
}

const when = (iso?: string): string => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never')

/** Connects the open project to a client gallery on the studio site, and keeps the two in step. */
export function StudioDialog({ project, onClose }: Props) {
  const [status, setStatus] = useState<StudioStatus | null>(null)
  const [link, setLink] = useState<StudioLink | null>(null)
  const [galleries, setGalleries] = useState<StudioGallery[]>([])
  const [clients, setClients] = useState<StudioClient[]>([])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState(project.name)
  const [clientId, setClientId] = useState('')
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [proofs, setProofs] = useState<ProofChoice>('all')
  const [progress, setProgress] = useState<SyncProgress | null>(null)
  const [result, setResult] = useState<SyncResult | null>(null)

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  const loadGalleries = (): Promise<void> =>
    run(async () => {
      const r = await api.studioGalleries()
      setGalleries(r.galleries)
      setClients(r.clients)
    })

  useEffect(() => {
    void (async () => {
      const [s, l] = await Promise.all([api.studioStatus(), api.studioGetLink(project.id)])
      setStatus(s)
      setLink(l)
      if (s.signedIn) await loadGalleries()
    })()
    return api.onStudioProgress(setProgress)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  const signIn = () =>
    run(async () => {
      setStatus(await api.studioSignIn(email, password))
      setPassword('')
      const r = await api.studioGalleries()
      setGalleries(r.galleries)
      setClients(r.clients)
    })

  const choose = (g: StudioGallery) =>
    run(async () => {
      setLink(await api.studioSetLink(project.id, g))
      setResult(null)
    })

  const create = () =>
    run(async () => {
      const g = await api.studioCreateGallery({
        title,
        clientId: clientId || undefined,
        newClient: !clientId && newName.trim() ? { name: newName, email: newEmail } : undefined
      })
      setLink(await api.studioSetLink(project.id, g))
      setCreating(false)
      await loadGalleries()
    })

  const sync = () =>
    run(async () => {
      setResult(null)
      setProgress(null)
      const r = await api.studioSync(project.id, project.folder, { proofs })
      setLink(await api.studioGetLink(project.id))
      setResult(r.result)
      setProgress(null)
    })

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal studio" onClick={(e) => e.stopPropagation()}>
        <h2>Client gallery</h2>
        <p className="muted">
          Link “{project.name}” to a gallery on your studio site. Previews and finished photos go up; what the client picks and writes comes back
          here. Nothing is emailed to the client from this window; use “Send to client” on the site.
        </p>
        {error && <p className="error">{error}</p>}

        {!status ? (
          <p className="muted">Loading…</p>
        ) : !status.signedIn ? (
          <div className="field">
            <label>Studio account</label>
            <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && email && password && signIn()} />
            <button className="primary" disabled={busy || !email || !password} onClick={signIn}>
              Sign in
            </button>
          </div>
        ) : (
          <>
            <p className="muted">
              Signed in as {status.email}.{' '}
              <button className="linklike" onClick={() => run(async () => { setStatus(await api.studioSignOut()); setGalleries([]) })}>
                Sign out
              </button>
            </p>

            {link && (
              <div className="studio-link">
                <h3>{link.galleryTitle}</h3>
                <p className="muted">
                  {link.clientName ? `For ${link.clientName}. ` : 'No customer yet. '}Last synced {when(link.lastSyncAt)}.
                </p>
                <div className="field">
                  <label>Send previews of</label>
                  <select value={proofs} onChange={(e) => setProofs(e.target.value as ProofChoice)}>
                    <option value="all">All photos (not rejected)</option>
                    <option value="picks">Only photos I flagged as picks</option>
                    <option value="none">Nothing new, just finished edits</option>
                  </select>
                  <button className="primary" disabled={busy} onClick={sync}>
                    {busy ? 'Syncing…' : 'Sync now'}
                  </button>
                </div>
                {progress && progress.total > 0 && (
                  <p className="muted">
                    Sending {progress.done} of {progress.total}: {progress.label}
                  </p>
                )}
                {result && (
                  <div className="studio-result">
                    <p>
                      Sent {result.proofsAdded} preview{result.proofsAdded === 1 ? '' : 's'} and {result.editsSent} finished edit{result.editsSent === 1 ? '' : 's'}. The client
                      has picked {result.picks} photo{result.picks === 1 ? '' : 's'} (flagged as picks here).
                    </p>
                    {result.failed.length > 0 && (
                      <p className="error">
                        {result.failed.length} could not be sent, run Sync again to retry: {result.failed.slice(0, 3).map((f) => `${f.name} (${f.reason})`).join('; ')}
                      </p>
                    )}
                  </div>
                )}
                {link.notes.length > 0 && (
                  <>
                    <h3>Client notes ({link.notes.length})</h3>
                    <ul className="studio-notes">
                      {link.notes.map((n, i) => (
                        <li key={i}>
                          <strong>{n.photoName.replace(/\.[^.]+$/, '')}</strong> {n.comment} <span className="muted">{when(n.at)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p>
                  <button className="linklike" disabled={busy} onClick={() => run(async () => { setLink(await api.studioSetLink(project.id, null)); setResult(null) })}>
                    Unlink this gallery
                  </button>
                </p>
              </div>
            )}

            {!link && !creating && (
              <>
                <div className="projects-head">
                  <h3>Choose a gallery</h3>
                  <button onClick={() => setCreating(true)}>New gallery…</button>
                </div>
                {galleries.length === 0 ? (
                  <p className="muted">{busy ? 'Loading…' : 'No galleries yet. Create one.'}</p>
                ) : (
                  <ul className="project-list">
                    {galleries.map((g) => (
                      <li key={g.id} className="project-row">
                        <button className="project-main" disabled={busy} onClick={() => choose(g)}>
                          <span className="project-name">{g.title}</span>
                          <span className="muted">
                            {g.clientName ?? 'No customer'} · {g.isDelivered ? 'Sent to client' : 'Not sent yet'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {!link && creating && (
              <div className="studio-new">
                <h3>New gallery</h3>
                <div className="field">
                  <label>Name</label>
                  <input value={title} onChange={(e) => setTitle(e.target.value)} />
                </div>
                <div className="field">
                  <label>Customer</label>
                  <select value={clientId} onChange={(e) => setClientId(e.target.value)}>
                    <option value="">New customer…</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.email ? ` (${c.email})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                {!clientId && (
                  <div className="field">
                    <input placeholder="Customer name (leave empty for a draft)" value={newName} onChange={(e) => setNewName(e.target.value)} />
                    <input type="email" placeholder="Email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
                  </div>
                )}
                <div className="field">
                  <button className="primary" disabled={busy || !title.trim()} onClick={create}>
                    Create and link
                  </button>
                  <button onClick={() => setCreating(false)}>Back</button>
                </div>
              </div>
            )}
          </>
        )}
        <div className="field">
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
