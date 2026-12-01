// Records what every AI call cost, so Settings can show spend by project and by month.

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { summarize, type UsageEntry, type UsageSummary } from '../shared/usage'
import { listProjects } from './projects'

const file = () => path.join(app.getPath('userData'), 'usage.jsonl')

export async function recordUsage(e: Omit<UsageEntry, 'at' | 'projectId'>): Promise<void> {
  try {
    let projectId: string | undefined
    if (e.photoPath) {
      const photo = path.resolve(e.photoPath).toLowerCase()
      const p = (await listProjects()).find((x) => photo.startsWith(path.resolve(x.folder).toLowerCase() + path.sep))
      projectId = p?.id
    }
    const entry: UsageEntry = { ...e, at: new Date().toISOString(), projectId }
    await fs.appendFile(file(), JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Cost tracking must never break an edit.
  }
}

export async function usageSummary(): Promise<UsageSummary> {
  const text = await fs.readFile(file(), 'utf8').catch(() => '')
  const entries: UsageEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line))
    } catch {
      // Skip a damaged line.
    }
  }
  const names = new Map((await listProjects()).map((p) => [p.id, p.name]))
  return summarize(entries, (id) => names.get(id))
}
