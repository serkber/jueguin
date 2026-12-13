---
name: add-behaviour
description: Checklist for adding or changing a Jueguin entity behaviour (Unity-style component). Use whenever a new gameplay feature needs per-entity logic (combat, AI, pickups, triggers, doors) so it goes through BEHAVIOUR_TYPES + an Actor class instead of ad-hoc code in level.ts or main.ts.
---

# Add an entity behaviour

Gameplay logic that belongs to an entity is a **behaviour**: data schema in `src/behaviours.ts`, runtime class in
`src/actor.ts`. The Inspector builds its controls from the schema, so a behaviour is editable with no UI code.

## Steps

1. **Schema** — add an entry to `BEHAVIOUR_TYPES` in `src/behaviours.ts`:
   - `label`, one-sentence `description` (shown in the `+ Add behaviour` picker),
   - `params`: numbers (`min` / `max` / `step` / `default`, `unit`, `hint`) or references
     (`kind: 'entity' | 'sequence' | 'variable' | 'scene' | 'choice'`). Use `showIf` to show a parameter only for
     one value of a choice. Never store free text: ids and numbers only.
   - Keep keys stable: `normalizeBehaviours()` drops unknown keys and fills defaults on load. Renaming a key needs a
     migration line there.
2. **Runtime** — in `src/actor.ts`:
   - `export class Foo extends Behaviour<'foo'> { readonly type = 'foo'; reset() {...} update(dt) {...} }`.
   - Read parameters with `this.params` **every frame** (Inspector edits apply live). Keep runtime state in fields,
     reset it in `reset()` (Play / Reset / scene load).
   - Talk to other behaviours with `this.actor.get(Other)`; talk to the world only through `ActorWorld`
     (add a method to the interface and implement it in `VillageLevel` when you need something new).
   - Register it in `BEHAVIOUR_CLASSES` (order = update order: controllers first, `locomotion` last).
   - Pure markers (no runtime code, e.g. `throwable`) skip the class and are checked with `hasBehaviour()`.
3. **Players vs NPCs** — anything with `locomotion` is drawn by `submitCharacter()` (walk cycle, attack row when the
   sheet has one); NPCs without it move through `world.tryMoveProp()` (carries collision cells).
4. **Sequences hold actors** — respect `world.sequenceActive` / `world.playerLocked`; `VillageLevel.update()` skips
   held / scripted instances, so don't move other props from inside a behaviour without the world API.
5. **Docs** — update the `src/behaviours.ts` and `src/actor.ts` rows of AGENTS.md §3 (list the new type).
6. **Verify** — `npx.cmd tsc --noEmit`; `npx.cmd vite build` if `__DEBUG__` code changed (see `verify-build`).

## Don't

- Don't put entity logic in `main.ts`; main only wires systems (scene travel, HUD, sequence player).
- Don't special-case entity ids in code (`if (def.id === 'boss')`): add a parameter instead.
- Don't edit `public/data/entities.json` defaults of existing entities without asking the user.
