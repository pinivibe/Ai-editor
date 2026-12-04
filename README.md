# AI Photo Editor

A Windows photo editor where you click a spot on a photo, say what should change ("this sky is too bright", "warm up her face a little"), and AI applies it. It works like commenting on a Claude artifact, but for photos.

**Quality comes first.** The AI never repaints your photo. Claude reads your comment and picks Lightroom-style slider values, and Adobe Camera Raw applies them to your original file at full resolution and 16 bits, using your own Photoshop. Every AI edit stays adjustable with sliders afterwards.

## How it works

1. **Load photos:** use *Open photos*, *Open folder*, drag files or a folder onto the window, or *Connect folder* to watch a folder so new photos show up on their own. RAW files (CR2, CR3, NEF, ARW, RAF, DNG, …), JPEG, and TIFF are supported.
2. **Click and comment:** click anything on the photo. The app selects the object you clicked (Segment Anything 2.1, running locally), and you type what to change. Claude sets the sliders for that area, or for the whole photo if that's what you asked for. While you type, the selection is shown in red with Smaller / Bigger to step through the model's guesses. If your comment is about more than the click caught ("brighten the background", "the whole sky", "her, not just the jacket"), Claude widens the selection to the whole person, the background or the sky. Every selection's edge is snapped to the photo's real edges.
   - **Fixing a selection:** in the edit's panel, *Selection* has + Add / − Subtract (click a thing), Brush / Erase (with Auto mask so it stops at edges), Expand, Contract, Invert and Refine edge. Or just reply "include her hair" or "not the trees". Press **O** to show or hide the selection.
3. **Refine:** reply on the pin ("a bit less", "warmer too"), drag the sliders it set, change the feather, or toggle the edit on and off. The right panel also has global sliders.
4. **Move on:** use ← → to go through the photos. Use `\` to toggle before and after.
   You don't have to wait for the AI: comments, AI paint, Auto colour and Suggest a look keep running on their own photo while you work on others. Busy photos show a spinning **AI** badge in the filmstrip; when one finishes, a small notice appears (click **View** to jump there) and the photo shows **New** until you open it. Results always land on, and autosave to, the photo they were made for. Up to three image AI paint jobs run at once; more wait their turn.

### Copying edits between photos

Click **Copy edits ▾** in the toolbar and pick where this photo's look goes: the **next photo**, the **selected photos**, or **all photos** (all photos shown, if a filter is on). By default only the whole-photo look travels: light, colour, presence, tone curve, detail, the look/preset with its grading, and lens corrections. Local masked edits and crop can be ticked on; AI additions and removals always stay on their own photo. Your choice is remembered.

| Shortcut | Does |
| --- | --- |
| Ctrl+Shift+C / Ctrl+Shift+V | Copy this photo's edits / paste them on the selection |
| Ctrl+Alt+V | Give this photo the look of the one before it |
| Ctrl+Shift+→ | Copy to the next photo and move to it |
| Ctrl+Shift+S | Copy to the selected photos |
| Ctrl+Shift+A | Copy to every photo |

Every copy can be undone in one click (**Undo** on the message, or in the popover), and each photo can also undo it with Ctrl+Z.

### Saving and output

- **Autosave:** every change is saved the moment you make it. There's no save button.
- **Originals are never modified.** Edit history is stored in `edited/.aiedit/` next to your photos.
- **`edited` folder:** finished files are rendered into an `edited` folder next to the originals. By default this happens automatically a few seconds after you stop editing a photo (and right away when you move to another photo or close the app); there's also an *Export* button. Output is a full-resolution, max-quality JPEG. Turn on *Ask me if I also want a layered PSD* in Settings to be offered a 16-bit PSD (each point edit its own layer with an editable mask) when you click Export; automatic exports stay JPEG only. TIFF can be added in Settings too.
- **Lightroom sync (optional, on by default):** for RAW files, whole-photo edits are merged into the `.xmp` sidecar so Lightroom Classic shows them (use *Metadata → Read Metadata from Files*). Your existing Lightroom settings are kept, and the original sidecar is backed up to `edited/.aiedit/` the first time.

### Style templates

Under *Templates* in the Whole photo panel:

- **Save this look:** keeps the photo's whole-photo sliders as a named template.
- **Learn my style:** builds a template from the typical look (median of each slider) of every edited photo in the list.
- **Apply / Apply to all:** sets a template's sliders on this photo or every photo in the list. Point edits are kept, everything autosaves, and with auto-export on, the other photos are rendered into `edited` right away.
- **Share / Import:** a template saves as an `.aitemplate` file you can send to someone. *Import* reads those files and Lightroom / Camera Raw `.xmp` presets (the tone, colour and presence sliders; other preset settings are ignored).

## Setup

1. Install from the latest **Build Windows installer** run under the repository's *Actions* tab (download the `AI-Photo-Editor-Setup` artifact).
2. Open the app, go to **Settings**, and paste your Anthropic API key (it's encrypted with your Windows account).
3. In Settings, click **Test connection** under Photoshop. Photoshop needs to be installed. It will be opened in the background when rendering.
4. Recommended: in Camera Raw's workflow options, set 16 bits/channel and your preferred color space.

The segmentation model (about 50–90 MB) downloads from Hugging Face the first time you click on a photo and is cached after that. If it can't load, edits use a soft circle around your click instead.

## Development

```bash
npm install
npm run dev        # run the app with hot reload
npm test           # unit tests (XMP writer, preview math, Photoshop script)
npm run typecheck
npm run dist:win   # build the Windows installer (run on Windows)
```

Layout:

- `src/main/`: Electron main process: library and autosave (`library.ts`), Claude (`claude.ts`), Photoshop rendering (`photoshop.ts`), settings.
- `src/shared/`: the edit model, Camera Raw XMP reading and writing, and preview math.
- `src/renderer/`: React UI, on-screen preview worker, segmentation (`sam.ts`).

## Limits in this version

- The on-screen preview is a fast approximation on a 2048 px preview. The exported file is Adobe Camera Raw's real render.
- Point edits are delivered as masked layers in the PSD and JPEG. Lightroom gets the whole-photo edits only, because Lightroom doesn't accept masks from outside apps.
- PSD files can't be opened for editing, because Camera Raw doesn't process them. Use the raw, TIFF or JPEG.
- A rotated Lightroom crop isn't applied to exports (an unrotated crop is). The app shows a note when this happens.
- On RAW photos, Camera Raw needs an absolute Tint once Temperature changes, and most raw files don't record Adobe's as-shot tint. If the photo was still on "As Shot", a warmth change starts Tint from 0, so set Tint by hand if the camera's tint was far off. If you already set a custom white balance in Lightroom, your tint is kept.
