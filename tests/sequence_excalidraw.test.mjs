import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(HERE, "..", "skills", "excalidraw-sequence");
const seq = await import(new URL("../skills/excalidraw-sequence/scripts/sequence_excalidraw.mjs", import.meta.url).href);
const kit = await import(new URL("../skills/excalidraw-sequence/scripts/excalidraw_scene.mjs", import.meta.url).href);
const EXAMPLE = path.join(SKILL_DIR, "examples", "checkout.spec.json");

const readText = (file) => fs.readFileSync(file, "utf8");

function byId(scene) {
  return Object.fromEntries(scene.elements.map((el) => [el.id, el]));
}

function bbox(el) {
  if (Array.isArray(el.points)) {
    const xs = el.points.map((p) => el.x + p[0]);
    const ys = el.points.map((p) => el.y + p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [el.x, el.y, el.x + el.width, el.y + el.height];
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sequence-excalidraw-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Run the CLI with stdout/stderr captured. */
function runCaptured(argv) {
  const stdout = [];
  const stderr = [];
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;
  process.stdout.write = (chunk) => {
    stdout.push(String(chunk));
    return true;
  };
  process.stderr.write = (chunk) => {
    stderr.push(String(chunk));
    return true;
  };
  try {
    return { code: seq.main(argv), stdout: stdout.join(""), stderr: stderr.join("") };
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
}

/** Seven participants of all six kinds, a group, autonumbering, and every kind of step. */
const FEATURES = {
  title: "Refund — every feature",
  level: "component",
  autonumber: true,
  groups: [{ id: "platform", label: "Our platform" }],
  participants: [
    { id: "user", kind: "actor", label: "Support agent" },
    { id: "api", kind: "service", label: "API Gateway", group: "platform" },
    { id: "svc", kind: "service", label: "Refund Service", group: "platform" },
    { id: "rules", kind: "component", label: "RefundPolicy", group: "platform" },
    { id: "db", kind: "datastore", label: "refunds DB", group: "platform" },
    { id: "q", kind: "queue", label: "refunds.approved" },
    { id: "psp", kind: "external", label: "Payment Provider" },
  ],
  steps: [
    {
      from: "user",
      to: "api",
      message: "Request refund",
      reply: "Refund status",
      steps: [
        {
          from: "api",
          to: "svc",
          message: "Create refund",
          reply: "refund id + state",
          steps: [
            { from: "svc", to: "svc", message: "Validate request", detail: "amount, currency, order state" },
            { from: "svc", to: "rules", message: "Evaluate policy for this order", reply: "auto-approve | manual review" },
            {
              fragment: "alt",
              branches: [
                {
                  guard: "auto-approve",
                  steps: [
                    { from: "svc", to: "db", message: "Save refund (APPROVED)" },
                    {
                      fragment: "loop",
                      branches: [
                        {
                          guard: "each payment on the order",
                          steps: [{ from: "svc", to: "psp", message: "Refund payment", detail: "idempotency key = refund id", reply: "refunded" }],
                        },
                      ],
                    },
                    { from: "svc", to: "q", kind: "async", message: "RefundApproved" },
                  ],
                },
                {
                  guard: "manual review",
                  steps: [
                    { from: "svc", to: "db", message: "Save refund (PENDING)" },
                    { note: "A reviewer picks it up from the back office queue", over: ["svc", "db"] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      fragment: "par",
      branches: [
        {
          steps: [
            {
              from: "q",
              to: "svc",
              kind: "async",
              message: "RefundApproved",
              steps: [{ from: "svc", to: "svc", message: "Send confirmation email", detail: "after commit" }],
            },
          ],
        },
        { guard: "ledger", steps: [{ from: "psp", to: "api", kind: "async", message: "Webhook: refund settled" }] },
      ],
    },
    { note: "Settlement arrives hours later", over: "psp" },
  ],
};

const svc = (id) => ({ id, kind: "service", label: id.toUpperCase() });
const call = (from, to, message = "Call", extra = {}) => ({ from, to, message, ...extra });
/** A titled spec at `level` between participants a and b (plus `more`), warning-free unless `extra` changes that. */
const tiny = (extra = {}) => ({
  title: "T",
  level: "service",
  participants: [svc("a"), svc("b")],
  steps: [call("a", "b")],
  ...extra,
});
const untitled = () => {
  const spec = tiny();
  delete spec.title;
  return spec;
};
const warningsOf = (spec) => seq.build(spec).warnings;

test("example outputs are current", () => {
  const { scene, warnings } = seq.build(kit.loadSpec(EXAMPLE));
  assert.deepEqual(warnings, []);
  assert.equal(kit.dumpJson(scene), readText(path.join(SKILL_DIR, "examples", "checkout.excalidraw")));
  assert.equal(kit.renderSvg(scene), readText(path.join(SKILL_DIR, "examples", "checkout.svg")));
});

test("scene invariants", () => {
  const { scene } = seq.build(FEATURES);
  const els = scene.elements;
  const ids = els.map((el) => el.id);
  assert.equal(ids.length, new Set(ids).size);
  const found = byId(scene);
  let bound = 0;
  for (const [i, el] of els.entries()) {
    for (const n of [el.x, el.y, el.width, el.height, ...(el.points ?? []).flat()]) assert.ok(Number.isInteger(n), `${el.id}: ${n}`);
    if (el.points) assert.deepEqual(el.points[0], [0, 0], el.id);
    if (el.type === "text" && el.containerId) {
      const container = found[el.containerId];
      assert.ok(container.boundElements.some((ref) => ref.type === "text" && ref.id === el.id), el.id);
      assert.equal(els[i - 1], container, `${el.id} must follow its container`);
      assert.ok(el.width <= container.width - 10, el.id);
      assert.ok(el.height <= container.height - 10, el.id);
      bound += 1;
    }
  }
  assert.ok(bound >= 7 + 2); // every head, and the notes
  assert.equal(found["m:0:lbl"].text, "1. Request refund");
  assert.equal(found["m:0:r:lbl"].text, "Refund status"); // replies are not numbered
});

test("layout", () => {
  const { scene } = seq.build(FEATURES);
  const els = scene.elements;
  const found = byId(scene);

  const lifelines = FEATURES.participants.map((p) => found[`p:${p.id}:life`].x);
  assert.ok(lifelines.every((x, i) => i === 0 || x > lifelines[i - 1]), lifelines.join(" "));

  // every message and reply, in document order, ends lower than the one before
  const arrows = els.filter((el) => el.type === "arrow");
  assert.ok(arrows.length >= 15);
  let previous = -Infinity;
  for (const a of arrows) {
    const end = a.y + a.points.at(-1)[1];
    assert.ok(end > previous, `${a.id} is not below the arrow before it`);
    previous = end;
    if (a.points.length === 2) assert.equal(a.points[1][1], 0, `${a.id} must be horizontal`);
  }

  // a label lies between the two ends of its arrow
  for (const el of els) {
    const m = /^(m:[\d.]+(?::r)?):(lbl|det)$/.exec(el.id);
    if (!m) continue;
    const a = found[m[1]];
    if (a.points.length !== 2) continue; // a self-message's label is beside its loop
    const [lo, hi] = [a.x, a.x + a.points[1][0]].sort((p, q) => p - q);
    assert.ok(el.x >= lo && el.x + el.width <= hi, `${el.id} sticks out of ${a.id}`);
  }

  // an activation bar runs from its call to its reply
  const bars = els.filter((el) => el.id.endsWith(":act"));
  assert.ok(bars.length >= 5);
  for (const bar of bars) {
    const callId = bar.id.slice(0, -":act".length);
    const callArrow = found[callId];
    assert.equal(bar.y, callArrow.y + callArrow.points.at(-1)[1], bar.id);
    const reply = found[`${callId}:r`];
    if (reply) assert.ok(Math.abs(bar.y + bar.height - reply.y) <= 1, bar.id);
  }

  // a fragment frame contains everything drawn inside it
  const frames = els.filter((el) => /^f:[\d.]+$/.test(el.id));
  assert.equal(frames.length, 3);
  for (const frame of frames) {
    const pid = frame.id.slice(2);
    // the steps, notes and frames nested in it
    const inside = els.filter((el) => /^[mnf]:/.test(el.id) && el.id.slice(2).startsWith(`${pid}.`) && !el.id.endsWith(":bg"));
    assert.ok(inside.length > 0, frame.id);
    for (const el of inside) {
      const [x0, y0, x1, y1] = bbox(el);
      assert.ok(frame.x <= x0 && frame.y <= y0 && x1 <= frame.x + frame.width && y1 <= frame.y + frame.height, `${el.id} is outside ${frame.id}`);
    }
  }

  // a lifeline runs through no text: a label it crosses has a mask right before it, one it does not cross has none
  let masked = 0;
  let clear = 0;
  for (const [i, el] of els.entries()) {
    if (!/^(m:[\d.]+(:r)?:(lbl|det)|f:[\d.]+:g\d+)$/.test(el.id)) continue;
    const crossed = lifelines.some((x) => x > el.x - 2 && x < el.x + el.width + 2);
    if (crossed) {
      assert.equal(els[i - 1].id, `${el.id}:bg`, el.id);
      masked += 1;
    } else {
      assert.ok(!(`${el.id}:bg` in found), el.id);
      clear += 1;
    }
  }
  assert.ok(masked > 0 && clear > 0, `${masked} masked, ${clear} clear`);
});

test("validation messages", () => {
  const spec = {
    groups: [{ id: "g", label: "G" }],
    participants: [
      { id: "a", kind: "service", label: "A", group: "g" },
      { id: "b", kind: "service", label: "B" },
      { id: "c", kind: "service", label: "C", group: "g" },
      { id: "r", kind: "robot", label: "R" },
    ],
    steps: [
      call("a", "nope"),
      call("a", "b", "Do it", { steps: [call("c", "a", "Wrong sender")] }),
      { reply: "late" },
      { fragment: "alt", branches: [{ guard: "g", steps: [call("a", "b")] }] },
    ],
  };
  const errors = seq.validate(spec);
  for (const expected of [
    "missing level: one of system, service, component",
    "unknown kind 'robot' for participant 'r'",
    "steps[0]: unknown participant 'nope'",
    "steps[1].steps[0]: from must be 'b', the participant handling 'Do it'",
    "steps[2]: reply outside a message: nest it under the message it answers",
    "steps[3]: 'alt' needs at least 2 branches; use 'opt' for one",
    "group 'g': members must be adjacent in participants",
  ]) {
    assert.ok(errors.includes(expected), expected);
  }
  let thrown;
  try {
    seq.build(spec);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof kit.SpecError);
  assert.deepEqual(thrown.errors, errors);
  assert.deepEqual(seq.validate(kit.loadSpec(EXAMPLE)), []);
});

test("a reply is only valid where it answers a message that can reply", () => {
  const errors = seq.validate(
    tiny({
      steps: [
        call("a", "b", "Fire", { kind: "async", steps: [{ reply: "nope" }] }),
        call("a", "b", "Ask", { reply: "ok" }),
        call("b", "b", "Think", { reply: "never" }),
        call("a", "b", "Publish", { kind: "async", reply: "never" }),
      ],
    }),
  );
  assert.deepEqual(errors, [
    "steps[0].steps[0]: 'Fire' takes no reply",
    "steps[2]: a self-message takes no reply",
    "steps[3]: an async message takes no reply",
  ]);
});

test("abstraction warnings", () => {
  const chain = (n) => ({
    participants: Array.from({ length: n }, (_, i) => svc(`p${i}`)),
    steps: Array.from({ length: n - 1 }, (_, i) => call(`p${i}`, `p${i + 1}`)),
  });
  const nest = (ids) => ids.slice(0, -1).reduceRight((inner, id, i) => [call(id, ids[i + 1], "Call", { steps: inner })], []);
  const opt = (guard, steps) => ({ fragment: "opt", branches: [{ guard, steps }] });
  const cases = [
    ["no title", untitled(), ["no title: name the scenario this diagram shows"]],
    ["too many participants", tiny(chain(8)), ["8 participants at level 'service' (limit 7): split the scenario or go one level up"]],
    [
      "too many messages",
      tiny({ steps: Array.from({ length: 17 }, () => call("a", "b")) }),
      ["17 messages at level 'service' (limit 15): split the scenario or go one level up"],
    ],
    [
      "a kind the level does not show",
      tiny({ level: "system", participants: [{ id: "a", kind: "actor", label: "A" }, svc("b"), { id: "d", kind: "datastore", label: "D" }], steps: [call("a", "b"), call("b", "d")] }),
      ["participant 'd' is a datastore: level 'system' shows actors, systems and external systems"],
    ],
    ["no component at component level", tiny({ level: "component" }), ["level 'component' has no participant of kind 'component'"]],
    ["empty group", tiny({ groups: [{ id: "g" }] }), ["group 'g' has no members"]],
    ["unused participant", tiny({ participants: [svc("a"), svc("b"), svc("c")] }), ["participant 'c' takes part in no step"]],
    [
      "long label",
      tiny({ steps: [call("a", "b", "x".repeat(52))] }),
      ['steps[0]: message label is 52 characters (limit 40): move detail to "detail" or a note'],
    ],
    [
      "protocol at system level",
      tiny({ level: "system", steps: [call("a", "b", "POST /orders")] }),
      ["steps[0]: 'POST /orders' is protocol detail at level 'system': name the business intent"],
    ],
    [
      "a call at system level",
      tiny({ level: "system", steps: [call("a", "b", "charge(card)")] }),
      ["steps[0]: 'charge(card)' is protocol detail at level 'system': name the business intent"],
    ],
    [
      "a call at service level",
      tiny({ steps: [call("a", "b", "repo.save(order)")] }),
      ["steps[0]: 'repo.save(order)' reads as an in-process call: level 'service' shows calls between deployables"],
    ],
    [
      "self-message at system level",
      tiny({ level: "system", steps: [call("a", "b"), call("b", "b", "Think")] }),
      ["steps[1]: self-message at level 'system': internal steps are invisible at this level, use a note"],
    ],
    [
      "crossing lifelines",
      tiny({ participants: chain(5).participants, steps: [...chain(4).steps, call("p0", "p4")] }),
      ["steps[3]: 'p0 -> p4' crosses 3 lifelines: reorder participants so the two sit closer"],
    ],
    [
      "a reply as a separate message",
      tiny({ steps: [call("a", "b", "Get price"), call("b", "a", "Price")] }),
      [`steps[1]: 'b -> a' reads as the reply to steps[0] ('Get price'): move it to that step's "reply" and nest what happens in between under its "steps"`],
    ],
    [
      "calls nested too deep",
      tiny({ participants: chain(6).participants, steps: nest(["p0", "p1", "p2", "p3", "p4", "p5"]) }),
      ["steps[0].steps[0].steps[0].steps[0].steps[0]: calls nested 5 deep (limit 4): split the scenario"],
    ],
    [
      "fragments nested too deep",
      tiny({ steps: [opt("x", [opt("y", [opt("z", [call("a", "b")])])])] }),
      ["steps[0].branches[0].steps[0].branches[0].steps[0]: fragments nested 3 deep (limit 2): split the scenario"],
    ],
  ];
  for (const [name, spec, expected] of cases) assert.deepEqual(warningsOf(spec), expected, name);
  assert.deepEqual(warningsOf(tiny()), []);
});

test("the checkout example is too detailed for the system level", () => {
  const spec = { ...kit.loadSpec(EXAMPLE), level: "system" };
  assert.deepEqual(warningsOf(spec), [
    "6 participants at level 'system' (limit 5): split the scenario or go one level up",
    "participant 'db' is a datastore: level 'system' shows actors, systems and external systems",
    "participant 'topic' is a queue: level 'system' shows actors, systems and external systems",
    "steps[0].steps[0]: 'POST /orders' is protocol detail at level 'system': name the business intent",
  ]);
});

test("a label over the bar of a participant that is mid-call is a warning, reordering clears it", () => {
  // a -> c, c -> d, d -> b: while d calls b, c is mid-call and sits between them
  const spec = tiny({
    participants: ["a", "b", "c", "d"].map(svc),
    steps: [call("a", "c", "Start", { steps: [call("c", "d", "Relay", { steps: [call("d", "b", "Notify")] })] })],
  });
  assert.deepEqual(warningsOf(spec), [
    "label of steps[0].steps[0].steps[0] runs over an activation bar: reorder participants so the message does not cross one that is mid-call, or shorten the text",
  ]);
  assert.deepEqual(warningsOf({ ...spec, participants: ["a", "c", "d", "b"].map(svc) }), []);
});

test("a guard sits right of every bar open on the participant its fragment starts at", () => {
  const fragment = { fragment: "opt", branches: [{ guard: "retry", steps: [{ note: "again", over: "b" }] }] };
  const self = (message, steps) => call("b", "b", message, { steps });
  const spec = tiny({ steps: [call("a", "b", "M1", { steps: [self("M2", [self("M3", [self("M4", [fragment])])])] })] });
  const { scene, warnings } = seq.build(spec);
  assert.deepEqual(warnings, []);
  const found = byId(scene);
  const bars = ["0", "0.0", "0.0.0", "0.0.0.0"].map((pid) => found[`m:${pid}:act`]);
  const guard = found["f:0.0.0.0.0:g0"];
  for (const bar of bars) assert.ok(guard.x >= bar.x + bar.width, `${bar.id} runs under the guard`);
});

test("CLI exit codes", () => {
  withTempDir((dir) => {
    const bad = path.join(dir, "bad.spec.json");
    fs.writeFileSync(bad, JSON.stringify({ participants: [] }));
    let run = runCaptured(["build", bad]);
    assert.equal(run.code, 2);
    assert.ok(run.stderr.includes("error: missing level: one of system, service, component"));
    assert.ok(run.stderr.includes("error: participants must be a non-empty array"));
    assert.ok(!fs.existsSync(path.join(dir, "bad.excalidraw")));

    const good = path.join(dir, "good.spec.json");
    fs.writeFileSync(good, readText(EXAMPLE));
    run = runCaptured(["build", good, "--check"]);
    assert.equal(run.code, 0);
    assert.equal(run.stdout, "ok: 6 participants, 5 messages, 0 warnings\n");
    assert.ok(!fs.existsSync(path.join(dir, "good.excalidraw")));
    run = runCaptured(["build", good]);
    assert.equal(run.code, 0);
    assert.ok(run.stdout.includes(`wrote ${path.join(dir, "good.excalidraw")} (56 elements, 6 participants, 5 messages)`));
    assert.equal(JSON.parse(readText(path.join(dir, "good.excalidraw"))).type, "excalidraw");
    assert.ok(readText(path.join(dir, "good.svg")).startsWith("<svg"));

    const untitledPath = path.join(dir, "untitledPath.json");
    fs.writeFileSync(untitledPath, JSON.stringify(untitled()));
    run = runCaptured(["build", untitledPath, "--no-svg", "--strict"]);
    assert.equal(run.code, 1);
    assert.ok(run.stderr.includes("warning: no title: name the scenario this diagram shows"));
    assert.ok(!fs.existsSync(path.join(dir, "untitledPath.svg")));
    assert.equal(runCaptured(["build", untitledPath, "--no-svg"]).code, 0);
  });
  const run = runCaptured(["kinds"]);
  assert.equal(run.code, 0);
  assert.ok(run.stdout.includes("level\tservice\t7 participants\t15 messages"));
  assert.ok(run.stdout.includes("participant\tdatastore\tcylinder"));
});

test("PNG export failure exits 3 and keeps the scene", () => {
  withTempDir((dir) => {
    const spec = path.join(dir, "good.spec.json");
    fs.writeFileSync(spec, readText(EXAMPLE));
    const missing = path.join(dir, "no-such-chrome");
    const saved = process.env.CHROME;
    process.env.CHROME = missing;
    try {
      const run = runCaptured(["build", spec, "--no-svg", "--png"]);
      assert.equal(run.code, 3);
      assert.ok(run.stderr.includes(`error: png export failed: CHROME points at ${missing}, which does not exist`), run.stderr);
    } finally {
      if (saved === undefined) delete process.env.CHROME;
      else process.env.CHROME = saved;
    }
    assert.ok(fs.existsSync(path.join(dir, "good.excalidraw")));
    assert.ok(!fs.existsSync(path.join(dir, "good.png")));
  });
});
