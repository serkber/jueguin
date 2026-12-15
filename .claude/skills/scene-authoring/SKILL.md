---
name: scene-authoring
description: How to create or edit Jueguin scenes as data (public/data/scenes/*.json), including interiors, scene exits / spawn points and game flow. Use when adding levels, rooms or connections between scenes, or when generating scene files with a script instead of the Scene editor.
---

# Scene authoring

A scene is `public/data/scenes/<id>.json` (format: `SceneData` in `src/scene.ts`) listed in
`public/data/scenes/index.json`. The **first entry of the index** is where a production build starts.

## Rules

- **Don't modify scenes the user authored** (e.g. `village`) unless asked; copy them to a new id instead.
- Prefer the Scene editor for hand work; generated scenes come from a script in `tools/` (re-runnable), never
  from hand-typed tile arrays.
- `ground.tileset` is any 16px tileset image (`tilesetColumns` = image width / 16); tile value = `row * cols + col`
  (+ flip / rot bits). Background collision: `ground.collision` rows of `'0'` / `'1'` per 8px cell.
- Walls / furniture of interiors are entities (static tiles of a tileset, `collisionCells` full), so they cast
  shadows and Y-sort like the rest.
- Every instance has a stable `uid`. Sequences, exits and spawn points refer to uids / ids, never to array indices.
- Lighting lives in a lighting preset (`public/data/lightingPresets.json`); the scene file only names it: `"lighting": { "preset": "<id>" }` (`sceneLightingSettings()`). Interiors use a dark preset (dark ambient) + entity lights (torches); add a custom preset for them rather than a lighting copy in the scene.
- Optional `music`: a `/library/...` ogg played in a loop while the scene runs (src/gameFlow.ts).

## Connecting scenes

- **Spawn point**: an instance of an entity with the `spawnPoint` behaviour (`spawnId` number). Invisible in game.
- **Exit**: an instance with `sceneExit` (`scene` id + `spawnId`): when the player's feet enter its box
  (`w × h` tiles above its bottom-center), the game fades out and loads the target scene with the player
  (its entity def, hearts) placed on that spawn point. Exits are armed only after the player has been outside
  them once, so a spawn next to an exit doesn't bounce back.
- Sequences change scene with the **Change scene** node (same scene + spawnId).
- Global variables persist across scenes (quest flags); scene variables reset on every load.
- Dying respawns the player at the spawn point it entered through, with full hearts; the scene reloads.

## Checklist for a new scene

1. Add it to `index.json` (id, name) and write `<id>.json` (title = location card text, Spanish).
2. Put a player instance (the game's player entity) only in the first scene; other scenes get the player on travel.
   (A scene with its own player instance uses it as-is and drops the travelling one.)
3. Add spawn points for every way in and exits for every way out, both directions.
4. `npx.cmd tsc --noEmit`, then tell the user what to try (see `visual-check-handoff`).
