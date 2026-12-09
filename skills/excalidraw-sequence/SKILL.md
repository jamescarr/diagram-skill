---
name: excalidraw-sequence
description: >-
  Use when asked for a sequence diagram or interaction diagram in Excalidraw:
  who calls whom, in what order, for one scenario — a request through several
  services, a login, a checkout, a failure or retry path. Produces .excalidraw
  files (lifelines, sync and async messages, replies, activations,
  alt/opt/loop/par fragments, notes) from a small JSON spec via
  scripts/sequence_excalidraw.mjs, with a preview SVG, an Excalidraw-rendered
  PNG and a lint that keeps the diagram at one level of abstraction. Not for
  static structure or message topology (use excalidraw-architecture), state
  machines or flowcharts.
license: MIT
compatibility: "needs node >= 22 and nothing else; --png export also needs Chrome or Chromium and network access to esm.sh"
metadata:
  author: jamescarr
  version: "2.1.0"
---
# Excalidraw sequence diagrams

A diagram is a small JSON **spec** — participants left to right, steps top to bottom — plus a generator that lays it out: one lifeline per participant, each label above its arrow, an activation bar from every call to its reply. The spec is the source of truth; the `.excalidraw` file, the preview `.svg` and the `.png` are build artefacts.

`<skill-dir>` below is the directory this skill is installed in — e.g. `~/.omp/agent/skills/excalidraw-sequence`, `~/.claude/skills/excalidraw-sequence` or `.agents/skills/excalidraw-sequence` — and `skills/excalidraw-sequence` in the https://github.com/jamescarr/diagram-skill repo.

## When to use

- Asked for a sequence or interaction diagram: who calls whom, in what order.
- Explaining one scenario end to end: a request through several services, a login, a checkout, a failure or retry path.
- Reviewing a design where the order of calls, the blocking calls or a missing failure branch must be visible.

## Don't use

- Static structure, channels, endpoints and message topology: use `excalidraw-architecture`.
- State machines, flowcharts, data models.
- Every branch of a system in one picture: a sequence diagram shows one scenario.

## Workflow

1. **Scenario** — write one sentence: the trigger, the outcome, and the one variation worth showing (usually the main failure). That sentence becomes the title. Two outcomes that share few steps are two diagrams.
2. **Level** — pick one row and stay on it. The audience decides: stakeholders and new joiners read `system`; engineers integrating or debugging across services read `service`; engineers changing one service read `component`. When unsure, go one level up and add a note.

   | `level` | Participants | Messages read like | Budget |
   |---|---|---|---|
   | `system` | actors, your system as **one** box, external systems | business intent: `Place order`, `Charge card` | 5 participants, 10 messages |
   | `service` | actors, services, stores, queues, external systems | API operations and events: `POST /orders`, `OrderPlaced` | 7 participants, 15 messages |
   | `component` | modules or classes of one service, its collaborators as single boxes | method calls: `repo.save(order)` | 7 participants, 15 messages |

3. **Participants** — left to right in order of first appearance: the initiator first, then each participant beside the one that first calls it. Name them as the audience does. Leave out anything that only relays (load balancer, API gateway, ORM) unless the scenario is about it.
4. **Steps** — write the call tree, not a flat list: a message, what its receiver does while handling it (`steps`), then its `reply`. Keep a message only when it changes the outcome or crosses a boundary the reader cares about; fold the rest into a `detail` or a `note`. Put the variation in one `alt` or `opt`; use `loop` and `par` only when repetition or concurrency is the point.
5. **Build** — write `<name>.spec.json` next to where the diagram will live (default `docs/architecture/`), then `node <skill-dir>/scripts/sequence_excalidraw.mjs build <name>.spec.json --png`. It writes `<name>.excalidraw`, `<name>.svg` and `<name>.png` (rendered by Excalidraw itself, the scene embedded; needs Chrome or Chromium and network access to esm.sh — without them drop `--png`; a failed export exits 3 and the scene is still written). Fix every `error:` (exit 2). Treat every `warning:` as a defect in the diagram's level or structure: `--strict` makes warnings exit 1, `--check` validates without writing.
6. **Look** — `read <name>.png`, or `read <name>.svg:img` when there is no PNG; then work the review list.
7. **Fix** — change the spec and rebuild:

   | Warning or symptom | Spec change |
   |---|---|
   | `N participants …` / `N messages … (limit …)` | split by outcome, or go one level up and fold internals into one box |
   | `participant 'x' is a datastore: level 'system' shows …` | fold it into the system that owns it, or move the diagram to `service` |
   | `… is protocol detail at level 'system'` | name the business intent; the protocol goes to `detail` or a lower-level diagram |
   | `… reads as an in-process call` | name the operation that crosses the wire, or move the diagram to `component` |
   | `… reads as the reply to …` | move it to that message's `reply` and nest what happens in between under its `steps` |
   | `… crosses 3 lifelines` | reorder `participants` so callers sit beside their callees |
   | `message label is N characters` | shorten it; move the rest to `detail` or a `note` |
   | `calls nested 5 deep` / `fragments nested 3 deep` | split the scenario; the inner part becomes its own diagram |
   | `participant 'x' takes part in no step` | remove it |
   | `… runs over an activation bar` | reorder `participants` so the message does not cross one that is mid-call, or shorten the text |
   | too wide | shorter labels, fewer participants |
   | too tall | drop replies that say nothing (`ok`, `200`), fold steps into a note |

8. **Deliver** — the `.spec.json`, `.excalidraw` and `.svg` (plus the `.png`). Say the spec is the source of truth: regenerate after edits. Arrows are not attached to lifelines, so dragging a participant in Excalidraw leaves its messages behind; move things in the spec instead.

## Modelling rules

- One scenario, one outcome, one level.
- Name a message from the receiver's interface: a verb phrase for a call, past tense for an event, a noun phrase for a reply.
- `sync` (the default) means the sender waits; `async` means it does not: events, queue publishes, webhooks, fire-and-forget.
- Draw a `reply` only when it carries something the reader needs: a result, a status, a decision.
- The failure that matters gets an `alt` branch ending in an early `{"reply": "…"}`; other failures get a note.
- A queue or topic is a participant only when the decoupling matters to the scenario; otherwise draw the async message straight to its consumer.
- Time gaps and out-of-band facts (`hours later`, `retried 3 times`) are notes, not messages.
- A self-message is for a step the scenario hinges on (a validation, a state change), not for every internal step.
- Systems you do not own are `external`; put your own participants in a `groups` band when the boundary matters.

## Spec cheat-sheet

```json
{
  "title": "Checkout — place an order",
  "level": "service",
  "participants": [
    {"id": "web", "kind": "service", "label": "Web App"},
    {"id": "orders", "kind": "service", "label": "Order Service"},
    {"id": "psp", "kind": "external", "label": "Payment Provider"}
  ],
  "steps": [
    {"from": "web", "to": "orders", "message": "POST /orders", "detail": "Idempotency-Key", "steps": [
      {"from": "orders", "to": "psp", "message": "Authorize payment", "reply": "authorized | declined"},
      {"fragment": "alt", "branches": [
        {"guard": "authorized", "steps": [{"reply": "201 Created"}]},
        {"guard": "declined", "steps": [{"reply": "402 Payment Required"}]}
      ]}
    ]},
    {"note": "Fulfilment starts from the OrderPlaced event", "over": "orders"}
  ]
}
```

| Participant `kind` | Drawn as | Use for |
|---|---|---|
| `actor` | ellipse | a person or client |
| `service` | rounded box | a system or service you own |
| `external` | dashed rounded box | a system you do not own |
| `datastore` | cylinder | a database or cache |
| `queue` | pipe | a queue, topic or stream |
| `component` | sharp box | a module or class inside one service |

| Step | Shape | Drawn as |
|---|---|---|
| message | `{"from", "to", "message", "kind"?, "detail"?, "steps"?, "reply"?}` | solid arrow, filled head (`sync`) or open head (`async`); `steps` run inside the receiver's activation bar; `reply` is the dashed return |
| early reply | `{"reply": "…"}` | dashed return of the enclosing message; for alternative outcomes inside a fragment |
| fragment | `{"fragment": "alt"\|"opt"\|"loop"\|"par", "branches": [{"guard", "steps"}]}` | a frame with `[guard]` per branch; `opt` and `loop` take one branch |
| note | `{"note": "…", "over": "id"}` or `"over": ["a", "b"]` | a sticky note on one lifeline or across two |

Inside a message's `steps` every message is sent by that message's receiver. Top-level fields: `title`, `level` (required), `participants`, `steps`, `groups`, `autonumber`, `style`. The full reference, every error and warning, and the layout rules are in `references/spec.md`; `node <skill-dir>/scripts/sequence_excalidraw.mjs kinds` prints the live tables.

## Review checklist

- The title names the scenario and its outcome.
- A reader at the chosen level can name every participant without help.
- No two consecutive messages could be one; no reply that only says `ok`.
- The variation that matters (usually the main failure) is visible.
- No `warning:` left from the build.
- It fits one screen: at most 7 lifelines.
