# FilmDrop

451 film-emulation presets for your phone photos. Pick a photo, swipe through film looks like a camera filter, set the strength, and save.

Open it on your phone: **https://shawntiew1110.github.io/filmdrop/**

- **iPhone (Safari):** Share › Add to Home Screen. Save opens the share sheet; choose **Save Image**.
- **Android (Chrome):** ⋮ › Add to Home screen (or Install app). Save writes the JPEG to Downloads.

Everything runs on the phone. Photos are never uploaded.

## Using it

- **Swipe** the photo left/right to change preset, or tap a thumbnail.
- **Hold** the photo to see the original; let go to see the preset again.
- **Search** (magnifier tab): type a film, brand or style, e.g. `portra 400`, `trix`, `70s`.
- **☆** keeps a preset in the Favourites tab (stored on that phone only).
- **Strength** fades the preset from 0 to 100%.
- **Save** saves the photo full size. The **stacked-photos button** applies the current look and strength to up to 50 more photos and saves them all.

## How it works

- `presets.json` is built from the Lightroom `.xmp` files in [EmulsionPresets](https://github.com/peva3/EmulsionPresets) by `tools/build-presets.mjs`.
- `renderer.js` applies a preset in one WebGL pass: white balance, exposure, B&W mix, tone, clarity/texture/dehaze, point curves, vibrance/saturation, HSL, color grading, vignette and grain.
- It is a from-scratch approximation of Lightroom, not Adobe's engine. Camera profiles, sharpening, noise reduction and calibration are not applied, so looks are close but not identical.
- Phone browsers can't open raw files (ARW, DNG…). Use JPEG; iPhone HEIC photos are converted to JPEG by Safari when picked.
- Saved photos lose their EXIF data (date, location, camera).

## Rebuild the presets

```sh
git clone --depth 1 https://github.com/peva3/EmulsionPresets.git ../EmulsionPresets
node tools/build-presets.mjs ../EmulsionPresets presets.json
```

Then bump `VERSION` in `sw.js` so installed copies pick up the change.

## Credits

Presets: [EmulsionPresets](https://github.com/peva3/EmulsionPresets) by peva3, MIT licensed. See `PRESETS-LICENSE.txt`.
