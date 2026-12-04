export type ExportFormat = 'psd' | 'tiff' | 'jpeg'

/**
 * Formats for one export. The PSD is never part of the saved formats: it is added only when
 * asked for at export time (Settings › "Ask me if I also want a PSD").
 */
export function exportFormats(saved: ExportFormat[], withPsd: boolean): ExportFormat[] {
  const base = saved.filter((f) => f !== 'psd')
  const out: ExportFormat[] = base.length ? base : ['jpeg']
  return withPsd ? ['psd', ...out] : out
}

/** Two exports of one photo waiting in the queue become one, keeping every format either asked for. */
export function mergeFormats(a: ExportFormat[], b: ExportFormat[]): ExportFormat[] {
  const order: ExportFormat[] = ['psd', 'tiff', 'jpeg']
  return order.filter((f) => a.includes(f) || b.includes(f))
}
