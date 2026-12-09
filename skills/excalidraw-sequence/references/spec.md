# Spec reference — `sequence_excalidraw.mjs`

The spec is a single JSON object. It is the source of truth: the `.excalidraw` scene and the preview SVG are derived from it.

```
node <skill-dir>/scripts/sequence_excalidraw.mjs build examples/checkout.spec.json
```

`<skill-dir>` is the directory the skill is installed in (`skills/excalidraw-sequence` in the https://github.com/jamescarr/diagram-skill repo). The script needs Node 22 or later and has no dependencies.

## Contents

- [File shape](#file-shape)
- [Top level](#top-level)
- [style](#style)
- [participants](#participants)
- [groups](#groups)
- [steps](#steps)
- [Levels](#levels)
- [Layout rules](#layout-rules)
- [Validation messages](#validation-messages)
- [Warnings](#warnings)
- [Element ids](#element-ids)
- [Hand edits](#hand-edits)
- [CLI](#cli)
- [Worked example](#worked-example)

## File shape

```json
{
  "title": "Checkout — place an order",
  "level": "service",
  "style": {"font": "excalifont", "sketchy": true},
  "autonumber": false,
  "groups": [{"id": "platform", "label": "Our platform"}],
  "participants": [{"id": "orders", "kind": "service", "label": "Order Service", "group": "platform"}],
  "steps": []
}
```

`level` and `participants` are required. Every other field has a default. Unknown keys in the spec, in `style`, in `participants[i]`, in `groups[i]`, in a step and in a fragment branch are errors: `unknown key 'x' in spec`, `unknown key 'x' in steps[3]`.

## Top level

| Field | Type | Default | Meaning |
|---|---|---|---|
| `title` | string | none (a [warning](#warnings)) | The scenario; drawn 28px at the top left. |
| `level` | `system` \| `service` \| `component` | **required** | Abstraction level; drives the [lint](#warnings). |
| `style` | object | `{"font": "excalifont", "sketchy": true}` | Rendering style (below). |
| `autonumber` | bool | `false` | Prefix each message label with `1. `, `2. ` … in document order (depth-first). Replies are not numbered. |
| `groups` | array | `[]` | A tinted band behind adjacent participants. |
| `participants` | array | **required, non-empty** | The lifelines, left to right. |
| `steps` | array | `[]` | What happens, top to bottom. |

## style

| Field | Type | Default | Values |
|---|---|---|---|
| `font` | string | `excalifont` | `excalifont` (Excalifont, fontFamily 5), `helvetica` (2), `cascadia` (Cascadia Code, monospace, 3). |
| `sketchy` | bool | `true` | `true` = roughness 1 on heads, arrows, activation bars and notes (the hand-drawn look). `false` = roughness 0 everywhere. Lifelines, fragments, label masks and group bands are always roughness 0. |

## participants

```json
{"id": "orders", "kind": "service", "label": "Order Service", "group": "platform"}
```

| Field | Type | Default | Rules |
|---|---|---|---|
| `id` | string | required | Unique; characters `[A-Za-z0-9_.:-]+`. Used in element ids (`p:<id>`) and in steps. |
| `kind` | string | required | One of the kinds below. No aliases. |
| `label` | string | required | The text in the head. |
| `group` | string | none | Id of an entry in `groups`. Members of one group must be adjacent in `participants`. |

| `kind` | Head | Label px / wrap | Width | Height | Fill |
|---|---|---|---|---|---|
| `actor` | ellipse | 14 / 14 | `max(120, ceil(tw*1.42)+24)` | `max(56, ceil(th*1.42)+16)` | `#e7f5ff` |
| `service` | rounded rectangle | 16 / 18 | `max(140, tw+32)` | `max(56, th+20)` | `#fff3bf` |
| `external` | dashed rounded rectangle | 16 / 18 | as `service` | as `service` | `#f8f9fa` |
| `datastore` | cylinder: bottom ellipse, body (8 below the top, carries the label), top ellipse | 14 / 16 | `max(120, tw+24)` | `bh+16`, `bh = max(40, th+16)` | `#d0ebff` |
| `queue` | pipe: body (carries the label) and a 24px cap ellipse 12px before its right end | 14 / 18 | `bw+12`, `bw = max(128, tw+36)` | `max(36, th+14)` | `#dee2e6` (cap `#f1f3f5`) |
| `component` | sharp rectangle | 14 / 18 | `max(120, tw+28)` | `max(48, th+20)` | `#d3f9d8` |

`tw` and `th` are the width and height of the wrapped label (see `excalidraw-format.md` → Text in the architecture skill's references). Heads are drawn with a 2px `#1e1e1e` stroke.

## groups

```json
{"id": "platform", "label": "Our platform"}
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id` | string | required | Referenced by `participants[i].group`. |
| `label` | string | the id | Drawn small and muted at the top left of the band. |

A group draws a band behind its members: from `GROUP_PAD` (20px) left of the first member's head to `GROUP_PAD` right of the last, from above the heads to below the lifelines. Two neighbouring participants in different groups are spaced `GROUP_PAD` further apart.

## steps

A step is one of four forms. The first of `message`, `fragment`, `note`, `reply` that the step has decides the form; the other keys are checked against it.

| Form | Keys | Meaning |
|---|---|---|
| message | `from`, `to`, `message` (required); `kind`: `sync` (default) or `async`; `detail`: string; `steps`: array; `reply`: string | An arrow `from → to`. `steps` is what `to` does while handling it; `reply` is the dashed return drawn after them. `from` equal to `to` is a self-message. |
| early reply | `reply` (the only key) | A dashed return of the nearest enclosing message, from its `to` back to its `from`. For alternative returns inside fragment branches. |
| fragment | `fragment`: `alt`, `opt`, `loop` or `par`; `branches`: array of `{guard?, steps}` | A frame around its branches. `alt` and `par` take at least 2 branches, `opt` and `loop` exactly 1. `guard` is required for `alt`, `opt` and `loop`, optional for `par`. A branch's `steps` is non-empty. |
| note | `note`: string; `over`: participant id, or `[id, id]` | A sticky note centred on one lifeline, or spanning two. |

**Structural rule.** Inside a message's `steps` — directly or through fragments — every message's `from` must be that message's `to`: the receiver does the work. Top-level messages may come from anyone. This is what makes activation bars and replies unambiguous.

**Paths.** Errors and warnings spell a step by its position: `steps[1].steps[0]` is the first step nested in the second top-level message; `steps[3].branches[1].steps[0]` is the first step of the second branch of the fourth top-level step.

`kind: "sync"` draws a filled arrowhead (the sender waits), `async` an open one (it does not). An `async` message and a self-message take no `reply`. A `detail` is drawn under the message label, smaller and muted.

## Levels

`level` is the audience's zoom. It limits what the diagram may show and how much; the build [warns](#warnings) when the spec leaves it.

| `level` | Participants | Messages | Shows |
|---|---|---|---|
| `system` | 5 | 10 | actors, systems and external systems (`actor`, `service`, `external`) |
| `service` | 7 | 15 | actors, services, stores, queues and external systems (all but `component`) |
| `component` | 7 | 15 | modules of one service and its direct collaborators (all kinds, at least one `component`) |

## Layout rules

The diagram is a row of heads over one dashed lifeline each; steps run down the page.

- **Heads.** All heads share one row as tall as the tallest; each is centred vertically in it and horizontally on its lifeline.
- **Lifeline spacing.** The gap between two neighbouring lifelines starts at `max(150, half the two head widths + 40, plus 20 across a group boundary)`. Every label then widens the gaps it spans until it fits: a message between two participants needs its widest line (label at 14px, `detail` at 12px) plus 56px; its `reply`, and an early reply, the reply label at 13px plus 56px; a self-message `50 + block + 48` between its lifeline and the next; a note over one participant half its width plus 20 on each side. Constraints are applied from the shortest span to the longest, in document order; a deficit is spread evenly over the gaps the constraint spans. Message and reply labels wrap at 28 characters, `detail` at 34.
- **Activation bars.** A message with a `reply` or with `steps` opens a 12px bar on its receiver from the arrow to the end of its steps or to the reply. Bars open on one participant stack 6px apart, to the right. Arrows leave and enter at bar edges, and at the lifeline where no bar is open.
- **The walk.** Steps are placed top to bottom. A message puts its label (and `detail`) directly above its arrow, centred between the arrow's two ends, and leaves 26px before the next step. A reply sits 4px under its label. A self-message is a 50×28 loop on the right of its lifeline with the label to the loop's right.
- **Fragments.** A fragment is a frame from its tag (the operator, left of the leftmost lifeline it touches) to just past the rightmost thing inside it, with `[guard]` text right of that lifeline and a dashed rule between branches. Frames nest; an inner frame is drawn over its outer one.
- **Notes.** A note over one participant is centred on its lifeline and as wide as its text; over two, it spans both lifelines with 40px to spare. Notes are 12px, wrapped, on a `#fff9db` sticky.
- **Label masks.** A label or guard that a lifeline would run through gets a white rectangle (`#f8f9fa` inside a group band) behind it.
- **Element order.** Group bands, lifelines, fragment frames, activation bars, arrows with their labels (and guards), notes, heads. Everything is then shifted so the content starts 40px from the top left (below the title).

The spacing constraints keep every label between the ends of its arrow, a lifeline that would run through text is masked, steps never share a row, and a guard sits right of the bars open on its fragment's leftmost participant. The one defect left to check is [text on an activation bar](#warnings), reported after the build.

## Validation messages

Errors are one per line, printed to stderr prefixed `error: `, exit code 2. Nothing is written when validation fails; every error is collected. `<path>` is a step path (see [steps](#steps)).

| Message | Cause |
|---|---|
| `spec must be a JSON object` | The file is valid JSON but not an object. |
| `unknown key 'x' in spec` / `in style` / `in participants[2]` / `in groups[0]` / `in <path>` / `in <path>.branches[1]` | Unknown field; a step's keys are checked against its form. |
| `title must be a string` · `autonumber must be true or false` · `style must be an object` · `style.sketchy must be true or false` · `unknown font 'x'` | Wrong type or value. |
| `missing level: one of system, service, component` · `unknown level 'x': one of system, service, component` | |
| `participants must be a non-empty array` · `participants[2]: missing or invalid id` · `participants[2] must be an object` · `duplicate participant id 'x'` | |
| `participant 'x': missing kind` · `unknown kind 'k' for participant 'x'` · `participant 'x': missing label` | |
| `groups must be a list` · `groups[1]: missing or invalid id` · `groups[1] must be an object` · `duplicate group id 'g'` · `participant 'x': unknown group 'g'` | |
| `group 'g': members must be adjacent in participants` | A non-member sits between two members. |
| `steps must be an array` · `<path>: steps must be an array` | |
| `<path>: a step needs one of 'message', 'fragment', 'note' or 'reply'` | None of the four keys. |
| `<path>: missing 'from'` · `<path>: missing 'to'` · `<path>: unknown participant 'x'` | Also for a note's `over`. |
| `<path>: message must be a non-empty string` · `<path>: detail must be a string` · `<path>: reply must be a non-empty string` | |
| `<path>: unknown message kind 'k': one of sync, async` | |
| `<path>: a self-message takes no reply` · `<path>: an async message takes no reply` | `reply` on a message whose `from` equals `to`, or whose `kind` is `async`. |
| `<path>: from must be 'orders', the participant handling 'POST /orders'` | The structural rule. |
| `<path>: reply outside a message: nest it under the message it answers` | An early reply with no enclosing message. |
| `<path>: 'OrderPlaced' takes no reply` | An early reply whose enclosing message is async or a self-message. |
| `<path>: unknown fragment 'x': one of alt, opt, loop, par` · `<path>: branches must be a non-empty array` | |
| `<path>: 'alt' needs at least 2 branches; use 'opt' for one` · `<path>: 'par' needs at least 2 branches` · `<path>: 'opt' takes exactly 1 branch` · `<path>: 'loop' takes exactly 1 branch` | |
| `<path>.branches[0]: missing guard` · `<path>.branches[0]: guard must be a string` · `<path>.branches[0]: steps must be a non-empty array` · `<path>.branches[0] must be an object` | |
| `<path>: note must be a non-empty string` · `<path>: missing 'over'` · `<path>: over must be a participant id or a pair of ids` | |

## Warnings

Warnings are printed to stderr prefixed `warning: `; they do not stop the build, and `--strict` turns them into exit code 1. Most are about the diagram's level and structure. They come in this order: diagram-wide first, then per step in document order (a step before the steps nested in it), then the text on bars.

Limits: a message label of at most 40 characters, a message crossing at most 2 lifelines, calls nested at most 4 deep, fragments nested at most 2 deep. "Messages" counts message steps; replies are not counted.

| Warning | When |
|---|---|
| `no title: name the scenario this diagram shows` | `title` missing or empty. |
| `8 participants at level 'service' (limit 7): split the scenario or go one level up` | More participants than the [level](#levels) allows. |
| `17 messages at level 'service' (limit 15): split the scenario or go one level up` | More messages than the level allows. |
| `participant 'db' is a datastore: level 'system' shows actors, systems and external systems` | A participant kind the level does not show; one per participant. |
| `level 'component' has no participant of kind 'component'` | |
| `group 'g' has no members` | |
| `participant 'x' takes part in no step` | Not the `from` or `to` of any message and not in any note's `over`. |
| `<path>: message label is 52 characters (limit 40): move detail to "detail" or a note` | |
| `<path>: 'POST /orders' is protocol detail at level 'system': name the business intent` | Level `system`, and the message starts with an HTTP or SQL verb (`GET POST PUT PATCH DELETE HEAD OPTIONS SELECT INSERT UPDATE UPSERT`) or looks like a call (`name(…)`). |
| `<path>: 'repo.save(order)' reads as an in-process call: level 'service' shows calls between deployables` | Level `service`, and the message looks like a call (`name(…)`). |
| `<path>: self-message at level 'system': internal steps are invisible at this level, use a note` | |
| `<path>: 'web -> topic' crosses 3 lifelines: reorder participants so the two sit closer` | More than 2 lifelines between the two participants. |
| `<path>: 'orders -> web' reads as the reply to steps[0] ('POST /orders'): move it to that step's "reply" and nest what happens in between under its "steps"` | A sync message `B → A` with no `steps` and no `reply`, where the nearest earlier sibling between the same two participants is a sync `A → B` without a `reply`. |
| `<path>: calls nested 5 deep (limit 4): split the scenario` | Reported on each message at depth 5. |
| `<path>: fragments nested 3 deep (limit 2): split the scenario` | Reported on each fragment at depth 3. |
| `label of <path> runs over an activation bar: reorder participants so the message does not cross one that is mid-call, or shorten the text` | A label, `detail`, reply label, guard or fragment tag overlaps the bar of a participant that is mid-call: typically a message that crosses it. One warning per text, named `label of`, `detail of`, `reply of` (`reply at` for an early reply), `guard [g] of` or `'alt' tag of` the step. |

## Element ids

Ids follow the architecture skill's scheme (see its `references/excalidraw-format.md` for the element base keys, text sizing, fonts and the invariants). `<p>` is a step's id path — its indices dot-joined (`1.0`, `3.1.0`).

| Element | Id | `groupIds` |
|---|---|---|
| title | `title` | none |
| head box | `p:<participant>` | `grp:<participant>` |
| head label | `p:<participant>:lbl` | `grp:<participant>` |
| head extra parts (cylinder ellipses, pipe cap) | `p:<participant>:i0`, `p:<participant>:i1` | `grp:<participant>` |
| lifeline | `p:<participant>:life` | `grp:<participant>` |
| group band, its label | `g:<group>`, `g:<group>:lbl` | none |
| message arrow, label, detail | `m:<p>`, `m:<p>:lbl`, `m:<p>:det` | `msg:<p>` |
| activation bar | `m:<p>:act` | `msg:<p>` |
| reply arrow, label | `m:<p>:r`, `m:<p>:r:lbl` | `msg:<p>:r` |
| early reply arrow, label | `m:<p>`, `m:<p>:lbl` | `msg:<p>` |
| label mask | `<label id>:bg` | the label's |
| fragment frame, tag, operator | `f:<p>`, `f:<p>:tag`, `f:<p>:op` | `frag:<p>` |
| fragment rule before branch *k* | `f:<p>:s<k>` | `frag:<p>` |
| guard of branch *k* | `f:<p>:g<k>` | `frag:<p>` |
| note, its text | `n:<p>`, `n:<p>:lbl` | `note:<p>` |

## Hand edits

- Arrows are not bound to anything: a lifeline is a line, and Excalidraw binds arrows to shapes only. Dragging a participant moves its head, not its messages.
- Text in a head or a note is bound to its container and follows it in the file; keep both directions of that link, and keep the text within the container minus 10px (see the invariants in the architecture skill's `excalidraw-format.md`).
- Edit the spec and rebuild: a rebuild overwrites hand edits.

## CLI

```
node sequence_excalidraw.mjs build SPEC [-o OUT.excalidraw] [--svg OUT.svg | --no-svg] [--png [OUT.png]] [--check] [--strict]
node sequence_excalidraw.mjs kinds
```

**build** — validate, lay out, write the scene and (by default) the preview.

- `-o` defaults to the spec path with `.spec.json` or `.json` replaced by `.excalidraw`.
- The SVG defaults next to the scene; `--no-svg` skips it.
- `--check` validates and lints, prints errors and warnings plus `ok: <p> participants, <m> messages, <w> warnings`, writes nothing.
- `--png` also exports a PNG rendered by Excalidraw itself, the scene embedded (default: next to the scene); it needs Chrome or Chromium (`CHROME` overrides the lookup) and network access to esm.sh.
- Exit `0` success; `1` warnings with `--strict`; `2` spec or usage errors, or Node older than 22; `3` the PNG export failed (the scene was written). Warnings are prefixed `warning: `.
- Success prints `wrote <out> (<n> elements, <p> participants, <m> messages)` and `wrote <svg>`.

**kinds** — print the live tables, tab separated: `participant<TAB>kind<TAB>shape`, `message<TAB>sync|async|reply<TAB>…`, `fragment<TAB>name<TAB>meaning`, `level<TAB>name<TAB>N participants<TAB>N messages<TAB>shows`.

## Worked example

`examples/checkout.spec.json` — 6 participants, 5 messages, one `alt`, no warnings. The customer's `Place order` stays open (its reply is the last thing drawn) while the web app calls the order service, which authorizes the payment and then branches: on success it saves the order with its outbox row, publishes `OrderPlaced` without waiting, and returns `201 Created`; on a decline it returns `402 Payment Required`. The note records who consumes the event.

```json
{
  "title": "Checkout — place an order",
  "level": "service",
  "participants": [
    {"id": "customer", "kind": "actor", "label": "Customer"},
    {"id": "web", "kind": "service", "label": "Web App"},
    {"id": "orders", "kind": "service", "label": "Order Service"},
    {"id": "psp", "kind": "external", "label": "Payment Provider"},
    {"id": "db", "kind": "datastore", "label": "orders DB"},
    {"id": "topic", "kind": "queue", "label": "orders.placed"}
  ],
  "steps": [
    {"from": "customer", "to": "web", "message": "Place order", "reply": "Confirmation or decline page", "steps": [
      {"from": "web", "to": "orders", "message": "POST /orders", "detail": "Idempotency-Key", "steps": [
        {"from": "orders", "to": "psp", "message": "Authorize payment", "detail": "timeout 2 s", "reply": "authorized | declined"},
        {"fragment": "alt", "branches": [
          {"guard": "authorized", "steps": [
            {"from": "orders", "to": "db", "message": "Save order + outbox row", "detail": "one transaction"},
            {"from": "orders", "to": "topic", "kind": "async", "message": "OrderPlaced"},
            {"reply": "201 Created"}
          ]},
          {"guard": "declined", "steps": [
            {"reply": "402 Payment Required"}
          ]}
        ]}
      ]}
    ]},
    {"note": "Billing and Shipping consume OrderPlaced: see the fan-out diagram", "over": "topic"}
  ]
}
```
