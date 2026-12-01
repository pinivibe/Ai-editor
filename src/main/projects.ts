// Projects: the connected folders the photographer works in, remembered across launches. Edits
// live inside each folder (edited/.aiedit), so a project that moved keeps every edit once it is
// found again.

import { app, dialog, type BrowserWindow } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import type { Project } from '../shared/projects'
import { writeAtomic } from './library'

const file = () => path.join(app.getPath('userData'), 'projects.json')

async function load(): Promise<Project[]> {
  try {
    const list = JSON.parse(await fs.readFile(file(), 'utf8')) as Project[]
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

async function store(list: Project[]): Promise<Project[]> {
  await writeAtomic(file(), JSON.stringify(list.map(({ missing: _m, ...p }) => p), null, 2))
  return withStatus(list)
}

const withStatus = (list: Project[]): Project[] =>
  [...list].sort((a, b) => b.lastOpened.localeCompare(a.lastOpened)).map((p) => ({ ...p, missing: !existsSync(p.folder) }))

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

export async function listProjects(): Promise<Project[]> {
  return withStatus(await load())
}

/** The project for a folder, created the first time the folder is connected. */
export async function projectForFolder(folder: string): Promise<{ project: Project; list: Project[] }> {
  folder = path.resolve(folder)
  const list = await load()
  const now = new Date().toISOString()
  let p = list.find((x) => same(x.folder, folder))
  if (p) p.lastOpened = now
  else {
    p = { id: crypto.randomUUID(), name: path.basename(folder) || folder, folder, createdAt: now, lastOpened: now }
    list.push(p)
  }
  return { project: { ...p, missing: false }, list: await store(list) }
}

export async function updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'lastPhoto'>>): Promise<Project[]> {
  const list = await load()
  const p = list.find((x) => x.id === id)
  if (p) {
    if (patch.name !== undefined) p.name = patch.name.trim().slice(0, 80) || p.name
    if (patch.lastPhoto !== undefined) p.lastPhoto = patch.lastPhoto
  }
  return store(list)
}

export async function removeProject(id: string): Promise<Project[]> {
  return store((await load()).filter((x) => x.id !== id))
}

/** Ask where a moved folder is now. Photos are matched by name, so the last photo still opens. */
export async function locateProject(win: BrowserWindow, id: string): Promise<{ list: Project[]; project?: Project }> {
  const list = await load()
  const p = list.find((x) => x.id === id)
  if (!p) return { list: withStatus(list) }
  const parent = path.dirname(p.folder)
  const r = await dialog.showOpenDialog(win, {
    title: `Where is “${p.name}” now?`,
    properties: ['openDirectory'],
    defaultPath: existsSync(parent) ? parent : undefined
  })
  if (r.canceled || !r.filePaths[0]) return { list: withStatus(list) }
  const folder = r.filePaths[0]
  if (p.lastPhoto) p.lastPhoto = path.join(folder, path.relative(p.folder, p.lastPhoto))
  p.folder = folder
  p.lastOpened = new Date().toISOString()
  const out = await store(list)
  return { list: out, project: out.find((x) => x.id === id) }
}
