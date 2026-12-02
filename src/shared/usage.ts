/** One AI call, with what it cost (US dollars, estimated from published per-token prices). */
export interface UsageEntry {
  at: string
  kind: 'comment' | 'auto-colour' | 'image' | 'preset' | 'culling' | 'fixes'
  model: string
  photoPath?: string
  projectId?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  cost: number
}

export interface UsageSummary {
  total: number
  calls: number
  byMonth: Array<{ month: string; cost: number; calls: number }>
  byProject: Array<{ projectId: string | null; name: string; cost: number; calls: number }>
  byKind: Array<{ kind: UsageEntry['kind']; cost: number; calls: number }>
}

/** Claude prices per million tokens (input, output, cache read). Cache writes are 1.25x input. */
const CLAUDE_PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 }
}

export function claudeCost(model: string, u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
  const p = CLAUDE_PRICES[model] ?? CLAUDE_PRICES['claude-opus-5-5']
  return (
    ((u.input_tokens ?? 0) * p.input +
      (u.output_tokens ?? 0) * p.output +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * p.input * 1.25) /
    1e6
  )
}

export function summarize(entries: UsageEntry[], projectName: (id: string) => string | undefined): UsageSummary {
  const months = new Map<string, { cost: number; calls: number }>()
  const projects = new Map<string, { cost: number; calls: number }>()
  const kinds = new Map<UsageEntry['kind'], { cost: number; calls: number }>()
  let total = 0
  const add = <K>(m: Map<K, { cost: number; calls: number }>, k: K, c: number) => {
    const v = m.get(k) ?? { cost: 0, calls: 0 }
    v.cost += c
    v.calls++
    m.set(k, v)
  }
  for (const e of entries) {
    total += e.cost
    add(months, e.at.slice(0, 7), e.cost)
    add(projects, e.projectId ?? '', e.cost)
    add(kinds, e.kind, e.cost)
  }
  return {
    total,
    calls: entries.length,
    byMonth: [...months].map(([month, v]) => ({ month, ...v })).sort((a, b) => b.month.localeCompare(a.month)),
    byProject: [...projects]
      .map(([id, v]) => ({ projectId: id || null, name: (id && projectName(id)) || (id ? 'Removed project' : 'Photos outside a project'), ...v }))
      .sort((a, b) => b.cost - a.cost),
    byKind: [...kinds].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => b.cost - a.cost)
  }
}
