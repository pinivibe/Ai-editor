import { describe, expect, it } from 'vitest'
import { buildXmp, effectiveGlobal, mergeXmp, parseCrs, relativeToKelvin, stackAdjustments, toCrsSettings } from '../src/shared/xmp'
import { ZERO_ADJUSTMENTS } from '../src/shared/types'

const LR_SIDECAR = `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   crs:Version="16.0"
   crs:WhiteBalance="Custom"
   crs:Temperature="6200"
   crs:Tint="+9"
   crs:Exposure2012="+1.00"
   crs:CropTop="0.05"
   crs:LensProfileEnable="1">
   <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li></rdf:Seq></crs:ToneCurvePV2012>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`

describe('Camera Raw settings', () => {
  it('maps adjustments to crs names with Lightroom formatting', () => {
    const s = toCrsSettings({ ...ZERO_ADJUSTMENTS, exposure: 0.5, highlights: -40, dehaze: 12 }, { isRaw: true })
    expect(s.Exposure2012).toBe('+0.50')
    expect(s.Highlights2012).toBe('-40')
    expect(s.Dehaze).toBe('+12')
    expect(s.WhiteBalance).toBe('As Shot')
    expect(s.Temperature).toBeUndefined()
  })
  it('uses absolute Kelvin for raw and incremental values for bitmaps', () => {
    const raw = toCrsSettings({ ...ZERO_ADJUSTMENTS, temperature: 20 }, { isRaw: true, asShotKelvin: 5000 })
    expect(raw.WhiteBalance).toBe('Custom')
    expect(Number(raw.Temperature)).toBeGreaterThan(5000)
    const jpg = toCrsSettings({ ...ZERO_ADJUSTMENTS, temperature: 20 }, { isRaw: false })
    expect(jpg.IncrementalTemperature).toBe('+20')
  })
  it('warmer relative values give higher Kelvin, and round-trip through parse', () => {
    expect(relativeToKelvin(5000, 0)).toBe(5000)
    expect(relativeToKelvin(5000, 30)).toBeGreaterThan(5000)
    expect(relativeToKelvin(5000, -30)).toBeLessThan(5000)
    const k = relativeToKelvin(5000, 25)
    const xml = buildXmp({ WhiteBalance: 'Custom', Temperature: String(k), Tint: '+0' })
    expect(Math.abs((parseCrs(xml, { isRaw: true, asShotKelvin: 5000 }).temperature ?? 0) - 25)).toBeLessThanOrEqual(1)
  })
})

describe('sidecar merge', () => {
  it('keeps the photographer’s other Lightroom settings', () => {
    const merged = mergeXmp(LR_SIDECAR, { Exposure2012: '+0.30', Dehaze: '+10', WhiteBalance: 'As Shot' })
    expect(merged).toContain('crs:Exposure2012="+0.30"')
    expect(merged).toContain('crs:Dehaze="+10"')
    expect(merged).toContain('crs:CropTop="0.05"')
    expect(merged).toContain('crs:LensProfileEnable="1"')
    expect(merged).toContain('<crs:ToneCurvePV2012>')
    expect(merged).not.toContain('crs:Temperature=')
    expect(merged.match(/crs:Exposure2012/g)).toHaveLength(1)
  })
  it('reads existing Lightroom values as the starting point', () => {
    const a = parseCrs(LR_SIDECAR, { isRaw: true, asShotKelvin: 5500 })
    expect(a.exposure).toBe(1)
    expect(a.temperature).toBeGreaterThan(0)
    expect(a.tint).toBe(6)
  })
  it('adds a crs block to a sidecar without one', () => {
    const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"/></rdf:RDF></x:xmpmeta>`
    const merged = mergeXmp(xml, { Exposure2012: '+0.30' })
    expect(merged).toContain('xmlns:dc=')
    expect(merged).toContain('crs:Exposure2012="+0.30"')
  })
  it('handles self-closing crs descriptions', () => {
    const xml = `<rdf:RDF><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+1.00"/></rdf:RDF>`
    const merged = mergeXmp(xml, { Exposure2012: '-0.50', Contrast2012: '+5' })
    expect(merged).toContain('crs:Exposure2012="-0.50"')
    expect(merged).toMatch(/crs:Contrast2012="\+5"\/>/)
  })
})

describe('stacking', () => {
  it('adds local values on top of global and folds whole-photo pins in', () => {
    const g = { ...ZERO_ADJUSTMENTS, exposure: 0.5 }
    expect(stackAdjustments(g, { exposure: -0.2, shadows: 10 })).toMatchObject({ exposure: 0.3, shadows: 10 })
    const eff = effectiveGlobal({
      global: g,
      points: [
        { enabled: true, scope: 'global', adjustments: { temperature: 10 } },
        { enabled: false, scope: 'global', adjustments: { temperature: 50 } },
        { enabled: true, scope: 'local', adjustments: { exposure: 2 } }
      ]
    })
    expect(eff.temperature).toBe(10)
    expect(eff.exposure).toBe(0.5)
  })
})

describe('parseCrs element-form XMP (as embedded in DNG by exiftool/Lightroom)', () => {
  it('reads white balance written as elements', () => {
    const xml = '<rdf:Description><crs:Exposure2012>+0.70</crs:Exposure2012><crs:WhiteBalance>Custom</crs:WhiteBalance><crs:Temperature>6100</crs:Temperature><crs:Tint>+12</crs:Tint></rdf:Description>'
    const a = parseCrs(xml, { isRaw: true, asShotKelvin: 5500 })
    expect(a.exposure).toBeCloseTo(0.7)
    expect(a.tint).toBe(8)
    expect(a.temperature).toBeGreaterThan(0)
  })
})

describe('mergeXmp removals', () => {
  it('removes settings a previous template wrote, keeping others', () => {
    const existing = `<x:xmpmeta><rdf:RDF><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:ConvertToGrayscale="True" crs:Rating="3" crs:Exposure2012="0"/></rdf:RDF></x:xmpmeta>`
    const out = mergeXmp(existing, { Exposure2012: '1' }, ['ConvertToGrayscale'])
    expect(out).not.toContain('ConvertToGrayscale')
    expect(out).toContain('crs:Rating="3"')
    expect(out).toContain('crs:Exposure2012="1"')
  })
})

describe('colour mixer and colour grading in Camera Raw', () => {
  it('writes and reads back the colour mixer and grading settings', () => {
    const a = { ...ZERO_ADJUSTMENTS, satOrange: -12, hueGreen: 20, lumBlue: -15, gradeShadowHue: 210, gradeShadowSat: 12, gradeHighHue: 45, gradeHighSat: 8, gradeBlending: 10, gradeBalance: -20 }
    const s = toCrsSettings(a, { isRaw: false })
    expect(s.SaturationAdjustmentOrange).toBe('-12')
    expect(s.HueAdjustmentGreen).toBe('+20')
    expect(s.LuminanceAdjustmentBlue).toBe('-15')
    expect(s.SplitToningShadowHue).toBe('210')
    expect(s.SplitToningShadowSaturation).toBe('12')
    expect(s.SplitToningHighlightHue).toBe('45')
    expect(s.ColorGradeBlending).toBe('60')
    expect(s.SplitToningBalance).toBe('-20')
    const back = parseCrs(buildXmp(s), { isRaw: false })
    for (const k of ['satOrange', 'hueGreen', 'lumBlue', 'gradeShadowHue', 'gradeShadowSat', 'gradeBlending', 'gradeBalance'] as const) expect(back[k]).toBe(a[k])
  })
  it('grading wheels stack as vectors (as the preview shows), a missing hue meaning red', () => {
    const base = { ...ZERO_ADJUSTMENTS, gradeShadowHue: 220, gradeShadowSat: 50 }
    const opposite = stackAdjustments(base, { gradeShadowHue: 40, gradeShadowSat: 50 })
    expect(opposite.gradeShadowSat).toBeLessThan(1)
    const same = stackAdjustments(base, { gradeShadowHue: 220, gradeShadowSat: 20 })
    expect(same.gradeShadowHue).toBe(220)
    expect(same.gradeShadowSat).toBeCloseTo(70)
    const red = stackAdjustments({ ...ZERO_ADJUSTMENTS, gradeShadowHue: 90, gradeShadowSat: 10 }, { gradeShadowSat: 40 })
    expect(red.gradeShadowHue).toBeLessThan(20)
    expect(stackAdjustments(base, { exposure: 0.3 }).gradeShadowHue).toBe(220)
  })
})

describe('already-applied settings (JPEG/TIFF saved by Lightroom or Photoshop)', () => {
  it('detects the flag in attribute and element form', async () => {
    const { alreadyApplied } = await import('../src/shared/xmp')
    expect(alreadyApplied('<rdf:Description crs:AlreadyApplied="True" crs:Exposure2012="+1.00"/>')).toBe(true)
    expect(alreadyApplied('<crs:AlreadyApplied>True</crs:AlreadyApplied>')).toBe(true)
    expect(alreadyApplied('<rdf:Description crs:AlreadyApplied="False"/>')).toBe(false)
    expect(alreadyApplied('')).toBe(false)
  })

  it('lists the non-zero main sliders to check after Camera Raw opens the export, clamped to range', async () => {
    const { expectedApplied } = await import('../src/shared/xmp')
    const s = toCrsSettings({ ...ZERO_ADJUSTMENTS, exposure: 0.5, contrast: 130, saturation: -20 }, { isRaw: true })
    expect(expectedApplied(s)).toEqual({ Exposure2012: 0.5, Contrast2012: 100, Saturation: -20 })
    expect(expectedApplied(toCrsSettings({ ...ZERO_ADJUSTMENTS }, { isRaw: true }))).toEqual({})
  })
})
