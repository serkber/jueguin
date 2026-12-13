---
name: add-sequence-node
description: Checklist for adding a node type to Jueguin's sequence graph (sequences.html + in-game SequencePlayer). Use when a cutscene / quest step needs something the existing nodes (line, choice, move, moveTo, jump, sound, wait, setVariable, ifVariable) can't do, e.g. changing scene.
---

# Add a sequence node

Sequences (`public/data/sequences.json`) are node graphs played by `src/sequencePlayer.ts` in the game and in the
Sequence editor's Simulate. Data and validation live in `src/sequences.ts`, editing in `src/sequenceEditor.ts`.

## Steps

1. **Data** (`src/sequences.ts`): add the type to the node type union, its payload field on `SequenceNodeDef`
   (e.g. `changeScene?: { scene: string; spawn: number }`), defaults + clamping in the normalizer, and its
   channel in `nodeChannels()` if it can't run in parallel with something (entity uid, `text`, `scene`).
   Add problems to `validateSequence()` (missing target = error, `warning: true` for soft issues).
2. **Runtime**: action nodes (no dialogue box) run through `SequenceActions.runAction` → `VillageLevel.runSequenceAction(node)`,
   which returns a "done?" function or null (null = can't run here, node finishes at once). Instant nodes
   (setVariable / ifVariable) finish in `SequencePlayer` directly.
3. **Editor** (`src/sequenceEditor.ts`): add an `ACTION_CARDS` entry (label, colour, summary text) and the node's
   Inspector fields (reuse the existing select / number helpers), and the add-node menu entry.
4. **Docs**: update the `src/sequences.ts` row in AGENTS.md §3 and the node list in §1 (Sequence editor).
5. **Verify**: `npx.cmd tsc --noEmit` and `npx.cmd vite build`.

## Rules

- Graph semantics stay as they are: every output links to a list of nodes that start together; no stored start node.
- Node text the player reads is game content (Spanish in this project); labels / code / errors are English.
- Old files must keep loading: new fields are optional, renames get a migration in the normalizer.
