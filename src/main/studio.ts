// Studio galleries: lets the editor work with the client-gallery site (snap-folio-booster).
//   - sign in with the studio account, pick a gallery or create one (with a new customer)
//   - push: previews of the shoot and the finished JPEGs from `edited/` go into the gallery
//   - pull: what the client picked becomes a "pick" flag here, and their notes are listed
// Everything runs as the signed-in studio user, so the site's own access rules apply.
// Nothing is emailed or published to the client from here: "Send to client" stays on the site.

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { listFolder, setCulling, editedDirFor, writeAtomic, getPreview } from './library'
import { decryptSecret, encryptSecret } from './settings'
import {
  STUDIO_DEFAULT_KEY,
  STUDIO_DEFAULT_URL,
  fileUrlFor,
  photoKeyOf,
  storageName,
  type ClientNote,
  type StudioClient,
  type StudioGallery,
  type StudioLink,
  type StudioStatus,
  type SyncOptions,
  type SyncProgress,
  type SyncResult
} from '../shared/studio'
import type { CullMark, PhotoEntry } from '../shared/types'

interface Stored {
  url?: string
  key?: string
  email?: string
  refreshEnc?: string
  links: Record<string, StudioLink>
}

const file = () => path.join(app.getPath('userData'), 'studio.json')
let cache: Stored | null = null
let session: { access: string; expiresAt: number; userId: string } | null = null

async function load(): Promise<Stored> {
  if (cache) return cache
  try {
    cache = { links: {}, ...JSON.parse(await fs.readFile(file(), 'utf8')) }
  } catch {
    cache = { links: {} }
  }
  return cache!
}

async function save(patch: Partial<Stored>): Promise<Stored> {
  cache = { ...(await load()), ...patch }
  await writeAtomic(file(), JSON.stringify(cache, null, 2))
  return cache
}

const baseUrl = (s: Stored) => (s.url || STUDIO_DEFAULT_URL).replace(/\/+$/, '')
const anonKey = (s: Stored) => s.key || STUDIO_DEFAULT_KEY

export async function studioStatus(): Promise<StudioStatus> {
  const s = await load()
  return { signedIn: !!s.refreshEnc, email: s.email, url: baseUrl(s), custom: !!(s.url || s.key) }
}

async function tokenRequest(grant: 'password' | 'refresh_token', body: Record<string, string>) {
  const s = await load()
  const res = await fetch(`${baseUrl(s)}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: anonKey(s), 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    user?: { id: string }
    error_description?: string
    msg?: string
  }
  if (!res.ok || !json.access_token || !json.refresh_token) {
    throw new Error(json.error_description || json.msg || 'Could not sign in. Check the email and password.')
  }
  session = { access: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 - 60_000, userId: json.user?.id ?? '' }
  await save({ refreshEnc: encryptSecret(json.refresh_token) })
}

export async function studioSignIn(email: string, password: string): Promise<StudioStatus> {
  await tokenRequest('password', { email: email.trim(), password })
  await save({ email: email.trim() })
  return studioStatus()
}

export async function studioSignOut(): Promise<StudioStatus> {
  session = null
  await save({ refreshEnc: undefined, email: undefined })
  return studioStatus()
}

async function accessToken(): Promise<string> {
  if (session && session.expiresAt > Date.now()) return session.access
  const refresh = decryptSecret((await load()).refreshEnc)
  if (!refresh) throw new Error('Sign in to your studio account first.')
  try {
    await tokenRequest('refresh_token', { refresh_token: refresh })
  } catch {
    await save({ refreshEnc: undefined })
    throw new Error('Your studio sign-in expired. Please sign in again.')
  }
  return session!.access
}

async function headers(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const s = await load()
  return { apikey: anonKey(s), Authorization: `Bearer ${await accessToken()}`, ...extra }
}

async function rest<T>(pathAndQuery: string, init: { method?: string; body?: unknown; prefer?: string } = {}): Promise<T> {
  const s = await load()
  const res = await fetch(`${baseUrl(s)}/rest/v1/${pathAndQuery}`, {
    method: init.method ?? 'GET',
    headers: await headers({ 'Content-Type': 'application/json', ...(init.prefer ? { Prefer: init.prefer } : {}) }),
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  })
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { message?: string }
    throw new Error(j.message || `The studio site answered ${res.status}.`)
  }
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as T
}

/** Every row of a table query, past the site's 1000-row page limit. */
async function restAll<T>(query: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const page = await rest<T[]>(`${query}&limit=1000&offset=${from}`)
    out.push(...page)
    if (page.length < 1000) return out
  }
}

const inList = (ids: string[]) => `in.(${ids.join(',')})`
const chunks = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))

// ---------- galleries and customers ----------

export async function listStudioGalleries(): Promise<{ galleries: StudioGallery[]; clients: StudioClient[] }> {
  const [g, c] = await Promise.all([
    restAll<{ id: string; title: string; client_id: string | null; is_delivered: boolean; created_at: string }>(
      'galleries?select=id,title,client_id,is_delivered,created_at&order=created_at.desc'
    ),
    restAll<{ id: string; name: string; email: string | null }>('clients?select=id,name,email&order=name.asc')
  ])
  const names = new Map(c.map((x) => [x.id, x.name]))
  return {
    galleries: g.map((x) => ({
      id: x.id,
      title: x.title,
      clientId: x.client_id,
      clientName: x.client_id ? (names.get(x.client_id) ?? null) : null,
      isDelivered: x.is_delivered,
      createdAt: x.created_at
    })),
    clients: c
  }
}

export interface NewGallery {
  title: string
  /** An existing customer, or a new one to create. Neither: a draft with no customer yet. */
  clientId?: string
  newClient?: { name: string; email?: string; phone?: string }
}

export async function createStudioGallery(g: NewGallery): Promise<StudioGallery> {
  const title = g.title.trim().slice(0, 120)
  if (!title) throw new Error('Give the gallery a name.')
  let clientId = g.clientId ?? null
  let clientName: string | null = null
  if (!clientId && g.newClient?.name.trim()) {
    const email = g.newClient.email?.trim() || null
    if (email) {
      // The site keeps one customer per email; reuse them rather than failing on a repeat.
      const found = await rest<Array<{ id: string; name: string }>>(
        `clients?select=id,name&email=ilike.${encodeURIComponent(email.replace(/[*%]/g, ''))}&limit=1`
      )
      if (found[0]) {
        clientId = found[0].id
        clientName = found[0].name
      }
    }
    if (!clientId) {
      const made = await rest<Array<{ id: string; name: string }>>('clients?select=id,name', {
        method: 'POST',
        prefer: 'return=representation',
        body: { name: g.newClient.name.trim().slice(0, 120), email, phone: g.newClient.phone?.trim() || null }
      })
      clientId = made[0].id
      clientName = made[0].name
    }
  }
  const made = await rest<Array<{ id: string; created_at: string; is_delivered: boolean }>>('galleries?select=id,created_at,is_delivered', {
    method: 'POST',
    prefer: 'return=representation',
    // Same defaults the site uses for a new gallery. The client sees nothing until the studio
    // presses "Send to client" on the site.
    body: { title, client_id: clientId, enable_watermark: true, allow_downloads: false }
  })
  if (!clientName && clientId) {
    const c = await rest<Array<{ name: string }>>(`clients?select=name&id=eq.${clientId}`)
    clientName = c[0]?.name ?? null
  }
  return { id: made[0].id, title, clientId, clientName, isDelivered: made[0].is_delivered, createdAt: made[0].created_at }
}

// ---------- links ----------

export async function getLink(projectId: string): Promise<StudioLink | null> {
  return (await load()).links[projectId] ?? null
}

export async function setLink(projectId: string, g: StudioGallery | null): Promise<StudioLink | null> {
  const s = await load()
  const links = { ...s.links }
  if (!g) delete links[projectId]
  else {
    const old = links[projectId]
    // Re-linking the same gallery keeps what was already sent; a different one starts fresh.
    links[projectId] =
      old && old.galleryId === g.id
        ? { ...old, galleryTitle: g.title, clientName: g.clientName }
        : { projectId, galleryId: g.id, galleryTitle: g.title, clientName: g.clientName, linkedAt: new Date().toISOString(), sentEdits: {}, clientPicked: [], notes: [] }
  }
  await save({ links })
  return links[projectId] ?? null
}

// ---------- storage ----------

interface Ticket {
  upload_url: string
  authorization_token: string
  file_prefix: string
}

async function newTicket(galleryId: string): Promise<Ticket> {
  const s = await load()
  const res = await fetch(`${baseUrl(s)}/functions/v1/b2-upload`, {
    method: 'POST',
    headers: await headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ mode: 'ticket', gallery_id: galleryId })
  })
  const j = (await res.json().catch(() => ({}))) as Partial<Ticket> & { error?: string }
  if (!res.ok || !j.upload_url || !j.authorization_token || !j.file_prefix) {
    throw new Error(j.error || `Could not get an upload slot (${res.status}).`)
  }
  return j as Ticket
}

class Uploader {
  private ticket: Ticket | null = null
  constructor(private galleryId: string) {}

  /** Uploads one file and returns its link on the gallery site. Retries with a fresh slot. */
  async put(data: Buffer, name: string, mime: string): Promise<string> {
    const sha1 = crypto.createHash('sha1').update(data).digest('hex')
    let lastError = ''
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        this.ticket ??= await newTicket(this.galleryId)
        const storagePath = `${this.ticket.file_prefix}${Date.now()}_${crypto.randomUUID()}_${storageName(name)}`
        const res = await fetch(this.ticket.upload_url, {
          method: 'POST',
          headers: {
            Authorization: this.ticket.authorization_token,
            'X-Bz-File-Name': encodeURIComponent(storagePath),
            'X-Bz-Content-Sha1': sha1,
            'Content-Type': mime
          },
          body: new Uint8Array(data)
        })
        if (res.ok) return fileUrlFor(baseUrl(await load()), storagePath)
        lastError = `Storage answered ${res.status}`
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
      }
      // A spent or broken slot must not be reused.
      this.ticket = null
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
    }
    throw new Error(lastError || 'Upload failed')
  }
}

async function deleteStored(urls: Array<string | null | undefined>): Promise<void> {
  const list = [...new Set(urls.filter((u): u is string => !!u))]
  if (!list.length) return
  const s = await load()
  await fetch(`${baseUrl(s)}/functions/v1/b2-delete`, {
    method: 'POST',
    headers: await headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ urls: list })
  }).catch(() => undefined)
}

async function jpegVariants(source: string): Promise<{ proof: Buffer; thumb: Buffer; size: number }> {
  const { default: sharp } = await import('sharp')
  const base = () => sharp(source, { limitInputPixels: false }).rotate()
  const [proof, thumb] = await Promise.all([
    base().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer(),
    base().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer()
  ])
  return { proof, thumb, size: proof.length }
}

// ---------- sync ----------

interface Row {
  id: string
  original_filename: string | null
  sort_order: number
  file_url: string
  thumbnail_url?: string | null
  edited_file_url: string | null
  edited_thumbnail_url: string | null
}

const RENDERED = /\.jpe?g$/i

const activePushes = new Set<string>()

export async function syncProject(
  projectId: string,
  folder: string,
  opts: SyncOptions,
  progress: (p: SyncProgress) => void,
  onPicks: () => Promise<void>
): Promise<{ link: StudioLink; result: SyncResult }> {
  const link = await getLink(projectId)
  if (!link) throw new Error('Choose a gallery for this project first.')
  if (activePushes.has(link.galleryId)) throw new Error('This gallery is already being updated. Wait for that to finish.')
  activePushes.add(link.galleryId)
  try {
    return await runSync(link, projectId, folder, opts, progress, onPicks)
  } finally {
    activePushes.delete(link.galleryId)
  }
}

async function runSync(
  link: StudioLink,
  projectId: string,
  folder: string,
  opts: SyncOptions,
  progress: (p: SyncProgress) => void,
  onPicks: () => Promise<void>
): Promise<{ link: StudioLink; result: SyncResult }> {
  const result: SyncResult = { proofsAdded: 0, editsSent: 0, picks: 0, notes: 0, failed: [] }

  const entries = (await listFolder(folder)).filter((e) => !e.copy)
  const rows = await restAll<Row>(
    `gallery_photos?gallery_id=eq.${link.galleryId}&select=id,original_filename,sort_order,file_url,thumbnail_url,edited_file_url,edited_thumbnail_url&order=sort_order.asc`
  )
  const allRows: Row[] = [...rows]
  const rowByName = new Map<string, Row>()
  // Looser lookup by photo identity, for galleries made from converted previews ("IMG_1.jpg" for
  // IMG_1.CR3). Only where it is unambiguous: a virtual copy's row ("IMG_1_copy1.jpg") never counts,
  // and neither does a key shared by several rows.
  const keyCount = new Map<string, number>()
  const rowByKey = new Map<string, Row>()
  for (const r of rows) {
    if (!r.original_filename) continue
    rowByName.set(r.original_filename.toLowerCase(), r)
    if (/_copy\d+\.[a-z0-9]+$/i.test(r.original_filename)) continue
    const k = photoKeyOf(r.original_filename)
    keyCount.set(k, (keyCount.get(k) ?? 0) + 1)
    rowByKey.set(k, r)
  }
  for (const [k, n] of keyCount) if (n > 1) rowByKey.delete(k)
  // RAW+JPEG pairs share a stem; the exporter then names the finished files IMG_0001_CR3.jpg and
  // IMG_0001_JPG.jpg (see outputName), so they are told apart by extension, not by stem.
  const stemCount = new Map<string, number>()
  // Same test as the exporter's outputName(): literal, case-insensitive stems.
  const litStem = (e: PhotoEntry): string => e.name.replace(/\.[^.]+$/, '').toLowerCase()
  for (const e of entries) stemCount.set(litStem(e), (stemCount.get(litStem(e)) ?? 0) + 1)
  const clashes = (e: PhotoEntry): boolean => (stemCount.get(litStem(e)) ?? 0) > 1
  const exporterBase = (e: PhotoEntry): string => (clashes(e) ? `${e.name.replace(/\.[^.]+$/, '')}_${e.name.split('.').pop()}` : e.name.replace(/\.[^.]+$/, '')).toLowerCase()
  // A photo's row: its own name, else the finished-only row an earlier push made under the
  // exporter's name, else (not for a RAW+JPEG pair) the unambiguous photo-identity match.
  const rowFor = (e: PhotoEntry): Row | undefined =>
    rowByName.get(e.name.toLowerCase()) ?? rowByName.get(exporterBase(e) + '.jpg') ?? rowByName.get(exporterBase(e) + '.jpeg') ?? (clashes(e) ? undefined : rowByKey.get(photoKeyOf(e.name)))
  /** The photo a rendered file is the finished version of. Virtual copies stay separate photos. */
  const entryForRender = (fileName: string): PhotoEntry | undefined => {
    const base = fileName.replace(/\.[^.]+$/, '').toLowerCase()
    if (/_copy\d+$/.test(base)) return undefined
    return entries.find((e) => exporterBase(e) === base) ?? entries.find((e) => !clashes(e) && photoKeyOf(e.name) === photoKeyOf(fileName))
  }

  // Finished JPEGs the editor rendered into `edited/`. One per target: a photo, or (for a file
  // with no original here, e.g. a virtual copy) the file itself.
  const editedDir = editedDirFor(path.join(folder, 'x'))
  interface Rendered { file: string; sig: string; mtime: number; entry?: PhotoEntry }
  const rendered = new Map<string, Rendered>()
  try {
    for (const f of await fs.readdir(editedDir)) {
      if (!RENDERED.test(f)) continue
      const full = path.join(editedDir, f)
      const st = await fs.stat(full)
      const entry = entryForRender(f)
      const key = entry ? 'e:' + entry.path.toLowerCase() : 'f:' + f.toLowerCase()
      const prev = rendered.get(key)
      if (!prev || st.mtimeMs > prev.mtime) rendered.set(key, { file: full, sig: `${st.size}-${Math.round(st.mtimeMs)}`, mtime: st.mtimeMs, entry })
    }
  } catch {
    /* no edited folder yet */
  }

  // The row a rendered file belongs on: its photo's own row, else the finished-only row an earlier
  // push created under the rendered file's name.
  const rowOfRender = (r: Rendered): Row | undefined =>
    (r.entry ? rowFor(r.entry) : undefined) ?? rowByName.get(path.basename(r.file).toLowerCase())
  const wantProof = (e: PhotoEntry): boolean => {
    if (e.flag === 'reject') return false
    if (opts.proofs === 'all') return true
    if (opts.proofs === 'picks') return e.flag === 'pick'
    return false
  }
  const proofs = entries.filter((e) => !rowFor(e) && wantProof(e))
  const edits = [...rendered].filter(([key, r]) => {
    const row = rowOfRender(r)
    const sent = link.sentEdits[key]
    // Send what is new or changed, and anything whose finished version was taken off the site.
    return !row?.edited_file_url || sent !== r.sig
  })
  const total = proofs.length + edits.length
  let done = 0
  const tick = (label: string) => progress({ done: ++done, total, label })
  const up = new Uploader(link.galleryId)

  // 1. Previews of photos the gallery doesn't have yet.
  let order = rows.reduce((m, r) => Math.max(m, r.sort_order ?? 0), -1) + 1
  for (const e of proofs) {
    try {
      const pv = await getPreview(e.path)
      const v = await jpegVariants(pv.file)
      const [fileUrl, thumbUrl] = [await up.put(v.proof, e.name.replace(/\.[^.]+$/, '') + '.jpg', 'image/jpeg'), await up.put(v.thumb, 'thumb_' + e.name.replace(/\.[^.]+$/, '') + '.jpg', 'image/jpeg')]
      const made = await rest<Row[]>('gallery_photos?select=id,original_filename,sort_order,file_url,thumbnail_url,edited_file_url,edited_thumbnail_url', {
        method: 'POST',
        prefer: 'return=representation',
        body: { gallery_id: link.galleryId, file_url: fileUrl, thumbnail_url: thumbUrl, original_filename: e.name, file_size: v.size, sort_order: order++ }
      })
      rowByKey.set(photoKeyOf(e.name), made[0])
      rowByName.set(e.name.toLowerCase(), made[0])
      allRows.push(made[0])
      result.proofsAdded++
    } catch (err) {
      result.failed.push({ name: e.name, reason: err instanceof Error ? err.message : String(err) })
    }
    tick(e.name)
  }

  // 2. Finished edits go onto the photo's own row, so picks and notes stay with it.
  const sentEdits = { ...link.sentEdits }
  for (const [key, r] of edits) {
    const name = path.basename(r.file)
    try {
      const data = await fs.readFile(r.file)
      const { default: sharp } = await import('sharp')
      const thumb = await sharp(data, { limitInputPixels: false }).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer()
      const fileUrl = await up.put(data, name, 'image/jpeg')
      const thumbUrl = await up.put(thumb, 'thumb_' + name, 'image/jpeg')
      const row = rowOfRender(r)
      const now = new Date().toISOString()
      if (row) {
        await rest(`gallery_photos?id=eq.${row.id}`, { method: 'PATCH', body: { edited_file_url: fileUrl, edited_thumbnail_url: thumbUrl, edited_at: now } })
        // Only after the row points at the new file is the old one safe to remove.
        await deleteStored([row.edited_file_url, row.edited_thumbnail_url].filter((u) => u && u !== row.file_url && u !== row.thumbnail_url))
        row.edited_file_url = fileUrl
      } else {
        // An edit whose original isn't in the folder goes up as its own finished photograph.
        const made = await rest<Row[]>('gallery_photos?select=id,original_filename,sort_order,file_url,thumbnail_url,edited_file_url,edited_thumbnail_url', {
          method: 'POST',
          prefer: 'return=representation',
          body: {
            gallery_id: link.galleryId, file_url: fileUrl, thumbnail_url: thumbUrl, edited_file_url: fileUrl,
            edited_thumbnail_url: thumbUrl, edited_at: now, original_filename: name, file_size: data.length, sort_order: order++
          }
        })
        rowByName.set(name.toLowerCase(), made[0])
        allRows.push(made[0])
      }
      sentEdits[key] = r.sig
      result.editsSent++
    } catch (err) {
      result.failed.push({ name, reason: err instanceof Error ? err.message : String(err) })
    }
    tick(name)
  }

  // 3. Pull: what the client picked and wrote (only when asked for).
  let notes = link.notes
  let clientPicked = link.clientPicked
  if (opts.pull) {
    const pullRows = [...new Map(allRows.map((r) => [r.id, r])).values()]
    const ids = pullRows.map((r) => r.id)
    const hearts: Array<{ photoId: string; confirmed: boolean }> = []
    const noteRows: Array<{ photo_id: string; comment: string; created_at: string }> = []
    for (const part of chunks(ids, 80)) {
      const [f, c] = await Promise.all([
        rest<Array<{ photo_id: string; confirmed_at: string | null }>>(`photo_favorites?select=photo_id,confirmed_at&photo_id=${inList(part)}&limit=1000`),
        rest<Array<{ photo_id: string; comment: string; created_at: string }>>(`photo_comments?select=photo_id,comment,created_at&photo_id=${inList(part)}&order=created_at.asc&limit=1000`)
      ])
      hearts.push(...f.map((h) => ({ photoId: h.photo_id, confirmed: !!h.confirmed_at })))
      noteRows.push(...c)
    }
    const heartIds = new Set(hearts.map((h) => h.photoId))
    const nameById = new Map(pullRows.map((r) => [r.id, r.original_filename ?? '']))
    notes = noteRows.map((n) => ({ photoName: nameById.get(n.photo_id) ?? '', comment: n.comment, at: n.created_at }))

    const marks: Array<{ key: string; mark: CullMark | null }> = []
    clientPicked = []
    for (const e of entries) {
      const key = e.path.toLowerCase()
      const keep: CullMark = { stars: e.stars, flag: e.flag, reason: e.cullReason, issues: e.cullIssues, burst: e.burst, best: e.bestOfBurst }
      if (rowFor(e) && heartIds.has(rowFor(e)!.id)) {
        clientPicked.push(key)
        if (e.flag !== 'pick') marks.push({ key: e.path, mark: { ...keep, flag: 'pick', reason: 'Picked by the client' } })
        result.picks++
      } else if (link.clientPicked.includes(key) && e.flag === 'pick' && e.cullReason === 'Picked by the client') {
        // The client took their heart off again.
        marks.push({ key: e.path, mark: { ...keep, flag: undefined, reason: undefined } })
      }
    }
    if (marks.length) {
      await setCulling(marks)
      await onPicks()
    }
    result.notes = notes.length
  }

  const now = new Date().toISOString()
  const next: StudioLink = { ...link, lastSyncAt: now, sentEdits, clientPicked, notes }
  // Unlinking or choosing another gallery while this ran must win over what the sync learned.
  const s = await load()
  const now2 = s.links[projectId]
  if (now2 && now2.galleryId === link.galleryId && now2.linkedAt === link.linkedAt) {
    await save({ links: { ...s.links, [projectId]: next } })
  }
  return { link: now2 && now2.galleryId === link.galleryId ? next : (now2 as StudioLink), result }
}
