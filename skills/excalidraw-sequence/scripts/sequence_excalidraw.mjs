#!/usr/bin/env node
/**
 * Excalidraw sequence diagrams, generated from a JSON spec.
 *
 *     node sequence_excalidraw.mjs build SPEC [-o OUT.excalidraw] [--svg OUT.svg | --no-svg] [--png [OUT.png]] [--check] [--strict]
 *     node sequence_excalidraw.mjs kinds
 *
 * Exit codes: 0 ok, 1 warnings with --strict, 2 spec errors, 3 PNG export
 * failed (the .excalidraw scene was already written).
 *
 * Node >= 22, no dependencies. The spec format is documented in ../references/spec.md.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FONTS,
  GREY,
  INK,
  MUTED,
  SpecError,
  TRANSPARENT,
  WHITE,
  bbox,
  boundText,
  buildCommand,
  cpLen,
  el,
  finalize,
  get,
  has,
  isObject,
  linear,
  out,
  overlaps,
  runCli,
  sceneFile,
  shift,
  show,
  text,
  textSize,
  wrap,
} from "./excalidraw_scene.mjs";

const DESCRIPTION = "Excalidraw sequence diagrams, generated from a JSON spec.";
const SCRIPT = fileURLToPath(import.meta.url);

const MARGIN = 40;
const TITLE_H = 56;
const HEAD_GAP = 40;
const MIN_PITCH = 150;
const GROUP_PAD = 20;
const FIRST_GAP = 28;
const LABEL_GAP = 4;
const STEP_GAP = 26;
const BAR_W = 12;
const BAR_STEP = 6;
const SELF_W = 50;
const SELF_H = 28;
const FRAG_HEAD = 30;
const FRAG_PAD = 14;
const TAIL = 24;

const BAND_STROKE = "#dee2e6";
const BAND_FILL = "#f8f9fa";
const TAG_FILL = "#f1f3f5";
const NOTE_FILL = "#fff9db";
// a text box is the size estimate, which carries leading above and below the glyphs: boxes that intersect by no
// more than this put no ink on ink
const INK_SLACK = 2;

// --------------------------------------------------------------------------- catalogue

export const KINDS = Object.freeze(["actor", "service", "external", "datastore", "queue", "component"]);
export const MESSAGE_KINDS = Object.freeze(["sync", "async"]);
export const FRAGMENTS = Object.freeze(["alt", "opt", "loop", "par"]);

/** What each level may show, and the budget a diagram at that level must stay within. */
export const LEVELS = Object.freeze({
  system: { participants: 5, messages: 10, kinds: ["actor", "service", "external"], shows: "actors, systems and external systems" },
  service: {
    participants: 7,
    messages: 15,
    kinds: ["actor", "service", "external", "datastore", "queue"],
    shows: "actors, services, stores, queues and external systems",
  },
  component: { participants: 7, messages: 15, kinds: KINDS, shows: "modules of one service and its direct collaborators" },
});
const LEVEL_NAMES = Object.keys(LEVELS);

const MAX_LABEL = 40;
const MAX_CROSSED = 2;
const MAX_CALL_DEPTH = 4;
const MAX_FRAGMENT_DEPTH = 2;
const PROTOCOL_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|SELECT|INSERT|UPDATE|UPSERT)\b/;
const CALL_RE = /[A-Za-z_]\w*\(.*\)/;

const FILL = {
  actor: "#e7f5ff",
  service: "#fff3bf",
  external: "#f8f9fa",
  datastore: "#d0ebff",
  queue: "#dee2e6",
  component: "#d3f9d8",
};
const SHAPES = {
  actor: "ellipse",
  service: "rounded box",
  external: "dashed rounded box",
  datastore: "cylinder",
  queue: "pipe",
  component: "box",
};
const FRAGMENT_MEANING = { alt: "alternatives", opt: "optional", loop: "repeated", par: "in parallel" };

const TOP_KEYS = ["title", "level", "style", "autonumber", "groups", "participants", "steps"];
const STYLE_KEYS = ["font", "sketchy"];
const PARTICIPANT_KEYS = ["id", "kind", "label", "group"];
const GROUP_KEYS = ["id", "label"];
const BRANCH_KEYS = ["guard", "steps"];
// the first key a step has, in this order, decides what it is
const FORMS = ["message", "fragment", "note", "reply"];
const FORM_KEYS = {
  message: ["from", "to", "message", "kind", "detail", "steps", "reply"],
  fragment: ["fragment", "branches"],
  note: ["note", "over"],
  reply: ["reply"],
};
const STEP_FORMS = "a step needs one of 'message', 'fragment', 'note' or 'reply'";
const ID_RE = /^[A-Za-z0-9_.:-]+$/;

// --------------------------------------------------------------------------- spec validation

export function validate(spec) {
  return normalize(spec)[1];
}

/**
 * Apply defaults and collect every validation error. The normalized spec has participants as
 * { id, kind, label, group, idx } and steps as
 *   { type: "message", path, pid, from, to, message, label, kind, detail, reply, steps }
 *   { type: "fragment", path, pid, fragment, branches: [{ guard, steps }] }
 *   { type: "note", path, pid, note, over: [i, j] }
 *   { type: "reply", path, pid, reply, call }
 * where `path` spells the step as the errors do (`steps[1].steps[0]`) and `pid` as element ids do (`1.0`).
 */
function normalize(spec) {
  const errors = [];
  if (!isObject(spec)) return [null, ["spec must be a JSON object"]];
  for (const k of Object.keys(spec)) if (!TOP_KEYS.includes(k)) errors.push(`unknown key '${k}' in spec`);

  const title = get(spec, "title");
  if (title !== null && typeof title !== "string") errors.push("title must be a string");

  const level = get(spec, "level");
  if (level === null) errors.push(`missing level: one of ${LEVEL_NAMES.join(", ")}`);
  else if (typeof level !== "string" || !has(LEVELS, level)) errors.push(`unknown level '${show(level)}': one of ${LEVEL_NAMES.join(", ")}`);

  const style = get(spec, "style", {});
  let font = "excalifont";
  let sketchy = true;
  if (!isObject(style)) {
    errors.push("style must be an object");
  } else {
    for (const k of Object.keys(style)) if (!STYLE_KEYS.includes(k)) errors.push(`unknown key '${k}' in style`);
    font = get(style, "font", "excalifont");
    if (typeof font !== "string" || !has(FONTS, font)) errors.push(`unknown font '${show(font)}'`);
    sketchy = get(style, "sketchy", true);
    if (typeof sketchy !== "boolean") errors.push("style.sketchy must be true or false");
  }

  const autonumber = get(spec, "autonumber", false);
  if (typeof autonumber !== "boolean") errors.push("autonumber must be true or false");

  const groups = [];
  const groupIds = new Set();
  let rawGroups = get(spec, "groups", []);
  if (!Array.isArray(rawGroups)) {
    errors.push("groups must be a list");
    rawGroups = [];
  }
  rawGroups.forEach((g, i) => {
    if (!isObject(g)) {
      errors.push(`groups[${i}] must be an object`);
      return;
    }
    for (const k of Object.keys(g)) if (!GROUP_KEYS.includes(k)) errors.push(`unknown key '${k}' in groups[${i}]`);
    const gid = get(g, "id");
    if (typeof gid !== "string" || !ID_RE.test(gid)) {
      errors.push(`groups[${i}]: missing or invalid id`);
      return;
    }
    if (groupIds.has(gid)) errors.push(`duplicate group id '${gid}'`);
    groupIds.add(gid);
    const label = get(g, "label", gid);
    groups.push({ id: gid, label: typeof label === "string" && label ? label : gid });
  });

  const participants = [];
  const byId = new Map();
  const rawParticipants = get(spec, "participants");
  if (!Array.isArray(rawParticipants) || !rawParticipants.length) errors.push("participants must be a non-empty array");
  else {
    rawParticipants.forEach((raw, i) => {
      if (!isObject(raw)) {
        errors.push(`participants[${i}] must be an object`);
        return;
      }
      for (const k of Object.keys(raw)) if (!PARTICIPANT_KEYS.includes(k)) errors.push(`unknown key '${k}' in participants[${i}]`);
      const id = get(raw, "id");
      if (typeof id !== "string" || !ID_RE.test(id)) {
        errors.push(`participants[${i}]: missing or invalid id`);
        return;
      }
      if (byId.has(id)) {
        errors.push(`duplicate participant id '${id}'`);
        return;
      }
      const kind = get(raw, "kind");
      if (kind === null) errors.push(`participant '${id}': missing kind`);
      else if (typeof kind !== "string" || !KINDS.includes(kind)) errors.push(`unknown kind '${show(kind)}' for participant '${id}'`);
      const label = get(raw, "label");
      if (typeof label !== "string" || !label) errors.push(`participant '${id}': missing label`);
      const group = get(raw, "group");
      if (group !== null && (typeof group !== "string" || !groupIds.has(group))) {
        errors.push(`participant '${id}': unknown group '${show(group)}'`);
      }
      const p = { id, kind, label, group: typeof group === "string" ? group : null, idx: participants.length };
      participants.push(p);
      byId.set(id, p);
    });
  }
  for (const g of groups) {
    const members = participants.filter((p) => p.group === g.id).map((p) => p.idx);
    if (members.some((idx, k) => k > 0 && idx !== members[k - 1] + 1)) errors.push(`group '${g.id}': members must be adjacent in participants`);
  }

  let steps = [];
  const rawSteps = get(spec, "steps", []);
  if (!Array.isArray(rawSteps)) errors.push("steps must be an array");
  else steps = normSteps({ errors, byId }, rawSteps, "steps", "", null);

  if (autonumber === true) number(steps, { n: 0 });
  else number(steps, null);
  const norm = {
    title: typeof title === "string" ? title : "",
    level,
    font: FONTS[font],
    rough: sketchy === false ? 0 : 1,
    groups,
    participants,
    steps,
  };
  return [norm, errors];
}

/** `message` plus its `N. ` prefix when autonumbering (`counter` is null otherwise), in document order. */
function number(steps, counter) {
  for (const s of steps) {
    if (s.type === "message") {
      s.label = counter ? `${++counter.n}. ${s.message}` : s.message;
      number(s.steps, counter);
    } else if (s.type === "fragment") {
      for (const b of s.branches) number(b.steps, counter);
    }
  }
}

/** Normalize the steps at `prefix` (`steps`, `steps[1].steps`, …); `pidPrefix` is the element-id path of their parent. */
function normSteps(ctx, raw, prefix, pidPrefix, call) {
  const steps = [];
  raw.forEach((s, n) => {
    const path = `${prefix}[${n}]`;
    const pid = pidPrefix ? `${pidPrefix}.${n}` : `${n}`;
    const norm = normStep(ctx, s, path, pid, call);
    if (norm) steps.push(norm);
  });
  return steps;
}

function normStep(ctx, s, path, pid, call) {
  const form = isObject(s) ? FORMS.find((f) => has(s, f)) : undefined;
  if (form === undefined) {
    ctx.errors.push(`${path}: ${STEP_FORMS}`);
    return null;
  }
  for (const k of Object.keys(s)) if (!FORM_KEYS[form].includes(k)) ctx.errors.push(`unknown key '${k}' in ${path}`);
  if (form === "message") return normMessage(ctx, s, path, pid, call);
  if (form === "fragment") return normFragment(ctx, s, path, pid, call);
  if (form === "note") return normNote(ctx, s, path, pid);
  return normReply(ctx, s, path, pid, call);
}

/** The participant `s[key]` names, or null after reporting why it does not. */
function participantAt(ctx, s, key, path) {
  if (!has(s, key)) {
    ctx.errors.push(`${path}: missing '${key}'`);
    return null;
  }
  const p = typeof s[key] === "string" ? ctx.byId.get(s[key]) : undefined;
  if (p === undefined) ctx.errors.push(`${path}: unknown participant '${show(s[key])}'`);
  return p ?? null;
}

const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";

function normMessage(ctx, s, path, pid, call) {
  const { errors } = ctx;
  const from = participantAt(ctx, s, "from", path);
  const to = participantAt(ctx, s, "to", path);
  if (!nonEmpty(s.message)) errors.push(`${path}: message must be a non-empty string`);
  if (has(s, "detail") && typeof s.detail !== "string") errors.push(`${path}: detail must be a string`);
  const kind = get(s, "kind", "sync");
  if (!MESSAGE_KINDS.includes(kind)) errors.push(`${path}: unknown message kind '${show(kind)}': one of ${MESSAGE_KINDS.join(", ")}`);
  if (has(s, "reply")) {
    if (!nonEmpty(s.reply)) errors.push(`${path}: reply must be a non-empty string`);
    else if (from && from === to) errors.push(`${path}: a self-message takes no reply`);
    else if (kind === "async") errors.push(`${path}: an async message takes no reply`);
  }
  if (call && call.to && from && from !== call.to) {
    errors.push(`${path}: from must be '${call.to.id}', the participant handling '${call.message}'`);
  }
  const msg = {
    type: "message",
    path,
    pid,
    from,
    to,
    message: typeof s.message === "string" ? s.message : "",
    label: "",
    kind,
    detail: typeof s.detail === "string" && s.detail ? s.detail : null,
    reply: nonEmpty(s.reply) ? s.reply : null,
    steps: [],
  };
  const sub = get(s, "steps", []);
  if (!Array.isArray(sub)) errors.push(`${path}: steps must be an array`);
  else msg.steps = normSteps(ctx, sub, `${path}.steps`, pid, msg);
  return msg;
}

function normFragment(ctx, s, path, pid, call) {
  const { errors } = ctx;
  const f = s.fragment;
  const known = typeof f === "string" && FRAGMENTS.includes(f);
  if (!known) errors.push(`${path}: unknown fragment '${show(f)}': one of ${FRAGMENTS.join(", ")}`);
  const raw = get(s, "branches");
  const branches = [];
  if (!Array.isArray(raw) || !raw.length) {
    errors.push(`${path}: branches must be a non-empty array`);
  } else {
    if (known && f === "alt" && raw.length < 2) errors.push(`${path}: 'alt' needs at least 2 branches; use 'opt' for one`);
    if (known && f === "par" && raw.length < 2) errors.push(`${path}: 'par' needs at least 2 branches`);
    if (known && (f === "opt" || f === "loop") && raw.length !== 1) errors.push(`${path}: '${f}' takes exactly 1 branch`);
    raw.forEach((b, k) => {
      const bpath = `${path}.branches[${k}]`;
      if (!isObject(b)) {
        errors.push(`${bpath} must be an object`);
        return;
      }
      for (const key of Object.keys(b)) if (!BRANCH_KEYS.includes(key)) errors.push(`unknown key '${key}' in ${bpath}`);
      const guard = get(b, "guard");
      if (guard !== null && typeof guard !== "string") errors.push(`${bpath}: guard must be a string`);
      else if (f !== "par" && !nonEmpty(guard)) errors.push(`${bpath}: missing guard`);
      let steps = [];
      if (!Array.isArray(b.steps) || !b.steps.length) errors.push(`${bpath}: steps must be a non-empty array`);
      else steps = normSteps(ctx, b.steps, `${bpath}.steps`, `${pid}.${k}`, call);
      branches.push({ guard: nonEmpty(guard) ? guard : null, steps });
    });
  }
  return { type: "fragment", path, pid, fragment: known ? f : "alt", branches };
}

function normNote(ctx, s, path, pid) {
  const { errors } = ctx;
  if (!nonEmpty(s.note)) errors.push(`${path}: note must be a non-empty string`);
  let over = [];
  if (!has(s, "over")) {
    errors.push(`${path}: missing 'over'`);
  } else {
    const ids = typeof s.over === "string" ? [s.over] : s.over;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 2 || !ids.every((id) => typeof id === "string")) {
      errors.push(`${path}: over must be a participant id or a pair of ids`);
    } else {
      const found = ids.map((id) => ctx.byId.get(id));
      found.forEach((p, k) => {
        if (p === undefined) errors.push(`${path}: unknown participant '${ids[k]}'`);
      });
      if (found.every((p) => p !== undefined)) over = found.map((p) => p.idx).sort((a, b) => a - b);
      if (over.length === 1) over = [over[0], over[0]];
    }
  }
  return { type: "note", path, pid, note: typeof s.note === "string" ? s.note : "", over };
}

function normReply(ctx, s, path, pid, call) {
  const { errors } = ctx;
  if (!nonEmpty(s.reply)) errors.push(`${path}: reply must be a non-empty string`);
  if (!call) errors.push(`${path}: reply outside a message: nest it under the message it answers`);
  else if (call.kind === "async" || (call.from && call.from === call.to)) errors.push(`${path}: '${call.message}' takes no reply`);
  return { type: "reply", path, pid, reply: typeof s.reply === "string" ? s.reply : "", call };
}

/** Every step in document order: a step before the steps nested in it. */
function* walkSteps(steps) {
  for (const s of steps) {
    yield s;
    if (s.type === "message") yield* walkSteps(s.steps);
    else if (s.type === "fragment") for (const b of s.branches) yield* walkSteps(b.steps);
  }
}

/** Indices of the participants the steps touch. */
function involved(steps) {
  const idx = new Set();
  for (const s of walkSteps(steps)) {
    if (s.type === "message") [s.from.idx, s.to.idx].forEach((i) => idx.add(i));
    else if (s.type === "note") s.over.forEach((i) => idx.add(i));
    else if (s.type === "reply") [s.call.from.idx, s.call.to.idx].forEach((i) => idx.add(i));
  }
  return idx;
}

// --------------------------------------------------------------------------- abstraction lint

/** Warnings about the diagram's level and structure, diagram-wide first, then per step in document order. */
function lint(norm) {
  const warnings = [];
  const { level, participants, groups, steps } = norm;
  const limits = LEVELS[level];
  if (!norm.title.trim()) warnings.push("no title: name the scenario this diagram shows");
  if (participants.length > limits.participants) {
    warnings.push(`${participants.length} participants at level '${level}' (limit ${limits.participants}): split the scenario or go one level up`);
  }
  const messages = [...walkSteps(steps)].filter((s) => s.type === "message").length;
  if (messages > limits.messages) {
    warnings.push(`${messages} messages at level '${level}' (limit ${limits.messages}): split the scenario or go one level up`);
  }
  for (const p of participants) {
    if (!limits.kinds.includes(p.kind)) warnings.push(`participant '${p.id}' is a ${p.kind}: level '${level}' shows ${limits.shows}`);
  }
  if (level === "component" && !participants.some((p) => p.kind === "component")) {
    warnings.push("level 'component' has no participant of kind 'component'");
  }
  for (const g of groups) if (!participants.some((p) => p.group === g.id)) warnings.push(`group '${g.id}' has no members`);
  const used = involved(steps);
  for (const p of participants) if (!used.has(p.idx)) warnings.push(`participant '${p.id}' takes part in no step`);
  lintSteps(steps, level, warnings, 0, 0);
  return warnings;
}

function lintSteps(steps, level, warnings, callDepth, fragmentDepth) {
  steps.forEach((s, n) => {
    if (s.type === "message") {
      lintMessage(steps, n, level, warnings, callDepth + 1);
      lintSteps(s.steps, level, warnings, callDepth + 1, fragmentDepth);
    } else if (s.type === "fragment") {
      if (fragmentDepth + 1 === MAX_FRAGMENT_DEPTH + 1) {
        warnings.push(`${s.path}: fragments nested ${fragmentDepth + 1} deep (limit ${MAX_FRAGMENT_DEPTH}): split the scenario`);
      }
      for (const b of s.branches) lintSteps(b.steps, level, warnings, callDepth, fragmentDepth + 1);
    }
  });
}

function lintMessage(siblings, n, level, warnings, depth) {
  const s = siblings[n];
  const { path, message } = s;
  const length = cpLen(message);
  if (length > MAX_LABEL) warnings.push(`${path}: message label is ${length} characters (limit ${MAX_LABEL}): move detail to "detail" or a note`);
  if (level === "system" && (PROTOCOL_RE.test(message) || CALL_RE.test(message))) {
    warnings.push(`${path}: '${message}' is protocol detail at level 'system': name the business intent`);
  }
  if (level === "service" && CALL_RE.test(message)) {
    warnings.push(`${path}: '${message}' reads as an in-process call: level 'service' shows calls between deployables`);
  }
  if (level === "system" && s.from === s.to) {
    warnings.push(`${path}: self-message at level 'system': internal steps are invisible at this level, use a note`);
  }
  const crossed = Math.abs(s.from.idx - s.to.idx) - 1;
  if (crossed > MAX_CROSSED) {
    warnings.push(`${path}: '${s.from.id} -> ${s.to.id}' crosses ${crossed} lifelines: reorder participants so the two sit closer`);
  }
  const earlier = answeredBy(siblings, n);
  if (earlier) {
    warnings.push(
      `${path}: '${s.from.id} -> ${s.to.id}' reads as the reply to ${earlier.path} ('${earlier.message}'): ` +
        `move it to that step's "reply" and nest what happens in between under its "steps"`,
    );
  }
  if (depth === MAX_CALL_DEPTH + 1) warnings.push(`${path}: calls nested ${depth} deep (limit ${MAX_CALL_DEPTH}): split the scenario`);
}

/** The earlier sibling a bare sync message goes back to: the nearest between the same two participants, a sync call with no reply. */
function answeredBy(siblings, n) {
  const s = siblings[n];
  if (s.kind !== "sync" || s.from === s.to || s.reply !== null || s.steps.length) return null;
  for (let k = n - 1; k >= 0; k--) {
    const c = siblings[k];
    if (c.type !== "message") continue;
    const samePair = (c.from === s.from && c.to === s.to) || (c.from === s.to && c.to === s.from);
    if (!samePair) continue;
    return c.kind === "sync" && c.from === s.to && c.reply === null ? c : null;
  }
  return null;
}

// --------------------------------------------------------------------------- heads

/** A participant's head at a local origin: centre x = 0, bottom y = 0. Returns { els, w, h, fill }. */
function drawHead(p, font, rough) {
  const groups = [`grp:${p.id}`];
  const id = `p:${p.id}`;
  const fill = FILL[p.kind];
  const base = { bg: fill, sw: 2, rough, groups };
  const els = [];
  let w;
  let h;
  if (p.kind === "actor") {
    const lines = wrap(p.label, 14);
    const [tw, th] = textSize(lines, 14, font);
    w = Math.max(120, Math.ceil(tw * 1.42) + 24);
    h = Math.max(56, Math.ceil(th * 1.42) + 16);
    const box = el(id, "ellipse", -w / 2, -h, w, h, base);
    els.push(box, boundText(box, `${id}:lbl`, lines, 14, font, groups));
  } else if (p.kind === "service" || p.kind === "external") {
    const lines = wrap(p.label, 18);
    const [tw, th] = textSize(lines, 16, font);
    w = Math.max(140, tw + 32);
    h = Math.max(56, th + 20);
    const box = el(id, "rectangle", -w / 2, -h, w, h, { ...base, ss: p.kind === "external" ? "dashed" : "solid", roundness: { type: 3 } });
    els.push(box, boundText(box, `${id}:lbl`, lines, 16, font, groups));
  } else if (p.kind === "datastore") {
    const lines = wrap(p.label, 16);
    const [tw, th] = textSize(lines, 14, font);
    w = Math.max(120, tw + 24);
    const bodyH = Math.max(40, th + 16);
    h = bodyH + 16;
    els.push(el(`${id}:i0`, "ellipse", -w / 2, -16, w, 16, base));
    const box = el(id, "rectangle", -w / 2, -h + 8, w, bodyH, base);
    els.push(box, boundText(box, `${id}:lbl`, lines, 14, font, groups));
    els.push(el(`${id}:i1`, "ellipse", -w / 2, -h, w, 16, base));
  } else if (p.kind === "queue") {
    const lines = wrap(p.label, 18);
    const [tw, th] = textSize(lines, 14, font);
    const bodyW = Math.max(128, tw + 36);
    w = bodyW + 12;
    h = Math.max(36, th + 14);
    const box = el(id, "rectangle", -w / 2, -h, bodyW, h, base);
    els.push(box, boundText(box, `${id}:lbl`, lines, 14, font, groups));
    els.push(el(`${id}:i0`, "ellipse", -w / 2 + bodyW - 12, -h, 24, h, { ...base, bg: TAG_FILL }));
  } else {
    const lines = wrap(p.label, 18);
    const [tw, th] = textSize(lines, 14, font);
    w = Math.max(120, tw + 28);
    h = Math.max(48, th + 20);
    const box = el(id, "rectangle", -w / 2, -h, w, h, base);
    els.push(box, boundText(box, `${id}:lbl`, lines, 14, font, groups));
  }
  return { els, w, h, fill };
}

// --------------------------------------------------------------------------- builder

class Builder {
  constructor(norm) {
    this.norm = norm;
    this.font = norm.font;
    this.rough = norm.rough;
    this.P = norm.participants;
    this.heads = this.P.map((p) => drawHead(p, this.font, this.rough));
    this.rowH = Math.max(...this.heads.map((h) => h.h));
    this.x = this.spacing();
    this.bands = this.groupBands();
    this.depth = this.P.map(() => 0);
    this.y = FIRST_GAP;
    this.frames = [];
    this.bars = [];
    this.arrows = [];
    this.notes = [];
    this.texts = []; // [{ what, box }] of the labels, guards and tags, for the final check
    this.warnings = [];
  }

  run() {
    this.walk(this.norm.steps);
    this.warnings = this.barWarnings();
    return this.assemble();
  }

  // ---- lifeline positions

  /** Lifeline x of every participant: the head pitch, widened until every label fits between its two lifelines. */
  spacing() {
    const { P, heads, font } = this;
    const gap = P.slice(1).map((_, k) => {
      const pad = P[k].group !== P[k + 1].group ? GROUP_PAD : 0;
      return Math.max(MIN_PITCH, (heads[k].w + heads[k + 1].w) / 2 + HEAD_GAP + pad);
    });
    const needs = [];
    const widthOf = (lines, size) => textSize(lines, size, font)[0];
    const between = (a, b, need) => needs.push([Math.min(a, b), Math.max(a, b), need]);
    for (const s of walkSteps(this.norm.steps)) {
      if (s.type === "message") {
        const a = s.from.idx;
        const b = s.to.idx;
        const detail = s.detail ? widthOf(wrap(s.detail, 34), 12) : 0;
        const block = Math.max(widthOf(wrap(s.label, 28), 14), detail);
        if (a !== b) between(a, b, block + 56);
        else if (a + 1 < P.length) between(a, a + 1, SELF_W + block + 48);
        if (s.reply !== null) between(a, b, widthOf(wrap(s.reply, 28), 13) + 56);
      } else if (s.type === "reply") {
        between(s.call.from.idx, s.call.to.idx, widthOf(wrap(s.reply, 28), 13) + 56);
      } else if (s.type === "note" && s.over[0] === s.over[1]) {
        const i = s.over[0];
        const half = (widthOf(wrap(s.note, 28), 12) + 16) / 2 + 20;
        if (i > 0) between(i - 1, i, half);
        if (i + 1 < P.length) between(i, i + 1, half);
      }
    }
    needs
      .map((c, n) => [c, n])
      .sort(([a, n], [b, m]) => a[1] - a[0] - (b[1] - b[0]) || n - m)
      .forEach(([[i, j, need]]) => {
        let have = 0;
        for (let k = i; k < j; k++) have += gap[k];
        if (need > have) for (let k = i; k < j; k++) gap[k] += (need - have) / (j - i);
      });
    const x = [0];
    for (const g of gap) x.push(x[x.length - 1] + g);
    return x;
  }

  groupBands() {
    const bands = [];
    for (const g of this.norm.groups) {
      const members = this.P.filter((p) => p.group === g.id).map((p) => p.idx);
      if (!members.length) continue;
      const a = members[0];
      const b = members[members.length - 1];
      bands.push({
        id: g.id,
        label: g.label,
        x0: this.x[a] - this.heads[a].w / 2 - GROUP_PAD,
        x1: this.x[b] + this.heads[b].w / 2 + GROUP_PAD,
      });
    }
    return bands;
  }

  // ---- activation bars: the open bars of a participant sit side by side, BAR_STEP apart

  right(i, d = this.depth[i]) {
    return d ? this.x[i] + BAR_W / 2 + (d - 1) * BAR_STEP : this.x[i];
  }

  left(i, d = this.depth[i]) {
    return d ? this.x[i] - BAR_W / 2 + (d - 1) * BAR_STEP : this.x[i];
  }

  // ---- text

  /**
   * Free text at `top`, centred on `cx` or left-aligned at `left`; a lifeline that would run through it is masked.
   * `what` names it in warnings.
   */
  put(id, lines, size, color, groups, top, { cx = null, left = null }, what) {
    const [w] = textSize(lines, size, this.font);
    const t = text(id, lines, cx === null ? left : cx - w / 2, top, size, this.font, { align: cx === null ? "left" : "center", color, groups });
    if (this.x.some((v) => v > t.x - 2 && v < t.x + t.width + 2)) {
      const mid = t.x + t.width / 2;
      const bg = this.bands.some((b) => b.x0 < mid && mid < b.x1) ? BAND_FILL : WHITE;
      this.arrows.push(el(`${id}:bg`, "rectangle", t.x - 3, t.y, t.width + 6, t.height, { stroke: TRANSPARENT, bg, groups }));
    }
    this.arrows.push(t);
    this.texts.push({ what, box: bbox(t) });
  }

  /** The dashed return of `from` to `to` at `ry`, labelled above it; it leaves `from` from its bar at depth `fromDepth`. */
  returnArrow(id, groups, from, to, ry, lines, what, fromDepth = this.depth[from]) {
    const rightward = this.x[to] > this.x[from];
    const sx = rightward ? this.right(from, fromDepth) : this.left(from, fromDepth);
    const ex = rightward ? this.left(to) : this.right(to);
    this.arrows.push(linear(id, "arrow", [[sx, ry], [ex, ry]], { stroke: MUTED, sw: 1, ss: "dashed", end: "arrow", rough: this.rough, groups }));
    const [, h] = textSize(lines, 13, this.font);
    this.put(`${id}:lbl`, lines, 13, MUTED, groups, ry - h - LABEL_GAP, { cx: (sx + ex) / 2 }, what);
  }

  // ---- the walk

  mark() {
    return { arrows: this.arrows.length, bars: this.bars.length, notes: this.notes.length, frames: this.frames.length };
  }

  /** Elements emitted since `mark`; the slots of bars and frames still open are skipped. */
  since(m) {
    return [...this.arrows.slice(m.arrows), ...this.bars.slice(m.bars), ...this.notes.slice(m.notes), ...this.frames.slice(m.frames).flat()].filter(Boolean);
  }

  walk(steps) {
    for (const s of steps) {
      if (s.type === "message") this.message(s);
      else if (s.type === "fragment") this.fragment(s);
      else if (s.type === "note") this.note(s);
      else this.earlyReply(s);
    }
  }

  message(s) {
    const { font, depth, x } = this;
    const a = s.from.idx;
    const b = s.to.idx;
    const groups = [`msg:${s.pid}`];
    const lines = wrap(s.label, 28);
    const detail = s.detail ? wrap(s.detail, 34) : null;
    const [, mh] = textSize(lines, 14, font);
    const dh = detail ? textSize(detail, 12, font)[1] : 0;
    const hasBar = s.reply !== null || s.steps.length > 0;
    const stroke = { sw: 2, end: s.kind === "async" ? "arrow" : "triangle", rough: this.rough, groups };
    const top = this.y;
    let yCall;
    if (a === b) {
      const xr = this.right(a);
      const block = mh + dh;
      const loopTop = top + Math.max(0, (block - SELF_H) / 2);
      const xEnd = this.right(a, depth[a] + (hasBar ? 1 : 0));
      const loop = [[xr, loopTop], [xr + SELF_W, loopTop], [xr + SELF_W, loopTop + SELF_H], [xEnd, loopTop + SELF_H]];
      this.arrows.push(linear(`m:${s.pid}`, "arrow", loop, stroke));
      const left = xr + SELF_W + 8;
      const labelTop = loopTop + SELF_H / 2 - block / 2;
      this.put(`m:${s.pid}:lbl`, lines, 14, INK, groups, labelTop, { left }, `label of ${s.path}`);
      if (detail) this.put(`m:${s.pid}:det`, detail, 12, MUTED, groups, labelTop + mh, { left }, `detail of ${s.path}`);
      yCall = loopTop + SELF_H;
      this.y = Math.max(top + block, yCall) + STEP_GAP;
    } else {
      yCall = top + mh + dh + LABEL_GAP;
      const rightward = x[b] > x[a];
      const targetDepth = depth[b] + (hasBar ? 1 : 0);
      const sx = rightward ? this.right(a) : this.left(a);
      const ex = rightward ? this.left(b, targetDepth) : this.right(b, targetDepth);
      this.arrows.push(linear(`m:${s.pid}`, "arrow", [[sx, yCall], [ex, yCall]], stroke));
      const cx = (sx + ex) / 2;
      this.put(`m:${s.pid}:lbl`, lines, 14, INK, groups, top, { cx }, `label of ${s.path}`);
      if (detail) this.put(`m:${s.pid}:det`, detail, 12, MUTED, groups, top + mh, { cx }, `detail of ${s.path}`);
      this.y = yCall + STEP_GAP;
    }
    if (!hasBar) return;

    depth[b]++;
    const d = depth[b];
    const slot = this.bars.length;
    this.bars.push(null);
    this.walk(s.steps);
    let yEnd;
    if (s.reply !== null) {
      const rl = wrap(s.reply, 28);
      const [, rh] = textSize(rl, 13, font);
      yEnd = this.y + rh + LABEL_GAP;
      this.returnArrow(`m:${s.pid}:r`, [`msg:${s.pid}:r`], b, a, yEnd, rl, `reply of ${s.path}`, d);
    } else {
      yEnd = this.y - STEP_GAP + 8;
    }
    this.y = yEnd + STEP_GAP;
    depth[b]--;
    const bar = el(`m:${s.pid}:act`, "rectangle", x[b] - BAR_W / 2 + (d - 1) * BAR_STEP, yCall, BAR_W, yEnd - yCall, {
      bg: this.heads[b].fill,
      rough: this.rough,
      groups,
    });
    this.bars[slot] = bar;
  }

  earlyReply(s) {
    const lines = wrap(s.reply, 28);
    const [, h] = textSize(lines, 13, this.font);
    const ry = this.y + h + LABEL_GAP;
    this.returnArrow(`m:${s.pid}`, [`msg:${s.pid}`], s.call.to.idx, s.call.from.idx, ry, lines, `reply at ${s.path}`);
    this.y = ry + STEP_GAP;
  }

  note(s) {
    const { font, x } = this;
    const [i, j] = s.over;
    const span = x[j] - x[i];
    const lines = wrap(s.note, i === j ? 28 : Math.max(28, Math.floor((span + 64) / 7.2)));
    const [tw] = textSize(lines, 12, font);
    const w = i === j ? tw + 16 : Math.max(span + 80, tw + 16);
    const h = lines.length * 15 + 16;
    const groups = [`note:${s.pid}`];
    const box = el(`n:${s.pid}`, "rectangle", (x[i] + x[j]) / 2 - w / 2, this.y, w, h, { bg: NOTE_FILL, rough: this.rough, groups });
    this.notes.push(box, boundText(box, `n:${s.pid}:lbl`, lines, 12, font, groups, { align: "left", valign: "top" }));
    this.y += h + STEP_GAP;
  }

  fragment(s) {
    const { font, x } = this;
    const groups = [`frag:${s.pid}`];
    const marked = this.mark();
    const top = this.y;
    const slot = this.frames.length;
    this.frames.push(null);
    this.y = top + FRAG_HEAD;
    const seps = [];
    s.branches.forEach((b, k) => {
      if (k > 0) {
        const sepY = this.y - STEP_GAP + 14;
        seps.push(sepY);
        this.y = sepY + 31;
      }
      this.walk(b.steps);
    });
    const bottom = this.y - STEP_GAP + FRAG_PAD;

    const boxes = this.since(marked).map(bbox);
    const touched = [...involved([s])];
    const iMin = Math.min(...touched);
    const [ow, oh] = textSize([s.fragment], 11, font);
    const tagW = ow + 14;
    const x0 = Math.min(Math.min(...boxes.map((b) => b[0])) - FRAG_PAD, x[iMin] - 18 - tagW);
    let x1 = Math.max(Math.max(...boxes.map((b) => b[2])), ...touched.map((i) => x[i] + 14)) + FRAG_PAD;
    // right of every bar open on the leftmost participant
    const guardX = Math.max(x[iMin] + 20, this.right(iMin) + 14);
    const guards = [];
    s.branches.forEach((b, k) => {
      if (b.guard === null) return;
      const label = `[${b.guard}]`;
      x1 = Math.max(x1, guardX + textSize([label], 12, font)[0] + 12);
      guards.push([k, label, k === 0 ? top + 2.5 : seps[k - 1] + 6]);
    });

    const frame = [
      el(`f:${s.pid}`, "rectangle", x0, top, x1 - x0, bottom - top, { stroke: GREY, groups }),
      el(`f:${s.pid}:tag`, "rectangle", x0, top, tagW, 20, { stroke: GREY, bg: TAG_FILL, groups }),
      text(`f:${s.pid}:op`, [s.fragment], x0 + 7, top + 10 - oh / 2, 11, font, { align: "left", groups }),
    ];
    seps.forEach((sepY, k) => {
      frame.push(linear(`f:${s.pid}:s${k + 1}`, "line", [[x0, sepY], [x1, sepY]], { stroke: GREY, ss: "dashed", groups }));
    });
    this.frames[slot] = frame;
    this.texts.push({ what: `'${s.fragment}' tag of ${s.path}`, box: [x0, top, x0 + tagW, top + 20] });
    // guards go with the arrows, so that no bar covers them
    for (const [k, label, gy] of guards) {
      this.put(`f:${s.pid}:g${k}`, [label], 12, MUTED, groups, gy, { left: guardX }, `guard ${label} of ${s.path}`);
    }
    this.y = bottom + STEP_GAP;
  }

  // ---- the finished layout

  /**
   * Text on an activation bar: a message that crosses a participant while it is mid-call puts its label over that
   * participant's bar. Everything else is kept apart by construction: steps never share a row, and each label sits
   * between the ends of its arrow.
   */
  barWarnings() {
    const bars = this.bars.map(bbox);
    const warnings = [];
    for (const { what, box } of this.texts) {
      const ink = [box[0] + INK_SLACK, box[1] + INK_SLACK, box[2] - INK_SLACK, box[3] - INK_SLACK];
      if (bars.some((b) => overlaps(ink, b))) {
        warnings.push(`${what} runs over an activation bar: reorder participants so the message does not cross one that is mid-call, or shorten the text`);
      }
    }
    return warnings;
  }

  // ---- output

  assemble() {
    const { norm, P, x, heads, font, rowH } = this;
    const endY = this.y - STEP_GAP + TAIL;
    const els = [];
    for (const g of this.bands) {
      els.push(
        el(`g:${g.id}`, "rectangle", g.x0, -rowH - 30, g.x1 - g.x0, endY + rowH + 30 + 12, { stroke: BAND_STROKE, bg: BAND_FILL, roundness: { type: 3 } }),
        text(`g:${g.id}:lbl`, [g.label], g.x0 + 10, -rowH - 24, 12, font, { align: "left", color: MUTED }),
      );
    }
    const offsets = heads.map((h) => -(rowH - h.h) / 2);
    P.forEach((p, i) => {
      els.push(linear(`p:${p.id}:life`, "line", [[x[i], offsets[i]], [x[i], endY]], { stroke: GREY, ss: "dashed", groups: [`grp:${p.id}`] }));
    });
    els.push(...this.frames.flat(), ...this.bars, ...this.arrows, ...this.notes);
    heads.forEach((h, i) => {
      shift(h.els, x[i], offsets[i]);
      els.push(...h.els);
    });
    const boxes = els.map(bbox);
    const dx = MARGIN - Math.min(...boxes.map((b) => b[0]));
    const dy = MARGIN + (norm.title ? TITLE_H : 0) - Math.min(...boxes.map((b) => b[1]));
    shift(els, dx, dy);
    if (norm.title) els.unshift(text("title", [norm.title], MARGIN, MARGIN, 28, font, { align: "left" }));
    finalize(els);
    return sceneFile(els);
  }
}

/** Lay out a spec. Returns { scene, warnings }; throws SpecError listing every problem in an invalid spec. */
export function build(spec) {
  const [norm, errors] = normalize(spec);
  if (errors.length) throw new SpecError(errors);
  const builder = new Builder(norm);
  const scene = builder.run();
  return { scene, warnings: [...lint(norm), ...builder.warnings] };
}

// --------------------------------------------------------------------------- CLI

/** Messages in a raw spec; tolerates malformed input, because the summary line runs on the spec as written. */
function countMessages(steps) {
  if (!Array.isArray(steps)) return 0;
  let n = 0;
  for (const s of steps) {
    if (!isObject(s)) continue;
    if (has(s, "message")) n += 1 + countMessages(s.steps);
    else if (has(s, "fragment") && Array.isArray(s.branches)) for (const b of s.branches) if (isObject(b)) n += countMessages(b.steps);
  }
  return n;
}

function cmdKinds() {
  for (const kind of KINDS) out(`participant\t${kind}\t${SHAPES[kind]}`);
  out("message\tsync\tsolid line, filled head: the sender waits");
  out("message\tasync\tsolid line, open head: the sender does not wait");
  out("message\treply\tdashed line, open head");
  for (const f of FRAGMENTS) out(`fragment\t${f}\t${FRAGMENT_MEANING[f]}`);
  for (const [name, l] of Object.entries(LEVELS)) out(`level\t${name}\t${l.participants} participants\t${l.messages} messages\t${l.shows}`);
  return 0;
}

const PROG = "sequence_excalidraw.mjs";
const CLI = {
  prog: PROG,
  description: DESCRIPTION,
  commands: {
    build: buildCommand(
      PROG,
      build,
      (spec) => `${(spec.participants ?? []).length} participants, ${countMessages(spec.steps ?? [])} messages`,
      "exit 1 when there are warnings (the abstraction lint, text on an activation bar)",
    ),
    kinds: {
      summary: "list participant kinds, message kinds, fragments and levels",
      usage: `usage: ${PROG} kinds [-h]`,
      help: [],
      options: {},
      positional: [],
      defaults: () => ({}),
      run: cmdKinds,
    },
  },
};

/** Run the CLI on `argv` (without the node and script paths); returns the exit code. */
export const main = (argv = process.argv.slice(2)) => runCli(CLI, argv);

const invoked = process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === SCRIPT;
if (invoked) process.exitCode = main();
