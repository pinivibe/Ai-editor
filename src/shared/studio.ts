// Studio galleries: the editor's link to the client-gallery site (snap-folio-booster). Pure types
// and helpers shared by the main process and the dialog.

export const STUDIO_DEFAULT_URL = 'https://xwdxbmvsevgumabumfnz.supabase.co'
// Publishable (anon) key: the same public value the gallery website ships to every browser. All
// access is decided by the signed-in studio account and the database's row-level security.
export const STUDIO_DEFAULT_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inh3ZHhibXZzZXZndW1hYnVtZm56Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI0Mjc3MjEsImV4cCI6MjA4ODAwMzcyMX0.m1ycKbb-x7cJ0tyN--OV4QZGqizcK3po1GviIsSjzqs'

export interface StudioStatus {
  signedIn: boolean
  email?: string
  url: string
  /** Whether the connection details have been changed from the defaults. */
  custom: boolean
}

export interface StudioGallery {
  id: string
  title: string
  clientName: string | null
  clientId: string | null
  isDelivered: boolean
  createdAt: string
}

export interface StudioClient {
  id: string
  name: string
  email: string | null
}

export interface ClientNote {
  photoName: string
  comment: string
  at: string
}

export interface StudioLink {
  projectId: string
  galleryId: string
  galleryTitle: string
  clientName: string | null
  linkedAt: string
  lastSyncAt?: string
  /** Finished edits already sent: photo stem -> "size-mtime" of the file that went up. */
  sentEdits: Record<string, string>
  /** Photos whose pick flag came from the client, so removing a heart can clear it again. */
  clientPicked: string[]
  notes: ClientNote[]
}

export type ProofChoice = 'all' | 'picks' | 'none'

export interface SyncOptions {
  /** Which photos get a preview uploaded when the gallery doesn't have them yet. */
  proofs: ProofChoice
  /** Also bring back the client's picks and notes. */
  pull: boolean
}

export interface SyncResult {
  proofsAdded: number
  editsSent: number
  picks: number
  notes: number
  failed: Array<{ name: string; reason: string }>
}

export interface SyncProgress {
  done: number
  total: number
  label: string
}

const EXTENSION = /\.[a-z0-9]{2,5}$/
const EDIT_SUFFIX = /(?:[\s_-]*(?:edited|edit|final|retouched|retouch|copy)(?:[\s_-]*\d+)?|\s*\(\d+\))$/

/** The part of a file name that identifies the photograph ("DSC_0012-Edit.jpg" -> "dsc_0012"). */
export function photoStem(name: string): string {
  let stem = name.trim().toLowerCase().replace(EXTENSION, '')
  for (let i = 0; i < 4; i++) {
    const next = stem.replace(EDIT_SUFFIX, '')
    if (next === stem) break
    stem = next
  }
  return stem.trim()
}

/** Stem with spaces and punctuation removed, so "DSC 0012" and "DSC_0012" are the same photo. */
export const photoKeyOf = (name: string): string => photoStem(name).replace(/[^\p{L}\p{N}]+/gu, '')

/** Safe object name for storage, the way the gallery site names its uploads. */
export const storageName = (name: string): string => name.replace(/[^a-zA-Z0-9._-]/g, '_')

/** The link a stored photo is read through on the gallery site. */
export function fileUrlFor(baseUrl: string, storagePath: string): string {
  return `${baseUrl}/functions/v1/b2-file?path=${storagePath.split('/').map(encodeURIComponent).join('/')}`
}

/** One photo's pick state in the gallery: sent selections win over loose hearts. */
export interface Heart {
  photoId: string
  confirmed: boolean
}

export interface RowRef {
  id: string
  original_filename: string | null
}

/**
 * Which local photos (by key) the client picked. A photo counts once any heart exists on its
 * gallery row; rows are matched to local files by photo key.
 */
export function pickedKeys(rows: RowRef[], hearts: Heart[]): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r.original_filename ?? '']))
  const out = new Set<string>()
  for (const h of hearts) {
    const name = byId.get(h.photoId)
    if (name) out.add(photoKeyOf(name))
  }
  return out
}
