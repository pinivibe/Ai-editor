import { describe, expect, it } from 'vitest'
import { applyTemplate, learnStyle, parseTemplateFile, toTemplateFile } from '../src/shared/templates'
import { ZERO_ADJUSTMENTS } from '../src/shared/types'
import { effectiveGlobal } from '../src/shared/xmp'

const preset = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
  crs:PresetType="Normal" crs:Exposure2012="+0.35" crs:Contrast2012="+18" crs:Shadows2012="+40"
  crs:Vibrance="+12" crs:IncrementalTemperature="8" crs:Sharpness="40">
  <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Warm Film</rdf:li></rdf:Alt></crs:Name>
 </rdf:Description></rdf:RDF></x:xmpmeta>`

describe('templates', () => {
  it('reads a Lightroom preset', () => {
    const t = parseTemplateFile(preset, 'warm.xmp')
    expect(t.name).toBe('Warm Film')
    expect(t.adjustments).toEqual({ exposure: 0.35, contrast: 18, shadows: 40, vibrance: 12, temperature: 8 })
  })
  it('round-trips a shared template file', () => {
    const file = toTemplateFile({ id: 'x', name: 'Moody', adjustments: { contrast: 30, saturation: -20 }, source: 'mine', createdAt: '' })
    expect(parseTemplateFile(JSON.stringify(file), 'Moody.aitemplate')).toEqual({ name: 'Moody', adjustments: { contrast: 30, saturation: -20 } })
  })
  it('rejects files that are not templates', () => {
    expect(() => parseTemplateFile('hello', 'a.xmp')).toThrow()
    expect(() => parseTemplateFile('{"name":"x"}', 'a.json')).toThrow()
  })
  it('learns the typical look (median) and applies over current values', () => {
    const looks = [{ ...ZERO_ADJUSTMENTS, exposure: 0.2, contrast: 10 }, { ...ZERO_ADJUSTMENTS, exposure: 0.6, contrast: 20 }, { ...ZERO_ADJUSTMENTS, exposure: 5, contrast: 15 }]
    const learned = learnStyle(looks)
    expect(learned.exposure).toBe(0.6)
    expect(learned.contrast).toBe(15)
    const applied = applyTemplate({ global: { ...ZERO_ADJUSTMENTS, dehaze: 7, contrast: 99 }, points: [] }, { adjustments: { contrast: 15 } })
    expect(applied.dehaze).toBe(7)
    expect(applied.contrast).toBe(15)
  })
  it('accounts for whole-photo pins so the look matches the template, not twice', () => {
    const edits = { global: { ...ZERO_ADJUSTMENTS }, points: [{ enabled: true, scope: 'global', adjustments: { exposure: 1 } }] }
    const t = { adjustments: effectiveGlobal(edits) }
    expect(applyTemplate(edits, t).exposure).toBe(0)
    expect(effectiveGlobal({ ...edits, global: applyTemplate(edits, t) }).exposure).toBe(1)
  })
})
