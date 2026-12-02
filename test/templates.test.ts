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
    const applied = applyTemplate({ global: { ...ZERO_ADJUSTMENTS, dehaze: 7, contrast: 99 }, points: [] }, { adjustments: { contrast: 15 } }).global
    expect(applied.dehaze).toBe(7)
    expect(applied.contrast).toBe(15)
  })
  it('accounts for whole-photo pins so the look matches the template, not twice', () => {
    const edits = { global: { ...ZERO_ADJUSTMENTS }, points: [{ enabled: true, scope: 'global', adjustments: { exposure: 1 } }] }
    const t = { adjustments: effectiveGlobal(edits) }
    expect(applyTemplate(edits, t).global.exposure).toBe(0)
    expect(effectiveGlobal({ ...edits, global: applyTemplate(edits, t).global }).exposure).toBe(1)
  })
  it('reports when a whole-photo pin makes the template unreachable', () => {
    const edits = { global: { ...ZERO_ADJUSTMENTS }, points: [{ enabled: true, scope: 'global', adjustments: { exposure: 4 } }] }
    const r = applyTemplate(edits, { adjustments: { exposure: -3 } })
    expect(r.global.exposure).toBe(-5)
    expect(r.unreachable).toEqual(['exposure'])
  })
})

describe('preset formats', () => {
  it('reads an older Lightroom .lrtemplate, skipping nested tables', () => {
    const lua = `s = {
	id = "X", internalName = "Film", title = "Wrong title", type = "Develop",
	value = {
		settings = {
			Blacks2012 = -16,
			CameraProfile = "Adobe Standard",
			ConvertToGrayscale = false,
			Highlights2012 = -64,
			SaturationAdjustmentGreen = -30,
			ToneCurvePV2012 = {
				0,
				12,
				255,
				250,
			},
			Vibrance = 18,
		},
		uuid = "Y",
	},
	version = 0,
}`
    const t = parseTemplateFile(lua, 'Portra 800.lrtemplate')
    expect(t.name).toBe('Portra 800')
    // The colour mixer has sliders now, so it becomes an editable value instead of a pass-through.
    expect(t.adjustments).toEqual({ blacks: -16, highlights: -64, vibrance: 18, satGreen: -30 })
    expect(t.crs).toEqual({ CameraProfile: 'Adobe Standard', ConvertToGrayscale: 'False' })
  })
  it('keeps a colour table only together with its reference, and drops preset bookkeeping', () => {
    const xmp = `<x:xmpmeta><rdf:RDF><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      crs:PresetType="Look" crs:UUID="ABC" crs:RGBTable="372D4CAFBEDE83926D8931F9B7E6248E"
      crs:Table_372D4CAFBEDE83926D8931F9B7E6248E="a&lt;b&amp;c" crs:GrainAmount="11">
      <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Film Look</rdf:li></rdf:Alt></crs:Name></rdf:Description></rdf:RDF></x:xmpmeta>`
    const t = parseTemplateFile(xmp, 'f.xmp')
    expect(t.name).toBe('Film Look')
    expect(t.crs).toEqual({ RGBTable: '372D4CAFBEDE83926D8931F9B7E6248E', Table_372D4CAFBEDE83926D8931F9B7E6248E: 'a<b&c', GrainAmount: '11' })
    const orphan = parseTemplateFile(xmp.replace(/crs:Table_\w+="[^"]*"/, ''), 'f.xmp')
    expect(orphan.crs).toEqual({ GrainAmount: '11' })
  })
})

describe('colour mixer and grading from older templates', () => {
  it('moves colour settings from pass-through into sliders', async () => {
    const { liftColorSettings } = await import('../src/shared/templates')
    const { item, adjustments } = liftColorSettings(
      { crs: { SaturationAdjustmentBlue: '+20', SplitToningShadowHue: '210', SplitToningShadowSaturation: '15', ColorGradeBlending: '70', GrainAmount: '10' } },
      { exposure: 0.5 }
    )
    expect(adjustments).toEqual({ exposure: 0.5, satBlue: 20, gradeShadowHue: 210, gradeShadowSat: 15, gradeBlending: 20 })
    expect(item.crs).toEqual({ GrainAmount: '10' })
  })
})

describe('older template files', () => {
  it('keeps colour mixer values from a JSON template made by an earlier version', () => {
    const t = parseTemplateFile(JSON.stringify({ kind: 'ai-photo-editor-template', version: 1, name: 'Old', adjustments: { exposure: 0.3 }, crs: { SaturationAdjustmentOrange: '-15' } }), 'Old.aitemplate')
    expect(t.adjustments).toEqual({ exposure: 0.3, satOrange: -15 })
  })
  it('matches a template grade even when a whole-photo pin also grades that zone', () => {
    const edits = { global: { ...ZERO_ADJUSTMENTS, gradeShadowHue: 220, gradeShadowSat: 10 }, points: [{ enabled: true, scope: 'global', adjustments: { gradeShadowHue: 40, gradeShadowSat: 5 } }] }
    const { global } = applyTemplate(edits, { adjustments: { gradeShadowHue: 100, gradeShadowSat: 20 } })
    const eff = effectiveGlobal({ ...edits, global })
    expect(Math.abs(eff.gradeShadowHue - 100)).toBeLessThanOrEqual(1)
    expect(eff.gradeShadowSat).toBeCloseTo(20, 0)
  })
})
