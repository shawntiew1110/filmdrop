// Converts the EmulsionPresets Lightroom .xmp files into one compact presets.json
// that the app loads at start-up.
//
// Usage: node tools/build-presets.mjs <path to EmulsionPresets checkout> [out.json]

import { readFileSync, readdirSync, writeFileSync, statSync } from "node:fs";
import { join, basename } from "node:path";

const root = process.argv[2];
const out = process.argv[3] || new URL("../presets.json", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
if (!root) {
  console.error("usage: node tools/build-presets.mjs <EmulsionPresets dir> [out.json]");
  process.exit(2);
}

// Folder in the source repo -> tab label, in the order the tabs appear.
const CATEGORIES = [
  ["Color-Negative", "Color Neg"],
  ["Black-White", "B&W"],
  ["Slide", "Slide"],
  ["Creative", "Cinematic"],
  ["Decade", "Decade"],
  ["Alternative-Process", "Alt Process"],
  ["Photographer", "Photographers"],
  ["Genre", "Genre"],
  ["Geographic", "Places"],
  ["Seasonal", "Seasonal"],
  ["Mobile", "Social"],
  ["Video", "Video"],
  ["Utility", "Utility"],
];

// Settings the renderer understands. Everything else in the XMP is dropped.
const KEEP = new Set([
  "Exposure2012", "Contrast2012", "Highlights2012", "Shadows2012", "Whites2012", "Blacks2012",
  "Clarity2012", "Texture", "Dehaze", "Vibrance", "Saturation",
  "Temperature", "Tint",
  "GrainAmount", "GrainSize", "GrainRoughness",
  "PostCropVignetteAmount", "PostCropVignetteMidpoint", "PostCropVignetteFeather",
  "PostCropVignetteRoundness", "VignetteAmount",
  "ParametricShadows", "ParametricDarks", "ParametricLights", "ParametricHighlights",
  "ParametricShadowSplit", "ParametricMidtoneSplit", "ParametricHighlightSplit",
  "ColorGradeShadowHue", "ColorGradeShadowSat", "ColorGradeShadowLum",
  "ColorGradeMidtoneHue", "ColorGradeMidtoneSat", "ColorGradeMidtoneLum",
  "ColorGradeHighlightHue", "ColorGradeHighlightSat", "ColorGradeHighlightLum",
  "ColorGradeGlobalHue", "ColorGradeGlobalSat", "ColorGradeGlobalLum",
  "ColorGradeBlending", "ColorGradeBalance",
]);
const BANDS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"];
for (const b of BANDS) {
  for (const k of ["HueAdjustment", "SaturationAdjustment", "LuminanceAdjustment", "GrayMixer"]) KEEP.add(k + b);
}

function mainAttributes(xml) {
  // The preset's own settings sit on the first rdf:Description, the one that carries crs:PresetType.
  const m = xml.match(/<rdf:Description\b[^>]*crs:PresetType="[^"]*"[^>]*>/);
  if (!m) throw new Error("no preset description");
  const attrs = {};
  for (const a of m[0].matchAll(/crs:([A-Za-z0-9]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
  return attrs;
}

function curve(xml, tag) {
  const m = xml.match(new RegExp(`<crs:${tag}>\\s*<rdf:Seq>([\\s\\S]*?)</rdf:Seq>`));
  if (!m) return null;
  const pts = [...m[1].matchAll(/<rdf:li>\s*(\d+)\s*,\s*(\d+)\s*<\/rdf:li>/g)].map((p) => [+p[1], +p[2]]);
  const identity = pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 255 && pts[1][1] === 255;
  return pts.length >= 2 && !identity ? pts : null;
}

function lookName(xml) {
  const m = xml.match(/<crs:Look>\s*<rdf:Description\b[^>]*crs:Name="([^"]*)"/);
  return m ? m[1] : "";
}

const presets = [];
const cats = [];
CATEGORIES.forEach(([folder, label], ci) => {
  const dir = join(root, "Presets", folder);
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".xmp")).sort((a, b) => a.localeCompare(b));
  cats.push({ id: folder, label, count: files.length });
  for (const f of files) {
    const xml = readFileSync(join(dir, f), "utf8");
    const attrs = mainAttributes(xml);
    const s = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (!KEEP.has(k)) continue;
      const n = parseFloat(v);
      if (!Number.isFinite(n)) continue;
      if (n === 0 && !k.startsWith("Parametric")) continue;
      s[k] = n;
    }
    // Absolute Kelvin only means something with a custom white balance.
    if (attrs.WhiteBalance !== "Custom") { delete s.Temperature; delete s.Tint; }
    const p = { n: attrs.Name || basename(f, ".xmp"), c: ci, s };
    const look = lookName(xml);
    if (attrs.ConvertToGrayscale === "True" || attrs.Treatment === "Monochrome" || look === "Adobe Monochrome") p.m = 1;
    if (look === "Adobe Vivid") p.v = 1;
    const cv = {};
    for (const [tag, key] of [["ToneCurvePV2012", "m"], ["ToneCurvePV2012Red", "r"], ["ToneCurvePV2012Green", "g"], ["ToneCurvePV2012Blue", "b"]]) {
      const c = curve(xml, tag);
      if (c) cv[key] = c;
    }
    if (Object.keys(cv).length) p.k = cv;
    presets.push(p);
  }
});

const total = cats.reduce((a, c) => a + c.count, 0);
writeFileSync(out, JSON.stringify({ source: "https://github.com/peva3/EmulsionPresets", license: "MIT", categories: cats, presets }));
console.log(`wrote ${presets.length} presets (${total} files) in ${cats.length} categories -> ${out} (${statSync(out).size} bytes)`);
