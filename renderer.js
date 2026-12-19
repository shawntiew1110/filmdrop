// FilmDrop renderer: applies a converted Lightroom preset to an image in one WebGL pass.
// This is an approximation of Lightroom's develop pipeline, written from scratch:
// white balance, exposure, B&W mix, tone (contrast/highlights/shadows/whites/blacks),
// clarity/texture/dehaze, point curves, vibrance/saturation, HSL, color grading,
// post-crop vignette and film grain, then blended with the original by Strength.

const BANDS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"];
// Band centre hues in degrees, and the distance to the neighbouring centres on each side.
const BAND_CENTER = [0, 30, 60, 120, 180, 240, 270, 300];
const BAND_LEFT = [60, 30, 30, 60, 60, 60, 30, 30];
const BAND_RIGHT = [30, 30, 60, 60, 60, 30, 30, 60];

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
uniform float uFlipY;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5 * uFlipY);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

function bandWeightLines() {
  // GLSL ES 1.0 has no constant arrays, so the eight hue bands are unrolled here.
  return BANDS.map((_, i) =>
    `w = bw(h, ${BAND_CENTER[i].toFixed(1)}, ${BAND_LEFT[i].toFixed(1)}, ${BAND_RIGHT[i].toFixed(1)}); ` +
    `dH += w * uHslH[${i}]; dS += w * uHslS[${i}]; dL += w * uHslL[${i}]; gm += w * uGray[${i}];`
  ).join("\n    ");
}

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uImage;
uniform sampler2D uBlurWide;   // heavily blurred copy, for clarity and dehaze
uniform sampler2D uBlurNarrow; // lightly blurred copy, for texture
uniform sampler2D uLut;        // 256x1 point curves, one per channel
uniform vec3 uWB;              // white-balance channel gains
uniform float uExposure;       // linear multiplier
uniform float uHeadroom;       // brightest value after exposure, in display space
uniform vec4 uTone;            // contrast, highlights, shadows, whites
uniform float uBlacks;
uniform vec3 uLocal;           // clarity, texture, dehaze
uniform vec2 uSat;             // vibrance, saturation
uniform float uHslH[8];
uniform float uHslS[8];
uniform float uHslL[8];
uniform float uGray[8];
uniform float uMono;
uniform vec4 uGradeSh;         // rgb tint, lum
uniform vec4 uGradeMid;
uniform vec4 uGradeHi;
uniform vec4 uGradeGlobal;
uniform vec2 uGradeShape;      // blending, balance
uniform vec4 uVig;             // amount, midpoint, feather, roundness
uniform vec3 uGrain;           // amount, size, roughness
uniform vec2 uRes;             // output size in pixels
uniform float uStrength;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 toLinear(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 toGamma(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-6)), d / (q.x + 1e-6), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}

// Weight of a hue (degrees) in a band centred on c, fading to zero at the neighbouring centres.
float bw(float h, float c, float lw, float rw) {
  float d = h - c;
  if (d > 180.0) d -= 360.0;
  if (d < -180.0) d += 360.0;
  return d < 0.0 ? max(0.0, 1.0 + d / lw) : max(0.0, 1.0 - d / rw);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float tone(float L, float Lw, float Ln) {
  float contrast = uTone.x, highlights = uTone.y, shadows = uTone.z, whites = uTone.w;
  // Positive exposure pushes values past white; roll them back under 1 with a soft shoulder
  // (extended Reinhard: the brightest possible value lands exactly on white).
  if (uHeadroom > 1.0 && L > 0.6) {
    float k = 0.6;
    float x = (L - k) / (1.0 - k);
    float xm = (uHeadroom - k) / (1.0 - k);
    L = k + (1.0 - k) * x * (1.0 + x / (xm * xm)) / (1.0 + x);
  }
  L = max(L, 0.0);
  L += shadows * 0.9 * L * (1.0 - L) * (1.0 - L);
  L += highlights * 1.0 * L * L * (1.0 - L);
  L += whites * 0.22 * L * L * L;
  L += uBlacks * 0.15 * (1.0 - L) * (1.0 - L) * (1.0 - L);
  float k = 2.0 * L - 1.0;
  L += contrast * 0.4 * (L - 0.5) * (1.0 - k * k);
  // Local contrast: push each pixel away from its blurred neighbourhood, mostly in the midtones.
  float mid = 1.0 - pow(abs(2.0 * clamp(L, 0.0, 1.0) - 1.0), 2.0);
  L += uLocal.x * 0.45 * (L - Lw) * mid;
  L += uLocal.y * 0.6 * (L - Ln);
  // Dehaze: remove (or add) a veil derived from the local floor of the image.
  float dz = uLocal.z;
  if (dz > 0.0) {
    float veil = 0.08 * dz * clamp(Lw * 1.2, 0.0, 1.0);
    L = (L - veil) / max(1.0 - veil, 0.2);
  } else {
    L = mix(L, 0.62 + 0.3 * L, -dz * 0.35);
  }
  return L;
}

void main() {
  vec3 orig = texture2D(uImage, vUv).rgb;
  vec3 c = toLinear(orig);
  c *= uWB * uExposure;
  c = toGamma(c);

  vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
  float h = hsv.x * 360.0;
  float w, dH = 0.0, dS = 0.0, dL = 0.0, gm = 0.0;
  {
    ${bandWeightLines()}
  }

  float L = dot(c, LUMA);
  if (uMono > 0.5) {
    // Black & white mix: each hue band brightens or darkens its own colours.
    L = clamp(L * (1.0 + gm * 0.6 * hsv.y), 0.0, 1.2);
    c = vec3(L);
  }

  float Lw = dot(texture2D(uBlurWide, vUv).rgb, LUMA);
  float Ln = dot(texture2D(uBlurNarrow, vUv).rgb, LUMA);
  float Lt = tone(L, Lw, Ln);
  c *= Lt / max(L, 1e-4);
  if (L < 1e-4) c = vec3(Lt);
  // Keep hue when a channel clips: pull it towards the target luminance instead.
  float mx = max(c.r, max(c.g, c.b));
  if (mx > 1.0) c = mix(vec3(clamp(Lt, 0.0, 1.0)), c, (1.0 - clamp(Lt, 0.0, 1.0)) / max(mx - clamp(Lt, 0.0, 1.0), 1e-4));

  c = clamp(c, 0.0, 1.0);
  c = vec3(texture2D(uLut, vec2(c.r * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).r,
           texture2D(uLut, vec2(c.g * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).g,
           texture2D(uLut, vec2(c.b * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).b);

  if (uMono < 0.5) {
    float l = dot(c, LUMA);
    float s = rgb2hsv(c).y;
    float f = 1.0 + uSat.y + uSat.x * (1.0 - s) * 0.9;
    c = mix(vec3(l), c, max(f, 0.0));
    c = clamp(c, 0.0, 1.0);
    vec3 q = rgb2hsv(c);
    q.x = fract(q.x + dH * 30.0 / 360.0 + 1.0);
    q.y = clamp(q.y * (1.0 + dS), 0.0, 1.0);
    q.z = clamp(q.z * (1.0 + dL * 0.45 * q.y), 0.0, 1.0);
    c = hsv2rgb(q);
  }

  // Color grading: shadows, midtones and highlights each get a tint and a lift.
  float Y = clamp(dot(c, LUMA) - uGradeShape.y * 0.2, 0.0, 1.0);
  float wid = 0.25 + 0.5 * uGradeShape.x;
  float sw = 1.0 - smoothstep(0.0, wid, Y);
  float hw = smoothstep(1.0 - wid, 1.0, Y);
  float mw = max(0.0, 1.0 - sw - hw);
  c += uGradeSh.rgb * sw + uGradeMid.rgb * mw + uGradeHi.rgb * hw + uGradeGlobal.rgb;
  c += vec3(uGradeSh.a * sw + uGradeMid.a * mw + uGradeHi.a * hw + uGradeGlobal.a) * 0.25;
  c = clamp(c, 0.0, 1.0);

  // Post-crop vignette.
  if (uVig.x != 0.0) {
    vec2 p = vUv * 2.0 - 1.0;
    float aspect = uRes.x / uRes.y;
    float r = uVig.w;
    if (aspect > 1.0) p.x *= mix(1.0, aspect, max(r, 0.0)); else p.y *= mix(1.0, 1.0 / aspect, max(r, 0.0));
    float e = mix(2.0, 4.0, max(-r, 0.0));
    float d = pow(pow(abs(p.x), e) + pow(abs(p.y), e), 1.0 / e);
    float start = 1.25 - uVig.y * 0.9;
    float v = smoothstep(start, start + 0.15 + uVig.z * 0.9, d);
    if (uVig.x < 0.0) c *= 1.0 + uVig.x * v * 0.95;
    else c = mix(c, vec3(1.0), uVig.x * v * 0.85);
  }

  // Film grain, sized relative to the output so preview and export match.
  if (uGrain.x > 0.0) {
    vec2 px = vUv * uRes;
    float cell = max(0.6, (0.4 + uGrain.y * 3.2) * max(uRes.x, uRes.y) / 6000.0);
    float smooth_ = valueNoise(px / cell);
    float rough = hash12(floor(px / cell * 1.7) + 17.0);
    float n = mix(smooth_, rough, uGrain.z) - 0.5;
    float l = dot(c, LUMA);
    float mask = 0.35 + 2.6 * l * (1.0 - l);
    c += n * uGrain.x * 0.32 * mask;
  }

  c = clamp(c, 0.0, 1.0);
  gl_FragColor = vec4(mix(orig, c, uStrength), 1.0);
}`;

const n100 = (s, k, def = 0) => (s[k] ?? def) / 100;

function hueRgb(hueDeg) {
  const h = (((hueDeg % 360) + 360) % 360) / 60;
  const x = 1 - Math.abs((h % 2) - 1);
  const [r, g, b] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [r - l, g - l, b - l];
}

function grade(s, zone) {
  const sat = n100(s, `ColorGrade${zone}Sat`);
  const t = hueRgb(s[`ColorGrade${zone}Hue`] ?? 0).map((v) => v * sat * 0.5);
  return [t[0], t[1], t[2], n100(s, `ColorGrade${zone}Lum`)];
}

// Monotone cubic interpolation through Lightroom curve points (0-255 in, 0-255 out).
function curveTable(points) {
  const t = new Float32Array(256);
  if (!points) { for (let i = 0; i < 256; i++) t[i] = i / 255; return t; }
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(xs[i + 1] - xs[i], 1e-6));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    const r = a * a + b * b;
    if (r > 9) { const k = 3 / Math.sqrt(r); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
  }
  for (let x = 0; x < 256; x++) {
    let y;
    if (x <= xs[0]) y = ys[0];
    else if (x >= xs[n - 1]) y = ys[n - 1];
    else {
      let i = 0;
      while (x > xs[i + 1]) i++;
      const hh = xs[i + 1] - xs[i], tt = (x - xs[i]) / hh;
      const t2 = tt * tt, t3 = t2 * tt;
      y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + tt) * hh * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hh * m[i + 1];
    }
    t[x] = Math.min(1, Math.max(0, y / 255));
  }
  return t;
}

// Lightroom's parametric curve: four region sliders around three split points.
function applyParametric(table, s) {
  const keys = ["ParametricShadows", "ParametricDarks", "ParametricLights", "ParametricHighlights"];
  if (!keys.some((k) => s[k])) return;
  const s1 = (s.ParametricShadowSplit ?? 25) / 100, s2 = (s.ParametricMidtoneSplit ?? 50) / 100, s3 = (s.ParametricHighlightSplit ?? 75) / 100;
  const centers = [s1 / 2, (s1 + s2) / 2, (s2 + s3) / 2, (s3 + 1) / 2];
  const widths = [s1, s2 - s1, s3 - s2, 1 - s3].map((w) => Math.max(w, 0.05));
  for (let i = 0; i < 256; i++) {
    let v = table[i];
    keys.forEach((k, j) => {
      const amt = (s[k] ?? 0) / 100;
      const dist = (v - centers[j]) / (widths[j] * 1.2);
      v += amt * 0.12 * Math.exp(-dist * dist);
    });
    table[i] = Math.min(1, Math.max(0, v));
  }
}

export function compilePreset(p) {
  const s = p?.s ?? {};
  // White balance: presets give an absolute Kelvin value; treat 5500 K as the photo's own balance.
  let warm = 0, tint = 0;
  if (s.Temperature) warm = Math.max(-1, Math.min(1, (s.Temperature - 5500) / 3000));
  if (s.Tint) tint = Math.max(-1, Math.min(1, s.Tint / 150));
  let wb = [1 + 0.22 * warm + 0.05 * tint, 1 - 0.1 * tint, 1 - 0.22 * warm + 0.05 * tint];
  const wl = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
  wb = wb.map((v) => v / wl);

  const vivid = p?.v ? 1 : 0;
  const lut = new Uint8Array(256 * 4);
  const master = curveTable(p?.k?.m);
  applyParametric(master, s);
  const chans = [curveTable(p?.k?.r), curveTable(p?.k?.g), curveTable(p?.k?.b)];
  for (let i = 0; i < 256; i++) {
    const mv = master[i];
    for (let c = 0; c < 3; c++) {
      const idx = Math.round(mv * 255);
      lut[i * 4 + c] = Math.round(chans[c][idx] * 255);
    }
    lut[i * 4 + 3] = 255;
  }

  return {
    lut,
    uWB: wb,
    uExposure: Math.pow(2, s.Exposure2012 ?? 0),
    uHeadroom: Math.pow(2, Math.max(0, s.Exposure2012 ?? 0) / 2.2) * Math.max(...wb) ** (1 / 2.2),
    uTone: [n100(s, "Contrast2012") + vivid * 0.1, n100(s, "Highlights2012"), n100(s, "Shadows2012"), n100(s, "Whites2012")],
    uBlacks: n100(s, "Blacks2012"),
    uLocal: [n100(s, "Clarity2012"), n100(s, "Texture"), n100(s, "Dehaze")],
    uSat: [n100(s, "Vibrance"), n100(s, "Saturation") + vivid * 0.15],
    uHslH: BANDS.map((b) => n100(s, "HueAdjustment" + b)),
    uHslS: BANDS.map((b) => n100(s, "SaturationAdjustment" + b)),
    uHslL: BANDS.map((b) => n100(s, "LuminanceAdjustment" + b)),
    uGray: BANDS.map((b) => n100(s, "GrayMixer" + b)),
    uMono: p?.m ? 1 : 0,
    uGradeSh: grade(s, "Shadow"),
    uGradeMid: grade(s, "Midtone"),
    uGradeHi: grade(s, "Highlight"),
    uGradeGlobal: grade(s, "Global"),
    uGradeShape: [n100(s, "ColorGradeBlending", 50), n100(s, "ColorGradeBalance")],
    uVig: [
      n100(s, "PostCropVignetteAmount") || n100(s, "VignetteAmount"),
      n100(s, "PostCropVignetteMidpoint", 50),
      n100(s, "PostCropVignetteFeather", 50),
      n100(s, "PostCropVignetteRoundness"),
    ],
    uGrain: [n100(s, "GrainAmount"), n100(s, "GrainSize", 25), n100(s, "GrainRoughness", 50)],
  };
}

export const IDENTITY = compilePreset(null);

function downscale(src, longEdge) {
  const w0 = src.width, h0 = src.height;
  const k = Math.min(1, longEdge / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * k));
  c.height = Math.max(1, Math.round(h0 * k));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  // Halve in steps so small blur copies average many pixels instead of skipping them.
  let cur = src, cw = w0, ch = h0;
  while (cw / 2 > c.width && ch / 2 > c.height) {
    const t = document.createElement("canvas");
    t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
    t.getContext("2d").drawImage(cur, 0, 0, t.width, t.height);
    cur = t; cw = t.width; ch = t.height;
  }
  ctx.drawImage(cur, 0, 0, c.width, c.height);
  return c;
}

export class Renderer {
  constructor(canvas, { preserve = false } = {}) {
    this.canvas = canvas;
    const opts = { premultipliedAlpha: false, preserveDrawingBuffer: preserve, antialias: false, alpha: false };
    const gl = canvas.getContext("webgl", opts) || canvas.getContext("experimental-webgl", opts);
    if (!gl) throw new Error("WebGL is not available on this device");
    this.gl = gl;
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    this.prog = prog;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.loc = {};
    this.tex = { image: this.makeTex(0), wide: this.makeTex(1), narrow: this.makeTex(2), lut: this.makeTex(3) };
    gl.uniform1i(this.u("uImage"), 0);
    gl.uniform1i(this.u("uBlurWide"), 1);
    gl.uniform1i(this.u("uBlurNarrow"), 2);
    gl.uniform1i(this.u("uLut"), 3);
    gl.uniform1f(this.u("uFlipY"), 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  u(name) {
    if (!(name in this.loc)) this.loc[name] = this.gl.getUniformLocation(this.prog, name);
    return this.loc[name];
  }

  makeTex(unit) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  upload(unit, tex, source) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
  }

  // source: an image, bitmap or canvas. Its long edge is cut to maxEdge (and to the GPU's limit).
  setSource(source, maxEdge) {
    const edge = Math.min(maxEdge, this.maxTexture);
    const img = Math.max(source.width, source.height) > edge ? downscale(source, edge) : source;
    this.width = img.width;
    this.height = img.height;
    this.upload(0, this.tex.image, img);
    this.upload(1, this.tex.wide, downscale(img, 40));
    this.upload(2, this.tex.narrow, downscale(img, Math.max(64, Math.round(Math.max(img.width, img.height) / 10))));
  }

  // Use blur maps made from a larger copy of the same photo, so tiny thumbnails match the main view.
  setBlurSources(wide, narrow) {
    this.upload(1, this.tex.wide, wide);
    this.upload(2, this.tex.narrow, narrow);
  }

  render(compiled, strength = 1, outW = this.width, outH = this.height) {
    const gl = this.gl;
    if (this.canvas.width !== outW || this.canvas.height !== outH) {
      this.canvas.width = outW;
      this.canvas.height = outH;
    }
    gl.viewport(0, 0, outW, outH);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.lut);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, compiled.lut);
    for (const [k, v] of Object.entries(compiled)) {
      if (k === "lut") continue;
      const loc = this.u(k);
      if (loc === null) continue;
      if (typeof v === "number") gl.uniform1f(loc, v);
      else if (v.length === 8) gl.uniform1fv(loc, v);
      else if (v.length === 2) gl.uniform2fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
    }
    gl.uniform2f(this.u("uRes"), outW, outH);
    gl.uniform1f(this.u("uStrength"), strength);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export { downscale };
