// Full-quality rendering through the photographer's own Adobe Photoshop (Windows, COM).
//
// How a render works:
//  1. For the base image and for every local pin we prepare a temporary copy of the original
//     carrying Camera Raw settings (global edits, or global + that pin's edits). Raw files get
//     a sidecar .xmp (starting from the photographer's Lightroom sidecar, so crop, profile and
//     lens corrections carry over); JPEG/TIFF/DNG get the settings embedded in the copy.
//  2. Photoshop opens each copy through Adobe Camera Raw at full resolution and 16 bits.
//  3. Each pin's render is stacked as a layer over the base with the AI mask as its layer mask.
//  4. We save a layered PSD (masks stay editable) plus flattened TIFF / JPEG into `edited/`.
// The original file is only ever read.

import { copyNumber, realPath } from '../shared/photoKey'
import { isIdentity, lensSettings } from '../shared/geometry'
import { promises as fs, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { exiftool } from 'exiftool-vendored'
import type { ExportRequest, ExportResult, PhotoEdits, PointEdit } from '../shared/types'
import { ZERO_ADJUSTMENTS } from '../shared/types'
import { lookExtras } from '../shared/templates'
import { alreadyApplied, buildXmp, effectiveGlobal, expectedApplied, mergeXmp, stackAdjustments, toCrsSettings } from '../shared/xmp'
import { embeddedXmp, isRaw, isSupported } from './library'

interface JsxLayer {
  file: string
  mask: string
  name: string
}
export interface JsxCrop {
  top: number
  left: number
  bottom: number
  right: number
}
export interface JsxJob {
  base: string
  /** Lightroom crop (normalised), applied after stacking so masks line up with the full frame. */
  crop?: JsxCrop
  /** The editor's own crop and straighten (overrides the Lightroom crop). See shared/geometry. */
  straighten?: { angle: number; crop: JsxCrop }
  warnings?: string[]
  layers: JsxLayer[]
  /** Generated content: full-res transparent PNGs stacked on top. */
  genLayers?: Array<{ file: string; name: string }>
  outBase: string
  formats: Array<'psd' | 'tiff' | 'jpeg'>
  resultFile: string
  /**
   * Main slider values Camera Raw must report back for the base image once it has opened it. If it
   * reports something else, it skipped the settings and the render looks like the original.
   */
  expect?: Record<string, number>
  /**
   * Preview render for the editor instead of an export: the full frame (no crop, so it lines up
   * with the editor's image and masks), converted to sRGB, resized to exactly width x height and
   * saved as one JPEG. 8-bit, since it is only for the screen.
   */
  preview?: { width: number; height: number; out: string }
}

const ext = (p: string) => path.extname(p).slice(1).toLowerCase()

const lrSidecarFor = (p: string) => p.slice(0, -path.extname(p).length) + '.xmp'

/** Read the photographer's Lightroom crop from the raw sidecar, if any. */
export function readCrop(xml: string): { crop?: JsxCrop; warning?: string } {
  const num = (n: string) => {
    const m = new RegExp(`crs:${n}="([^"]*)"`).exec(xml) ?? new RegExp(`<crs:${n}>([^<]*)</crs:${n}>`).exec(xml)
    return m ? Number(m[1]) : undefined
  }
  if (!/crs:HasCrop="True"|<crs:HasCrop>True<\/crs:HasCrop>/.test(xml)) return {}
  const crop = { top: num('CropTop') ?? 0, left: num('CropLeft') ?? 0, bottom: num('CropBottom') ?? 1, right: num('CropRight') ?? 1 }
  if (Math.abs(num('CropAngle') ?? 0) > 0.01) {
    return { warning: 'Your Lightroom crop is rotated, so the export is left uncropped. Crop it in Photoshop or Lightroom.' }
  }
  if (crop.top <= 0 && crop.left <= 0 && crop.bottom >= 1 && crop.right >= 1) return {}
  return { crop }
}

/**
 * Make a copy of the photo that carries `settings` for Camera Raw.
 * `baked`: the original is a JPEG/TIFF whose old settings are already in its pixels (see
 * alreadyApplied). Its old settings are cleared from the copy so Camera Raw applies ours, once.
 */
async function prepareVariant(original: string, dir: string, settings: Record<string, string>, baked = false): Promise<string> {
  // Render the full frame: masks were drawn on the uncropped preview. The crop is applied in
  // Photoshop after the layers are stacked.
  settings = { ...settings, HasCrop: 'False' }
  await fs.mkdir(dir, { recursive: true })
  const copy = path.join(dir, path.basename(original))
  if (isRaw(original) && ext(original) !== 'dng') {
    // Raw files are never written to, so a hard link avoids copying 50+ MB per variant.
    await fs.link(original, copy).catch(() => fs.copyFile(original, copy))
    const lrSidecar = lrSidecarFor(original)
    const xml = existsSync(lrSidecar) ? mergeXmp(await fs.readFile(lrSidecar, 'utf8'), settings) : buildXmp(settings)
    await fs.writeFile(copy.slice(0, -path.extname(copy).length) + '.xmp', xml, 'utf8')
  } else {
    await fs.copyFile(original, copy)
    // A JPEG or TIFF saved by Lightroom or Photoshop says crs:AlreadyApplied="True", and Camera
    // Raw then opens it as it is, ignoring every setting: the export looked like the original.
    settings = { ...settings, AlreadyApplied: 'False' }
    const xmpFile = path.join(dir, 'settings.xmp')
    await fs.writeFile(xmpFile, buildXmp(settings), 'utf8')
    await exiftool.write(copy, {}, {
      writeArgs: [...(baked ? ['-XMP-crs:all='] : []), '-tagsFromFile', xmpFile, '-XMP-crs:all', '-overwrite_original']
    })
  }
  return copy
}

/** Shared ExtendScript helpers. Expects JOB (with resultFile), log and outFiles. */
const JSX_HELPERS = `
function writeResult(ok, err) {
  var f = new File(JOB.resultFile);
  f.encoding = 'UTF-8';
  f.open('w');
  var esc = function (s) { return String(s).replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"').replace(/[\\r\\n]+/g, ' '); };
  var files = [];
  for (var i = 0; i < outFiles.length; i++) files.push('"' + esc(outFiles[i]) + '"');
  f.write('{"ok":' + (ok ? 'true' : 'false') + ',"files":[' + files.join(',') + '],"log":"' + esc(log.join(' | ')) + '","error":"' + esc(err || '') + '"}');
  f.close();
}
function openRaw(path) {
  var file = new File(path);
  var opts = null;
  try {
    opts = new CameraRAWOpenOptions();
    opts.settings = CameraRAWSettingsType.SELECTEDIMAGE;
    opts.bitsPerChannel = JOB.preview ? BitsPerChannelType.EIGHT : BitsPerChannelType.SIXTEEN;
  } catch (e) { opts = null; log.push('Camera Raw open options unavailable, using your Camera Raw defaults'); }
  var doc = opts ? app.open(file, opts) : app.open(file);
  if (!JOB.preview && doc.bitsPerChannel == BitsPerChannelType.EIGHT) {
    log.push('Camera Raw delivered 8-bit; set Camera Raw workflow options to 16 bits/channel for best quality');
  }
  return doc;
}
/**
 * After Camera Raw opens the base image, its settings are in the document's metadata. If our main
 * sliders are not there, Camera Raw skipped the settings and the export will look unedited: say so.
 */
function checkApplied(doc) {
  var keys = [];
  for (var k in JOB.expect || {}) keys.push(k);
  if (!keys.length) return;
  var xmp = '';
  try { xmp = doc.xmpMetadata.rawData; } catch (e) { return; }
  for (var i = 0; i < keys.length; i++) {
    var m = new RegExp('crs:' + keys[i] + '="([^"]*)"').exec(xmp) || new RegExp('<crs:' + keys[i] + '>([^<]*)</crs:' + keys[i] + '>').exec(xmp);
    if (!m || Math.abs(Number(m[1]) - JOB.expect[keys[i]]) > 0.011) {
      log.push('Camera Raw did not apply your edits to this export, so it may look like the original. In Photoshop, open Camera Raw preferences: set Save image settings in to Sidecar .xmp files, and JPEG/TIFF handling to open files with settings automatically. Then export again.');
      return;
    }
  }
}
/** Load a grayscale mask file as the active selection (white = selected). Returns the temp channel. */
function loadSelectionFromFile(doc, maskPath) {
  var maskDoc = app.open(new File(maskPath));
  if (maskDoc.mode != DocumentMode.GRAYSCALE) maskDoc.changeMode(ChangeMode.GRAYSCALE);
  if (maskDoc.width.as('px') != doc.width.as('px') || maskDoc.height.as('px') != doc.height.as('px')) {
    maskDoc.resizeImage(doc.width, doc.height, maskDoc.resolution, ResampleMethod.BICUBIC);
  }
  maskDoc.selection.selectAll();
  maskDoc.selection.copy();
  maskDoc.close(SaveOptions.DONOTSAVECHANGES);
  app.activeDocument = doc;
  var ch = doc.channels.add();
  ch.name = 'ai-mask-temp';
  doc.activeChannels = [ch];
  doc.paste();
  doc.selection.deselect();
  doc.activeChannels = doc.componentChannels;
  doc.selection.load(ch, SelectionType.REPLACE);
  return ch;
}
function addMaskFromFile(doc, maskPath) {
  var ch = loadSelectionFromFile(doc, maskPath);
  // Add a layer mask that reveals the selection (Action Manager: Make > Mask > Reveal Selection).
  var desc = new ActionDescriptor();
  desc.putClass(charIDToTypeID('Nw  '), charIDToTypeID('Chnl'));
  var ref = new ActionReference();
  ref.putEnumerated(charIDToTypeID('Chnl'), charIDToTypeID('Chnl'), charIDToTypeID('Msk '));
  desc.putReference(charIDToTypeID('At  '), ref);
  desc.putEnumerated(charIDToTypeID('Usng'), charIDToTypeID('UsrM'), charIDToTypeID('RvlS'));
  executeAction(charIDToTypeID('Mk  '), desc, DialogModes.NO);
  doc.selection.deselect();
  ch.remove();
}
`

/** ExtendScript (ES3) run inside Photoshop. The job is embedded as a JS object literal. */
export function buildJsx(job: JsxJob): string {
  return `#target photoshop
var JOB = ${JSON.stringify(job)};
var log = [];
var outFiles = [];
${JSX_HELPERS}
try {
  app.displayDialogs = DialogModes.NO;
  var oldUnits = app.preferences.rulerUnits;
  app.preferences.rulerUnits = Units.PIXELS;
  var base = openRaw(JOB.base);
  checkApplied(base);
  base.activeLayer.isBackgroundLayer = false;
  base.activeLayer.name = 'Global edits';
  log.push('Base ' + base.width.as('px') + 'x' + base.height.as('px') + ' @ ' + (base.bitsPerChannel == BitsPerChannelType.SIXTEEN ? '16' : '8') + '-bit');
  for (var i = 0; i < JOB.layers.length; i++) {
    var L = JOB.layers[i];
    var v = openRaw(L.file);
    var dup = v.activeLayer.duplicate(base, ElementPlacement.PLACEATBEGINNING);
    v.close(SaveOptions.DONOTSAVECHANGES);
    app.activeDocument = base;
    base.activeLayer = dup;
    dup.name = L.name;
    addMaskFromFile(base, L.mask);
    log.push('Layer ' + L.name);
  }
  var gens = JOB.genLayers || [];
  for (var g = 0; g < gens.length; g++) {
    var G = gens[g];
    var gd = app.open(new File(G.file));
    if (gd.width.as('px') != base.width.as('px') || gd.height.as('px') != base.height.as('px')) {
      gd.resizeImage(base.width, base.height, gd.resolution, ResampleMethod.BICUBIC);
    }
    var gl = gd.activeLayer.duplicate(base, ElementPlacement.PLACEATBEGINNING);
    gd.close(SaveOptions.DONOTSAVECHANGES);
    app.activeDocument = base;
    gl.name = G.name;
    log.push('Generated layer ' + G.name);
  }
  for (var w = 0; w < (JOB.warnings || []).length; w++) log.push(JOB.warnings[w]);
  if (JOB.preview) {
    // Editor preview: whole frame, sRGB, exact editor size, one JPEG.
    base.flatten();
    try { base.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, true); } catch (e) { log.push('sRGB conversion failed: ' + e); }
    if (base.bitsPerChannel != BitsPerChannelType.EIGHT) base.bitsPerChannel = BitsPerChannelType.EIGHT;
    if (base.width.as('px') != JOB.preview.width || base.height.as('px') != JOB.preview.height) {
      base.resizeImage(UnitValue(JOB.preview.width, 'px'), UnitValue(JOB.preview.height, 'px'), base.resolution, ResampleMethod.BICUBIC);
    }
    var pv = new File(JOB.preview.out);
    var pvo = new JPEGSaveOptions(); pvo.quality = 10; pvo.embedColorProfile = true; pvo.formatOptions = FormatOptions.STANDARDBASELINE;
    base.saveAs(pv, pvo, true, Extension.LOWERCASE);
    outFiles.push(pv.fsName);
  } else {
  if (JOB.straighten) {
    var W0 = base.width.as('px'), H0 = base.height.as('px');
    var ang = JOB.straighten.angle;
    if (Math.abs(ang) > 0.01) base.rotateCanvas(ang);
    var th = Math.abs(ang) * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
    var kk = Math.min(W0 / (W0 * cs + H0 * sn), H0 / (W0 * sn + H0 * cs));
    var W1 = base.width.as('px'), H1 = base.height.as('px');
    var fw = W0 * kk, fh = H0 * kk, fx = (W1 - fw) / 2, fy = (H1 - fh) / 2, SC = JOB.straighten.crop;
    base.crop([UnitValue(Math.round(fx + SC.left * fw), 'px'), UnitValue(Math.round(fy + SC.top * fh), 'px'), UnitValue(Math.round(fx + SC.right * fw), 'px'), UnitValue(Math.round(fy + SC.bottom * fh), 'px')]);
    log.push('Applied crop' + (Math.abs(ang) > 0.01 ? ' and straightened ' + ang + ' degrees' : ''));
  } else if (JOB.crop) {
    var W = base.width.as('px'), H = base.height.as('px');
    base.crop([UnitValue(JOB.crop.left * W, 'px'), UnitValue(JOB.crop.top * H, 'px'), UnitValue(JOB.crop.right * W, 'px'), UnitValue(JOB.crop.bottom * H, 'px')]);
    log.push('Applied Lightroom crop');
  }
  for (var f = 0; f < JOB.formats.length; f++) {
    var fmt = JOB.formats[f];
    if (fmt == 'psd') {
      var psd = new File(JOB.outBase + '.psd');
      var po = new PhotoshopSaveOptions(); po.layers = true; po.embedColorProfile = true; po.maximizeCompatibility = true;
      base.saveAs(psd, po, true, Extension.LOWERCASE);
      outFiles.push(psd.fsName);
    } else if (fmt == 'tiff') {
      var tif = new File(JOB.outBase + '.tif');
      var to = new TiffSaveOptions(); to.layers = false; to.embedColorProfile = true; to.imageCompression = TIFFEncoding.TIFFZIP;
      base.saveAs(tif, to, true, Extension.LOWERCASE);
      outFiles.push(tif.fsName);
    } else if (fmt == 'jpeg') {
      var copy = base.duplicate('jpeg-export', true);
      if (copy.bitsPerChannel != BitsPerChannelType.EIGHT) copy.bitsPerChannel = BitsPerChannelType.EIGHT;
      var jpg = new File(JOB.outBase + '.jpg');
      var jo = new JPEGSaveOptions(); jo.quality = 12; jo.embedColorProfile = true; jo.formatOptions = FormatOptions.STANDARDBASELINE;
      copy.saveAs(jpg, jo, true, Extension.LOWERCASE);
      copy.close(SaveOptions.DONOTSAVECHANGES);
      outFiles.push(jpg.fsName);
    }
  }
  }
  base.close(SaveOptions.DONOTSAVECHANGES);
  app.preferences.rulerUnits = oldUnits;
  writeResult(true, '');
} catch (e) {
  writeResult(false, e.toString() + (e.line ? ' (line ' + e.line + ')' : ''));
}
`
}

function runPowerShell(script: string, timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true
    })
    let out = ''
    ps.stdout.on('data', (d) => (out += d))
    ps.stderr.on('data', (d) => (out += d))
    const t = setTimeout(() => ps.kill(), timeoutMs)
    ps.on('close', (code) => {
      clearTimeout(t)
      resolve({ code: code ?? -1, out })
    })
    ps.on('error', (e) => {
      clearTimeout(t)
      resolve({ code: -1, out: String(e) })
    })
  })
}

/** Check that Photoshop can be driven over COM. */
export async function detectPhotoshop(): Promise<{ ok: boolean; version?: string; error?: string }> {
  if (process.platform !== 'win32') return { ok: false, error: 'Photoshop rendering needs Windows.' }
  const { code, out } = await runPowerShell(
    "try { $ps = New-Object -ComObject Photoshop.Application; Write-Output ('OK ' + $ps.Version) } catch { Write-Output ('ERR ' + $_.Exception.Message) }",
    120_000
  )
  const line = out.trim().split(/\r?\n/).pop() ?? ''
  if (code === 0 && line.startsWith('OK ')) return { ok: true, version: line.slice(3) }
  return { ok: false, error: line.replace(/^ERR /, '') || 'Photoshop was not found.' }
}

/**
 * Output file name (without extension) inside `edited/`. Usually the photo's own name, but a
 * RAW+JPEG pair like IMG_0001.CR3 / IMG_0001.JPG gets IMG_0001_CR3 / IMG_0001_JPG so the two
 * renders never overwrite each other.
 */
export async function outputName(photoPath: string): Promise<string> {
  const dir = path.dirname(photoPath)
  const stem = path.basename(photoPath, path.extname(photoPath))
  const siblings = await fs.readdir(dir).catch(() => [] as string[])
  const clash = siblings.some(
    (n) => n !== path.basename(photoPath) && isSupported(n) && path.basename(n, path.extname(n)).toLowerCase() === stem.toLowerCase()
  )
  return clash ? `${stem}_${ext(photoPath).toUpperCase()}` : stem
}

/** What a render needs besides the photo and edits. */
interface RenderTarget {
  /** Export into `outputDir` in `formats`, or a preview JPEG (see JsxJob.preview). */
  preview?: JsxJob['preview']
}

/** Prepare the Camera Raw variants and the Photoshop job for one render. */
async function prepareJob(req: ExportRequest, asShotKelvin: number | undefined, jobDir: string, target: RenderTarget): Promise<JsxJob> {
  const preview = target.preview
  // Previews keep the lens geometry (no distortion correction) so they line up pixel for pixel
  // with the image the masks were drawn on; colour and vignetting corrections still apply.
  const lens = lensSettings(req.edits.lens, !!preview || req.layers.length > 0 || (req.genLayers?.length ?? 0) > 0)
  const raw = isRaw(req.photoPath)
  const sidecarFile = raw && ext(req.photoPath) !== 'dng'
  const baked = !sidecarFile && alreadyApplied(await embeddedXmp(req.photoPath))
  const global = effectiveGlobal(req.edits)
  const baseSettings = { ...lookExtras(req.edits.crs ?? {}), ...lens, ...toCrsSettings(global, { isRaw: raw, asShotKelvin }) }
  const base = await prepareVariant(req.photoPath, path.join(jobDir, 'base'), baseSettings, baked)
  const layers: JsxLayer[] = []
  for (let i = 0; i < req.layers.length; i++) {
    const L = req.layers[i]
    const pins = L.pinIds.map((id) => req.edits.points.find((p) => p.id === id)).filter((p): p is PointEdit => !!p)
    if (!pins.length) continue
    const adj = pins.reduce((acc, p) => stackAdjustments(acc, p.adjustments), global)
    const file = await prepareVariant(req.photoPath, path.join(jobDir, `layer${i}`), { ...lookExtras(req.edits.crs ?? {}), ...lens, ...toCrsSettings(adj, { isRaw: raw, asShotKelvin }) }, baked)
    const maskFile = path.join(jobDir, `layer${i}-mask.png`)
    await fs.writeFile(maskFile, Buffer.from(L.maskPng.replace(/^data:image\/png;base64,/, ''), 'base64'))
    layers.push({ file, mask: maskFile, name: L.name })
  }
  const resultFile = path.join(jobDir, 'result.json')
  if (preview) return { base, layers, outBase: '', formats: [], resultFile, preview }

  // A virtual copy renders from the same original file, into its own "_copyN" output.
  const copyN = copyNumber(req.photoPath)
  await fs.mkdir(req.outputDir, { recursive: true })
  const lrSidecar = lrSidecarFor(req.photoPath)
  // Raw crops live in the Lightroom sidecar; DNG, JPEG and TIFF keep them inside the file.
  const settingsXml = sidecarFile ? (existsSync(lrSidecar) ? await fs.readFile(lrSidecar, 'utf8') : '') : await embeddedXmp(req.photoPath)
  const own = req.edits.geometry && !isIdentity(req.edits.geometry) ? req.edits.geometry : undefined
  const { crop, warning } = own ? {} : readCrop(settingsXml)
  return {
    base,
    crop,
    straighten: own ? { angle: own.angle, crop: own.crop } : undefined,
    warnings: warning ? [warning] : [],
    layers,
    genLayers: (req.genLayers ?? []).filter((g) => existsSync(g.file)),
    outBase: path.join(req.outputDir, (await outputName(req.photoPath)) + (copyN ? `_copy${copyN}` : '')),
    formats: req.formats,
    resultFile,
    expect: expectedApplied(baseSettings)
  }
}

async function runRender(req0: ExportRequest, asShotKelvin: number | undefined, target: RenderTarget, timeoutMs: number): Promise<ExportResult> {
  if (process.platform !== 'win32') {
    return { ok: false, files: [], log: '', error: 'Photoshop rendering needs Windows with Photoshop installed.' }
  }
  const req = { ...req0, photoPath: realPath(req0.photoPath) }
  const jobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-editor-job-'))
  try {
    const job = await prepareJob(req, asShotKelvin, jobDir, target)
    const jsxFile = path.join(jobDir, 'render.jsx')
    await fs.writeFile(jsxFile, buildJsx(job), 'utf8')
    const psPath = jsxFile.replace(/'/g, "''")
    const { out } = await runPowerShell(`$ps = New-Object -ComObject Photoshop.Application; $null = $ps.DoJavaScriptFile('${psPath}')`, timeoutMs)
    const resultText = await fs.readFile(job.resultFile, 'utf8').catch(() => '')
    if (!resultText) return { ok: false, files: [], log: out, error: 'Photoshop did not finish the render. ' + out.trim() }
    const result = JSON.parse(resultText) as { ok: boolean; files: string[]; log: string; error: string }
    return { ok: result.ok, files: result.files, log: result.log, error: result.error || undefined }
  } finally {
    fs.rm(jobDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Render one photo at full quality into `<folder>/edited/`. */
export function renderWithPhotoshop(req: ExportRequest, asShotKelvin?: number): Promise<ExportResult> {
  return runRender(req, asShotKelvin, {}, 20 * 60_000)
}

/**
 * Render exactly what the export will look like (same Camera Raw settings, same masked layers),
 * as an sRGB JPEG of `width` x `height` for the editor. Generated layers are left out: the editor
 * draws those on top itself, as the export stacks them on top.
 */
export function renderTrueColor(
  req: Omit<ExportRequest, 'outputDir' | 'formats' | 'genLayers'>,
  asShotKelvin: number | undefined,
  out: string,
  width: number,
  height: number
): Promise<ExportResult> {
  return runRender({ ...req, outputDir: '', formats: [] }, asShotKelvin, { preview: { width, height, out } }, 5 * 60_000)
}

/**
 * Camera Raw's own rendering of the photo with every slider the editor controls at zero (your
 * Lightroom profile, calibration, lens fixes and any template look kept). The editor's live
 * engine starts from this instead of the camera's embedded JPEG, so it begins from Adobe's
 * colours, as the export does.
 */
export function renderCameraRawBase(
  photoPath: string,
  look: { crs?: Record<string, string>; lens?: PhotoEdits['lens'] },
  asShotKelvin: number | undefined,
  out: string,
  width: number,
  height: number
): Promise<ExportResult> {
  const edits: PhotoEdits = { version: 1, global: { ...ZERO_ADJUSTMENTS }, points: [], updatedAt: '', crs: look.crs, lens: look.lens }
  return runRender({ photoPath, edits, layers: [], outputDir: '', formats: [] }, asShotKelvin, { preview: { width, height, out } }, 5 * 60_000)
}
