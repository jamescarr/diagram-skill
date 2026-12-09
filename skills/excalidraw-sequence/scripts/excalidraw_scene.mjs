// Excalidraw scene primitives shared by the skills in https://github.com/jamescarr/diagram-skill:
// element emitters, text sizing, geometry, the preview SVG, the PNG export and the CLI scaffolding.
// Every skill carries a byte-identical copy (tests/shared_scripts.test.mjs fails on drift): edit the
// copy in skills/excalidraw-architecture/scripts/, then copy it over the others.
//
// Node >= 22, no dependencies.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE = "https://github.com/jamescarr/diagram-skill";

export const INK = "#1e1e1e";
export const MUTED = "#5c5f66";
export const GREY = "#868e96";
export const WHITE = "#ffffff";
export const FRAME_STROKE = "#bbb";
export const TRANSPARENT = "transparent";

export const FONTS = Object.freeze({ excalifont: 5, helvetica: 2, cascadia: 3 });

export const FRAME_NAME_H = 20;

/** The spec is invalid; `errors` holds one message per problem. */
export class SpecError extends Error {
  constructor(errors) {
    super(errors.join("\n"));
    this.name = "SpecError";
    this.errors = [...errors];
  }
}

/** The PNG export failed; the scene was already written. */
class ExportError extends Error {
  constructor(message) {
    super(message);
    this.name = "ExportError";
  }
}

// --------------------------------------------------------------------------- small helpers

export const has = (obj, key) => Object.hasOwn(obj, key);
export const get = (obj, key, fallback = null) => (has(obj, key) ? obj[key] : fallback);
export const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const isInt = (v) => Number.isInteger(v);
export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
export const last = (xs) => xs[xs.length - 1];

/** Length in code points, so a label's width does not depend on UTF-16 surrogate pairs. */
export const cpLen = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

/** Lexicographic comparison of equal-length arrays of numbers or strings. */
export function cmpTuple(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

/** A Map whose missing keys read as `fallback()`, stored on first read. */
export class DefaultMap extends Map {
  constructor(fallback) {
    super();
    this.fallback = fallback;
  }
  get(key) {
    if (!super.has(key)) super.set(key, this.fallback());
    return super.get(key);
  }
}

/** A value as error messages have always spelled it: None for null, True/False, containers in brackets. */
export function show(v) {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") return v;
  return repr(v);
}

function repr(v) {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") {
    const q = v.includes("'") && !v.includes('"') ? '"' : "'";
    let out = q;
    for (const ch of v) {
      if (ch === q || ch === "\\") out += `\\${ch}`;
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (ch < " " || ch === "\x7f") out += `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
      else out += ch;
    }
    return out + q;
  }
  if (Array.isArray(v)) return `[${v.map(repr).join(", ")}]`;
  return `{${Object.entries(v)
    .map(([k, x]) => `${repr(k)}: ${repr(x)}`)
    .join(", ")}}`;
}

/** [mantissa, exponent] with x === mantissa * 2 ** exponent exactly, for a finite x >= 0. */
function decompose(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const e = (hi >>> 20) & 0x7ff;
  const m = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  return e === 0 ? [m, -1074] : [m | (1n << 52n), e - 1075];
}

/** `v` to `digits` decimals from its exact binary value, ties to even (toFixed rounds ties up). */
export function fixed(v, digits) {
  const neg = v < 0 || Object.is(v, -0);
  const [m, e] = decompose(Math.abs(v));
  let num = m * 10n ** BigInt(digits);
  let den = 1n;
  if (e >= 0) num <<= BigInt(e);
  else den <<= BigInt(-e);
  let q = num / den;
  const r2 = (num % den) * 2n;
  if (r2 > den || (r2 === den && q % 2n === 1n)) q += 1n;
  const s = q.toString().padStart(digits + 1, "0");
  return (neg ? "-" : "") + (digits ? `${s.slice(0, -digits)}.${s.slice(-digits)}` : s);
}

/** CRC-32 (zlib's polynomial) of a string's UTF-8 bytes: element seeds stay stable across builds. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(s) {
  let c = 0xffffffff;
  for (const b of Buffer.from(s, "utf8")) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Words of `text` packed into lines of at most `width` code points; a longer word gets a line of its own. */
function wrapParagraph(text, width) {
  let expanded = "";
  let col = 0;
  for (const ch of text) {
    if (ch === "\t") {
      const n = 8 - (col % 8);
      expanded += " ".repeat(n);
      col += n;
    } else {
      expanded += ch;
      col = ch === "\r" ? 0 : col + 1;
    }
  }
  const chunks = expanded
    .replace(/[\t\n\x0b\x0c\r]/g, " ")
    .split(/( +)/)
    .filter((c) => c)
    .reverse();
  const blank = (c) => c.trim() === "";
  const lines = [];
  while (chunks.length) {
    const cur = [];
    let len = 0;
    if (blank(last(chunks)) && lines.length) chunks.pop();
    while (chunks.length && len + cpLen(last(chunks)) <= width) {
      len += cpLen(last(chunks));
      cur.push(chunks.pop());
    }
    if (chunks.length && cpLen(last(chunks)) > width && !cur.length) cur.push(chunks.pop());
    if (cur.length && blank(last(cur))) cur.pop();
    if (cur.length) lines.push(cur.join(""));
  }
  return lines;
}

// --------------------------------------------------------------------------- spec loading

export function loadSpec(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new SpecError([`${file}: ${STRERROR[err.code] ?? err.message}`]);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SpecError([`${file}: invalid JSON: ${err.message}`]);
  }
}

const STRERROR = {
  ENOENT: "No such file or directory",
  EACCES: "Permission denied",
  EISDIR: "Is a directory",
  ENOTDIR: "Not a directory",
};

// --------------------------------------------------------------------------- element emitters

const seedOf = (eid) => crc32(eid) & 0x7fffffff || 1;

export function el(eid, type, x, y, w, h, opts = {}) {
  const {
    stroke = INK,
    bg = TRANSPARENT,
    sw = 1,
    ss = "solid",
    rough = 0,
    roundness = null,
    groups = [],
    link = null,
    extra = {},
  } = opts;
  const seed = seedOf(eid);
  return {
    id: eid,
    type,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    strokeColor: stroke,
    backgroundColor: bg,
    fillStyle: "solid",
    strokeWidth: sw,
    strokeStyle: ss,
    roughness: rough,
    opacity: 100,
    groupIds: [...groups],
    frameId: null,
    index: null,
    roundness,
    seed,
    version: 1,
    versionNonce: seed,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link,
    locked: false,
    ...extra,
  };
}

export function textSize(lines, size, font) {
  const factor = font === 3 ? 0.62 : 0.6;
  const width = Math.max(0, ...lines.map(cpLen)) * size * factor;
  return [Math.ceil(width), Math.ceil(lines.length * size * 1.25)];
}

export function wrap(text, width) {
  const lines = [];
  for (const para of text.split("\n")) {
    const w = wrapParagraph(para, width);
    lines.push(...(w.length ? w : [""]));
  }
  return lines;
}

export function text(eid, lines, x, y, size, font, opts = {}) {
  const { align = "center", valign = "top", container = null, color = INK, groups = [] } = opts;
  const [w, h] = textSize(lines, size, font);
  const s = lines.join("\n");
  return el(eid, "text", x, y, w, h, {
    stroke: color,
    groups,
    extra: {
      text: s,
      fontSize: size,
      fontFamily: font,
      textAlign: align,
      verticalAlign: valign,
      containerId: container,
      originalText: s,
      autoResize: true,
      lineHeight: 1.25,
    },
  });
}

export function centredText(eid, lines, cx, y, size, font, opts = {}) {
  const [w] = textSize(lines, size, font);
  return text(eid, lines, cx - w / 2, y, size, font, opts);
}

/** Text inside a container: emitted right after it, linked both ways. */
export function boundText(box, eid, lines, size, font, groups, { align = "center", valign = "middle" } = {}) {
  const [w, h] = textSize(lines, size, font);
  const x = align === "center" ? box.x + box.width / 2 - w / 2 : box.x + 5;
  const y = valign === "middle" ? box.y + box.height / 2 - h / 2 : box.y + 5;
  box.boundElements.push({ type: "text", id: eid });
  return text(eid, lines, x, y, size, font, { align, valign, container: box.id, groups });
}

export function linear(eid, type, pts, opts = {}) {
  const {
    stroke = INK,
    bg = TRANSPARENT,
    sw = 1,
    ss = "solid",
    rough = 0,
    start = null,
    end = null,
    groups = [],
    polygon = false,
    startBinding = null,
    endBinding = null,
  } = opts;
  const [x0, y0] = pts[0];
  const rel = pts.map(([px, py]) => [px - x0, py - y0]);
  const xs = rel.map((p) => p[0]);
  const ys = rel.map((p) => p[1]);
  const extra = { points: rel, startBinding, endBinding, startArrowhead: start, endArrowhead: end };
  if (type === "arrow") extra.elbowed = false;
  else extra.polygon = polygon;
  const w = Math.max(...xs) - Math.min(...xs);
  const h = Math.max(...ys) - Math.min(...ys);
  return el(eid, type, x0, y0, w, h, { stroke, bg, sw, ss, rough, groups, extra });
}

// --------------------------------------------------------------------------- geometry helpers

export function bbox(e) {
  if (has(e, "points")) {
    const xs = e.points.map((p) => e.x + p[0]);
    const ys = e.points.map((p) => e.y + p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [e.x, e.y, e.x + e.width, e.y + e.height];
}

export function union(boxes) {
  return [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
}

export const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
export const expand = (r, d) => [r[0] - d, r[1] - d, r[2] + d, r[3] + d];

/** Liang-Barsky: does segment p-q intersect rectangle r? */
export function segmentHits(p, q, r) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  let t0 = 0;
  let t1 = 1;
  for (const [pp, qq] of [
    [-dx, p[0] - r[0]],
    [dx, r[2] - p[0]],
    [-dy, p[1] - r[1]],
    [dy, r[3] - p[1]],
  ]) {
    if (pp === 0) {
      if (qq < 0) return false;
      continue;
    }
    const t = qq / pp;
    if (pp < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** Liang-Barsky: does segment p-q enter the open rectangle r? A line that only grazes an edge of r does not. */
export function segmentEnters(p, q, r) {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  let t0 = 0;
  let t1 = 1;
  for (const [pp, qq] of [
    [-dx, p[0] - r[0]],
    [dx, r[2] - p[0]],
    [-dy, p[1] - r[1]],
    [dy, r[3] - p[1]],
  ]) {
    if (pp === 0) {
      if (qq <= 0) return false;
    } else if (pp < 0) t0 = Math.max(t0, qq / pp);
    else t1 = Math.min(t1, qq / pp);
  }
  return t0 < t1;
}

export function shift(els, dx, dy) {
  for (const e of els) {
    e.x += dx;
    e.y += dy;
  }
}

export const round = (v) => Math.floor(v + 0.5);

/** Integer coordinates everywhere; linear sizes recomputed from rounded points. */
export function finalize(els) {
  for (const e of els) {
    e.x = round(e.x);
    e.y = round(e.y);
    if (has(e, "points")) {
      const pts = e.points.map(([px, py]) => [round(px), round(py)]);
      e.points = pts;
      e.width = Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]));
      e.height = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
    } else {
      e.width = round(e.width);
      e.height = round(e.height);
    }
  }
}

/** Scale elements about the origin; text keeps its centre and gets a font size of at least 9. */
export function scale(els, s) {
  for (const e of els) {
    e.x *= s;
    e.y *= s;
    e.width *= s;
    e.height *= s;
    if (has(e, "points")) e.points = e.points.map(([px, py]) => [px * s, py * s]);
    if (e.type === "text") {
      const cx = e.x + e.width / 2;
      const cy = e.y + e.height / 2;
      const size = Math.max(9, Math.floor(e.fontSize * s));
      const [w, h] = textSize(e.text.split("\n"), size, e.fontFamily);
      if (e.textAlign !== "left") e.x = cx - w / 2;
      e.y = cy - h / 2;
      e.fontSize = size;
      e.width = w;
      e.height = h;
    }
  }
}

// --------------------------------------------------------------------------- preview SVG

const SVG_FONTS = {
  5: "Virgil, 'Segoe Print', 'Comic Sans MS', cursive",
  1: "Virgil, 'Segoe Print', 'Comic Sans MS', cursive",
  2: "Helvetica, Arial, sans-serif",
  3: "'Cascadia Code', Menlo, monospace",
};

/** A coordinate for the SVG: integers as is, otherwise at most two decimals. */
function n(v) {
  if (Number.isInteger(v)) return String(v);
  return fixed(v, 2).replace(/0+$/, "").replace(/\.$/, "");
}

const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function paint(e, fill = true) {
  const attrs = [`stroke="${e.strokeColor}"`, `stroke-width="${n(e.strokeWidth)}"`];
  const dash = { dashed: "8 6", dotted: "2 4" }[e.strokeStyle];
  if (dash) attrs.push(`stroke-dasharray="${dash}"`);
  const bg = e.backgroundColor ?? TRANSPARENT;
  attrs.push(`fill="${fill && bg !== TRANSPARENT ? bg : "none"}"`);
  if ((e.opacity ?? 100) !== 100) attrs.push(`opacity="${n(e.opacity / 100)}"`);
  return attrs.join(" ");
}

function svgHeads(e, pts) {
  const out = [];
  const color = e.strokeColor;
  const sw = n(e.strokeWidth);
  for (const [head, tip, prev] of [
    [e.startArrowhead, pts[0], pts[1]],
    [e.endArrowhead, last(pts), pts[pts.length - 2]],
  ]) {
    if (!head) continue;
    const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
    if (head === "circle" || head === "dot") {
      out.push(`<circle cx="${n(tip[0])}" cy="${n(tip[1])}" r="3" fill="${color}"/>`);
    } else if (head === "bar") {
      const dx = 5 * Math.sin(ang);
      const dy = -5 * Math.cos(ang);
      out.push(
        `<line x1="${n(tip[0] + dx)}" y1="${n(tip[1] + dy)}" x2="${n(tip[0] - dx)}" ` +
          `y2="${n(tip[1] - dy)}" stroke="${color}" stroke-width="${sw}"/>`,
      );
    } else if (head === "triangle") {
      const wings = [Math.PI / 6, -Math.PI / 6].map((s) => [tip[0] - 12 * Math.cos(ang + s), tip[1] - 12 * Math.sin(ang + s)]);
      const ptsS = [tip, ...wings].map(([px, py]) => `${n(px)},${n(py)}`).join(" ");
      out.push(`<polygon points="${ptsS}" fill="${color}" stroke="${color}" stroke-width="1"/>`);
    } else {
      for (const s of [Math.PI / 6, -Math.PI / 6]) {
        const bx = tip[0] - 10 * Math.cos(ang + s);
        const by = tip[1] - 10 * Math.sin(ang + s);
        out.push(`<line x1="${n(tip[0])}" y1="${n(tip[1])}" x2="${n(bx)}" y2="${n(by)}" stroke="${color}" stroke-width="${sw}"/>`);
      }
    }
  }
  return out;
}

function svgText(e, byId) {
  const out = [];
  const { x, y, width: w, height: h } = e;
  const container = byId.get(e.containerId);
  if (container !== undefined && container.type === "arrow") {
    out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="#ffffff"/>`);
  }
  const size = e.fontSize;
  const lh = size * (e.lineHeight ?? 1.25);
  const align = e.textAlign ?? "left";
  const [anchor, ax] = { center: ["middle", x + w / 2], right: ["end", x + w] }[align] ?? ["start", x];
  const fam = esc(SVG_FONTS[e.fontFamily] ?? SVG_FONTS[2]);
  const spans = e.text
    .split("\n")
    .map((line, i) => `<tspan x="${n(ax)}" y="${n(y + i * lh + (lh - size) / 2)}">${esc(line)}</tspan>`)
    .join("");
  out.push(
    `<text font-size="${n(size)}" font-family="${fam}" fill="${e.strokeColor}" ` +
      `text-anchor="${anchor}" dominant-baseline="hanging">${spans}</text>`,
  );
  return out;
}

function svgEl(e, byId) {
  const { type: t, x, y, width: w, height: h } = e;
  if (t === "rectangle") {
    let rx = "";
    if (e.roundness) {
      let r = Math.min(w, h) * 0.25;
      if (e.roundness.type === 3 && Math.min(w, h) > 128) r = 32;
      rx = ` rx="${n(r)}"`;
    }
    return [`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${rx} ${paint(e)}/>`];
  }
  if (t === "ellipse") {
    return [`<ellipse cx="${n(x + w / 2)}" cy="${n(y + h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}" ${paint(e)}/>`];
  }
  if (t === "diamond") {
    const pts = [
      [x + w / 2, y],
      [x + w, y + h / 2],
      [x + w / 2, y + h],
      [x, y + h / 2],
    ];
    return [`<polygon points="${pts.map(([a, b]) => `${n(a)},${n(b)}`).join(" ")}" ${paint(e)}/>`];
  }
  if (t === "line" || t === "arrow") {
    const pts = e.points.map(([px, py]) => [x + px, y + py]);
    const s = pts.map(([a, b]) => `${n(a)},${n(b)}`).join(" ");
    if (e.polygon) return [`<polygon points="${s}" ${paint(e)}/>`];
    const out = [`<polyline points="${s}" ${paint(e, false)}/>`];
    return t === "arrow" && pts.length > 1 ? [...out, ...svgHeads(e, pts)] : out;
  }
  if (t === "text") return svgText(e, byId);
  if (t === "frame") {
    return [
      `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="8" stroke="${FRAME_STROKE}" ` +
        `stroke-width="2" fill="none"/>`,
      `<text x="${n(x)}" y="${n(y - 6)}" font-size="14" font-family="${esc(SVG_FONTS[2])}" ` +
        `fill="#999">${esc(e.name || "Frame")}</text>`,
    ];
  }
  return [];
}

/**
 * Deterministic layout preview: shapes, arrows, text and frames in array order (roughness ignored).
 * `pad` is the white margin around the content's bounding box.
 */
export function renderSvg(scene, pad = 40) {
  const els = (scene.elements ?? []).filter((e) => !e.isDeleted);
  const byId = new Map(els.map((e) => [e.id, e]));
  const boxes = els.map((e) => {
    const b = bbox(e);
    return e.type === "frame" ? [b[0], b[1] - FRAME_NAME_H, b[2], b[3]] : b;
  });
  const [x0, y0, x1, y1] = boxes.length ? union(boxes) : [0, 0, 0, 0];
  const [vx, vy, vw, vh] = [x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad];
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(vx)} ${n(vy)} ${n(vw)} ${n(vh)}" ` +
      `width="${n(vw)}" height="${n(vh)}">`,
    `<rect x="${n(vx)}" y="${n(vy)}" width="${n(vw)}" height="${n(vh)}" fill="#ffffff"/>`,
  ];
  for (const e of els) out.push(...svgEl(e, byId));
  out.push("</svg>");
  return `${out.join("\n")}\n`;
}

// --------------------------------------------------------------------------- CLI

export const dumpJson = (obj) => `${JSON.stringify(obj, null, 2)}\n`;

/** Render `scenePath` to `pngPath` with Excalidraw's own exporter in headless Chrome. */
function exportPng(scenePath, pngPath) {
  const exporter = path.join(path.dirname(fileURLToPath(import.meta.url)), "export_png.mjs");
  const proc = spawnSync(process.execPath, [exporter, scenePath, pngPath], {
    encoding: "utf8",
    timeout: 180_000,
  });
  if (proc.error?.code === "ETIMEDOUT") throw new ExportError("timed out after 180 s");
  if (proc.error) throw new ExportError(proc.error.message);
  if (proc.status === 0) return;
  const lines = (proc.stderr ?? "").split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) throw new ExportError(`export_png.mjs exited ${proc.status ?? proc.signal}`);
  let detail = last(lines).trim();
  if (detail.startsWith("error: ")) detail = detail.slice("error: ".length);
  throw new ExportError(detail);
}

/** OUT.excalidraw next to the spec: name.spec.json and name.json both give name.excalidraw. */
function defaultOut(specPath) {
  const name = path.basename(specPath);
  const stem = name.endsWith(".spec.json") ? name.slice(0, -".spec.json".length) : name.endsWith(".json") ? name.slice(0, -".json".length) : name;
  return path.join(path.dirname(specPath), `${stem}.excalidraw`);
}

/** `file` with its last extension replaced, like pathlib's with_suffix. */
function withSuffix(file, suffix) {
  const { dir, name } = path.parse(file);
  return path.join(dir, name + suffix);
}

export const out = (s) => process.stdout.write(`${s}\n`);
export const err = (s) => process.stderr.write(`${s}\n`);

class UsageError extends Error {
  constructor(usage, message) {
    super(message);
    this.usage = usage;
  }
}

/** argparse-style parsing: `--opt value`, `--opt=value`, `-o value`, unique prefixes of long options. */
function parseCommand(cmd, argv) {
  const args = cmd.defaults();
  const positional = [];
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "-h" || tok === "--help") return { help: [cmd.usage, "", ...cmd.help.map(([o, h]) => `  ${o.padEnd(18)}${h}`)].join("\n") };
    if (tok === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!tok.startsWith("-") || tok === "-") {
      positional.push(tok);
      continue;
    }
    let flag = tok;
    let inline = null;
    if (tok.startsWith("--") && tok.includes("=")) [flag, inline] = [tok.slice(0, tok.indexOf("=")), tok.slice(tok.indexOf("=") + 1)];
    let opt = null;
    for (const [long, o] of Object.entries(cmd.options)) if (flag === long || flag === o.short) opt = long;
    if (opt === null && flag.startsWith("--")) {
      const matches = Object.keys(cmd.options).filter((long) => long.startsWith(flag));
      if (matches.length > 1) throw new UsageError(cmd.usage, `ambiguous option: ${flag} could match ${matches.join(", ")}`);
      if (matches.length === 1) opt = matches[0];
    }
    if (opt === null) throw new UsageError(cmd.usage, `unrecognized arguments: ${tok}`);
    const { dest, value } = cmd.options[opt];
    if (value === "none") {
      if (inline !== null) throw new UsageError(cmd.usage, `argument ${opt}: ignored explicit argument '${inline}'`);
      args[dest] = true;
    } else if (inline !== null) {
      args[dest] = inline;
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
      args[dest] = argv[++i];
    } else if (value === "optional") {
      args[dest] = "";
    } else {
      throw new UsageError(cmd.usage, `argument ${opt}${cmd.options[opt].short ? `/${cmd.options[opt].short}` : ""}: expected one argument`);
    }
    seen.add(opt);
  }
  if (seen.has("--svg") && seen.has("--no-svg")) throw new UsageError(cmd.usage, "argument --no-svg: not allowed with argument --svg");
  if (positional.length < cmd.positional.length) {
    throw new UsageError(cmd.usage, `the following arguments are required: ${cmd.positional.slice(positional.length).join(", ")}`);
  }
  if (positional.length > cmd.positional.length) {
    throw new UsageError(cmd.usage, `unrecognized arguments: ${positional.slice(cmd.positional.length).join(" ")}`);
  }
  cmd.positional.forEach((p, i) => {
    args[p] = positional[i];
  });
  return { args };
}

/** A scene file around `elements`; the key order is what keeps builds byte-identical. */
export const sceneFile = (elements) => ({
  type: "excalidraw",
  version: 2,
  source: SOURCE,
  elements,
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
});

/**
 * The `build` command of a spec-to-scene generator: `build(spec)` returns { scene, warnings } or throws
 * SpecError; `count(spec)` words the size of a spec for the summary lines ("6 nodes, 5 edges");
 * `strictHelp` says what the warnings are, in the `--strict` help line.
 */
export function buildCommand(prog, build, count, strictHelp = "exit 1 when there are layout warnings") {
  function run(args) {
    let spec;
    let result;
    try {
      spec = loadSpec(args.spec);
      result = build(spec);
    } catch (e) {
      if (!(e instanceof SpecError)) throw e;
      for (const msg of e.errors) err(`error: ${msg}`);
      return 2;
    }
    const { scene, warnings } = result;
    for (const msg of warnings) err(`warning: ${msg}`);
    const status = args.strict && warnings.length ? 1 : 0;
    const counts = count(spec);
    if (args.check) {
      out(`ok: ${counts}, ${warnings.length} warnings`);
      return status;
    }
    const file = path.normalize(args.out ?? defaultOut(args.spec));
    fs.writeFileSync(file, dumpJson(scene), "utf8");
    out(`wrote ${file} (${scene.elements.length} elements, ${counts})`);
    if (!args.noSvg) {
      const svg = path.normalize(args.svg ?? withSuffix(file, ".svg"));
      fs.writeFileSync(svg, renderSvg(scene), "utf8");
      out(`wrote ${svg}`);
    }
    if (args.png !== null) {
      const png = path.normalize(args.png || withSuffix(file, ".png"));
      try {
        exportPng(file, png);
      } catch (e) {
        if (!(e instanceof ExportError)) throw e;
        err(`error: png export failed: ${e.message}`);
        return 3;
      }
      out(`wrote ${png}`);
    }
    return status;
  }
  return {
    summary: "spec JSON -> .excalidraw (+ preview .svg)",
    usage: `usage: ${prog} build [-h] [-o OUT] [--svg SVG | --no-svg] [--check] [--png [OUT.png]] [--strict] spec`,
    help: [
      ["spec", "the spec JSON"],
      ["-o, --out OUT", "output .excalidraw (default: next to the spec)"],
      ["--svg SVG", "preview SVG path (default: next to the output)"],
      ["--no-svg", "skip the preview SVG"],
      ["--check", "validate and lay out; write nothing"],
      [
        "--png [OUT.png]",
        "also export a PNG rendered by Excalidraw itself, scene embedded (default: next to the output); " +
          "needs Chrome or Chromium, and network access to esm.sh",
      ],
      ["--strict", strictHelp],
    ],
    options: {
      "--out": { dest: "out", value: "required", short: "-o" },
      "--svg": { dest: "svg", value: "required" },
      "--no-svg": { dest: "noSvg", value: "none" },
      "--check": { dest: "check", value: "none" },
      "--png": { dest: "png", value: "optional" },
      "--strict": { dest: "strict", value: "none" },
    },
    positional: ["spec"],
    defaults: () => ({ out: null, svg: null, noSvg: false, check: false, png: null, strict: false }),
    run,
  };
}

/**
 * Run a CLI on `argv` (without the node and script paths); returns the exit code.
 * `cli` is { prog, description, commands }, each command { summary, usage, help, options, positional, defaults, run }.
 */
export function runCli(cli, argv) {
  const { prog, description, commands } = cli;
  const names = Object.keys(commands);
  const topUsage = `usage: ${prog} [-h] {${names.join(",")}} ...`;
  const topHelp = [
    topUsage,
    "",
    description,
    "",
    "commands:",
    ...names.map((c) => `  ${c.padEnd(9)}${commands[c].summary}`),
  ].join("\n");
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) {
    err(`error: ${prog} needs node >= 22 (this is ${process.version})`);
    return 2;
  }
  const [name, ...rest] = argv;
  if (name === "-h" || name === "--help") {
    out(topHelp);
    return 0;
  }
  if (name === undefined || !has(commands, name)) {
    err(topUsage);
    err(
      name === undefined
        ? `${prog}: error: the following arguments are required: command`
        : `${prog}: error: argument command: invalid choice: '${name}' (choose from ${names.join(", ")})`,
    );
    return 2;
  }
  let parsed;
  try {
    parsed = parseCommand(commands[name], rest);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err(e.usage);
    err(`${prog} ${name}: error: ${e.message}`);
    return 2;
  }
  if (parsed.help) {
    out(parsed.help);
    return 0;
  }
  return commands[name].run(parsed.args);
}
