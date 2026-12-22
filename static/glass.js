// The controls stay native. Only the optical layer goes through WebGL.
import { vsSource, fsSource } from "./vendor/liquidgl-3.0.0/shaders.js";

const dock = document.querySelector("#deck");
const cover = document.querySelector("#dock-cover");
const panel = document.querySelector(".now-panel");
const darkGlass = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--lens-dark"));
const shared = document.querySelector("#shared-track");
const cookie = document.querySelector("#cookie-notice");
const toast = document.querySelector("#toast");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const coarse = matchMedia("(pointer: coarse)");
const transparency = matchMedia("(prefers-reduced-transparency: reduce), (forced-colors: active)");
const layers = new Map();
let paint, lastFrame = 0, panelRenderer;

function layer(element) {
  if (!layers.has(element)) {
    const canvas = document.createElement("canvas");
    canvas.className = "glass-layer";
    canvas.setAttribute("aria-hidden", "true");
    element.prepend(canvas);
    layers.set(element, canvas);
  }
  return layers.get(element);
}

// Use a tiny album sample for colour. Redirected covers without CORS must
// never taint the texture, so keep a separate scratch canvas for sampling.
function surface(element, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const style = getComputedStyle(element);
  const dark = darkGlass();
  ctx.fillStyle = style.getPropertyValue("--panel");
  ctx.fillRect(0, 0, width, height);
  const image = element === shared ? element.querySelector("img") : element === cookie ? null : cover;
  if (image?.naturalWidth && !image.hidden) {
    const sample = document.createElement("canvas");
    sample.width = 8;
    sample.height = 4;
    const brush = sample.getContext("2d");
    brush.drawImage(image, 0, 0, 8, 4);
    try {
      brush.getImageData(0, 0, 1, 1);
      ctx.globalAlpha = dark ? .52 : .28;
      ctx.drawImage(sample, 0, 0, width, height);
    } catch { /* Cross-origin cover. Use the theme colours below. */ }
  }
  const bloom = ctx.createLinearGradient(0, 0, width, height * .35);
  bloom.addColorStop(0, style.getPropertyValue("--a"));
  bloom.addColorStop(.26, dark ? "#513a92" : "#d8baff");
  bloom.addColorStop(.39, "transparent");
  bloom.addColorStop(.57, "transparent");
  bloom.addColorStop(.74, dark ? "#235065" : "#b5dfff");
  bloom.addColorStop(1, style.getPropertyValue("--a"));
  ctx.globalAlpha = .44;
  ctx.fillStyle = bloom;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

// liquidGL audio-player lens, with a pre-softened texture instead of
// per-frame page capture and the multi-sample frost pass.
function createLens(canvas) {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vsSource], [gl.FRAGMENT_SHADER, fsSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, "a_position");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const uniform = key => gl.getUniformLocation(program, "u_" + key);
  gl.uniform4f(uniform("bounds"), 0, 0, 1, 1);
  gl.uniform1i(uniform("specular"), 1);
  gl.uniform1f(uniform("magnify"), 2);
  gl.uniform1f(uniform("aberration"), .6);
  gl.uniform1f(uniform("bevelWidth"), .122);
  gl.uniform1f(uniform("bevelDepth"), .119);
  const refraction = uniform("refraction"), time = uniform("time");
  return (t, bass, texture) => {
    if (texture) {
      const w = canvas.width, h = canvas.height;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uniform("resolution"), w, h);
      gl.uniform2f(uniform("boxSize"), w, h);
      gl.uniform2f(uniform("textureResolution"), texture.width, texture.height);
      gl.uniform1f(uniform("radius"), parseFloat(getComputedStyle(dock).borderRadius) * w / dock.offsetWidth);
      if (darkGlass()) gl.uniform4f(uniform("tint"), .28, .26, .42, .62);
      else gl.uniform4f(uniform("tint"), 1, .97, 1, .22);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture);
    }
    gl.uniform1f(time, t / 1000);
    gl.uniform1f(refraction, .045 * (1 + bass));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
}

function refreshDock() {
  if (document.hidden || transparency.matches) return;
  const canvas = layer(dock);
  if (paint === undefined) {
    canvas.onwebglcontextlost = event => {
      event.preventDefault();
      paint = null;
    };
    canvas.onwebglcontextrestored = () => {
      paint = undefined;
      refreshDock();
    };
    paint = createLens(canvas);
  }
  if (!paint || !dock.offsetWidth) return;
  const scale = Math.min(1, 1024 / dock.offsetWidth);
  canvas.width = Math.round(dock.offsetWidth * scale);
  canvas.height = Math.round(dock.offsetHeight * scale);
  paint(performance.now(), 0, surface(dock, 128, 48));
}

export function animateDock(t, analyser, bins) {
  if (!paint || reduced.matches || transparency.matches || t - lastFrame < (coarse.matches ? 100 : 50)) return;
  lastFrame = t;
  let bass = 0;
  if (analyser) {
    analyser.getByteFrequencyData(bins);
    for (let i = 1; i <= 7; i++) bass += bins[i] / (7 * 255);
  }
  paint(t, bass);
}

// Ybouane's renderer runs once per card or notification layout, never on a timer.
async function refreshPanel(element) {
  const visible = () => !document.hidden && !transparency.matches &&
    element.clientWidth > 0 && (element === panel ? !panel.closest("#full-player")
      : element !== toast || toast.classList.contains("show"));
  if (!visible()) return;
  const [{ GlassRenderer }, { DEFAULTS, SHADOW_PAD: pad }] = await Promise.all([
    import("./vendor/ybouane-1.0.3/GlassRenderer.js"),
    import("./vendor/ybouane-1.0.3/defaults.js")
  ]);
  if (!visible()) return;
  if (panelRenderer === null) return;
  if (!panelRenderer) {
    try {
      panelRenderer = new GlassRenderer();
    } catch {
      panelRenderer = null;
      return;
    }
  }
  const renderer = panelRenderer;
  const canvas = layer(element);
  const scale = Math.min(1, 420 / Math.max(element.clientWidth, element.clientHeight));
  const w = canvas.width = Math.round(element.clientWidth * scale);
  const h = canvas.height = Math.round(element.clientHeight * scale);
  const source = surface(element, w + 2 * pad, h + 2 * pad);
  // Keep only one set of GPU buffers even with many different toast widths.
  if (renderer.width !== source.width || renderer.height !== source.height) {
    renderer.resize(source.width, source.height);
  }
  renderer.uploadAndBlur(source, 0, 0, source.width, source.height, 1);
  renderer.clear();
  renderer.renderGlassPanel({
    ...DEFAULTS,
    cornerRadius: parseFloat(getComputedStyle(element).borderRadius) * scale,
    ...(darkGlass() ? { brightness: -.26, specular: .13, tintStrength: .6, edgeHighlight: .09 }
      : { brightness: .04, specular: .24, tintStrength: .14, edgeHighlight: .18 }),
    shadowOpacity: 0
  }, w, h, 1);
  canvas.getContext("2d").drawImage(renderer.canvas, pad, pad, w, h, 0, 0, w, h);
}

function refresh(element) {
  if (element === dock) refreshDock();
  else refreshPanel(element).catch(() => { /* Keep CSS glass on unsupported GPUs. */ });
}
const sizes = new ResizeObserver(entries => entries.forEach(entry => refresh(entry.target)));
for (const el of [dock, panel, shared, toast, cookie]) sizes.observe(el);
new MutationObserver(() => refresh(toast)).observe(toast, { attributes: true, attributeFilter: ["class"] });
cover.addEventListener("load", () => { refreshDock(); refresh(panel); });
shared.querySelector("img").addEventListener("load", () => refresh(shared));
function refreshAll() { [dock, panel, shared, toast, cookie].forEach(refresh); }
new MutationObserver(refreshAll).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
transparency.addEventListener("change", refreshAll);
document.addEventListener("visibilitychange", refreshAll);
