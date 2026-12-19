# FilmDrop

451 film-emulation presets for your phone photos. Pick a photo, swipe through film looks like a camera filter, set the strength, and save.

Open it on your phone: **https://shawntiew1110.github.io/filmdrop/**

- **iPhone (Safari):** Share › Add to Home Screen. Save opens the share sheet; choose **Save Image**.
- **Android (Chrome):** ⋮ › Add to Home screen (or Install app). Save writes the JPEG to Downloads.

Everything runs on the phone. Photos are never uploaded.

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
