// Style templates are kept in the app's data folder, so they work across every folder of photos.

import { app, dialog, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { liftColorSettings, lookExtras, parseTemplateFile, toTemplateFile, type StyleTemplate } from '../shared/templates'
import { clampAdjustments } from '../shared/types'
import { writeAtomic } from './library'

const file = () => path.join(app.getPath('userData'), 'templates.json')

export async function listTemplates(): Promise<StyleTemplate[]> {
  try {
    const list = JSON.parse(await fs.readFile(file(), 'utf8')) as StyleTemplate[]
    if (!Array.isArray(list)) return []
    // Older templates kept colour mixer / grading as extra Camera Raw settings; they have sliders now.
    return list.map((t) => {
      const { item, adjustments } = liftColorSettings(t, t.adjustments ?? {})
      return { ...item, adjustments }
    })
  } catch {
    return []
  }
}

async function store(list: StyleTemplate[]): Promise<StyleTemplate[]> {
  await writeAtomic(file(), JSON.stringify(list, null, 2))
  return list
}

export async function saveTemplate(t: Omit<StyleTemplate, 'id' | 'createdAt'> & { id?: string }): Promise<StyleTemplate[]> {
  const list = await listTemplates()
  const lifted = liftColorSettings(t, t.adjustments)
  t = { ...lifted.item, adjustments: lifted.adjustments }
  const entry: StyleTemplate = {
    ...t,
    name: t.name.trim().slice(0, 80) || 'My look',
    adjustments: clampAdjustments(t.adjustments),
    crs: t.crs ? lookExtras(t.crs) : undefined,
    id: t.id ?? crypto.randomUUID(),
    createdAt: new Date().toISOString()
  }
  const i = list.findIndex((x) => x.id === entry.id)
  if (i >= 0) list[i] = entry
  else list.push(entry)
  return store(list)
}

export async function deleteTemplate(id: string): Promise<StyleTemplate[]> {
  return store((await listTemplates()).filter((t) => t.id !== id))
}

/** Pick template files or Lightroom presets and add them. Returns the list and any problems. */
export async function importTemplates(win: BrowserWindow): Promise<{ list: StyleTemplate[]; added: number; errors: string[] }> {
  const r = await dialog.showOpenDialog(win, {
    title: 'Import templates or Lightroom presets',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Templates and Lightroom presets', extensions: ['aitemplate', 'json', 'xmp', 'lrtemplate'] }]
  })
  const errors: string[] = []
  let list = await listTemplates()
  let added = 0
  for (const f of r.canceled ? [] : r.filePaths) {
    try {
      const { name, adjustments, crs } = parseTemplateFile(await fs.readFile(f, 'utf8'), path.basename(f))
      list = await saveTemplate({ name, adjustments, crs, source: 'imported' })
      added++
    } catch (err) {
      errors.push(`${path.basename(f)}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { list, added, errors }
}

/** Save a template as a file someone else can import. */
export async function exportTemplate(win: BrowserWindow, id: string): Promise<string | null> {
  const t = (await listTemplates()).find((x) => x.id === id)
  if (!t) return null
  const r = await dialog.showSaveDialog(win, {
    title: 'Share template',
    defaultPath: `${t.name.replace(/[\\/:*?"<>|]/g, '_')}.aitemplate`,
    filters: [{ name: 'AI Photo Editor template', extensions: ['aitemplate'] }]
  })
  if (r.canceled || !r.filePath) return null
  await fs.writeFile(r.filePath, JSON.stringify(toTemplateFile(t), null, 2))
  return r.filePath
}
