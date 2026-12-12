---
name: visual-check-handoff
description: The user does all visual checks of Jueguin themselves. Use after any change that affects what is drawn on screen (rendering, shaders, lighting, shadows, sprites, animations, UI, editors, tools) instead of opening the game in a browser, taking screenshots or starting a dev server to look at it.
---

# Leave visual checks to the user

The user's rule for this repo: **Claude does not check changes visually.** The user looks at the result
themselves, in their own browser and dev server.

## Don't

- Start a dev server (`preview_start`, `npx.cmd vite`, a `.claude/launch.json` entry) to look at a change.
- Open the game, the Entity Editor or the Catalog in the built-in browser or in Chrome.
- Take screenshots or zooms, or read the page or its console to judge how something looks.

The user usually already has their own dev server running on port `5173`; Vite hot-reloads `.ts` and `.wgsl`
changes there, so they can see the change right away.

## Do

1. **Verify the code, not the picture.** Run the `verify-build` checks: `npx.cmd tsc --noEmit`, plus
   `npx.cmd vite build` when `__DEBUG__` code or `.wgsl` files changed. Report the result plainly.
2. **Hand off what to look at.** In the closing message (in Spanish), add a short "Qué mirar" list:
   - Where: the route (`/`, `/entities.html`, `/catalog.html`) and how to get there (level, entity, Inspector tab,
     key such as `F1`, `B`, `N`).
   - What should look different, and what should look exactly the same as before (regressions to watch for).
   - Any setting that makes it easier to see (e.g. a lighting preset, `Show raw shadow buffer`, `Orbit sun`).
3. **End with a clickable link.** The very last line of the closing message is the full URL of the page to look
   at, e.g. `**http://localhost:5173/entities.html**`. The user misses links buried mid-message, so put it at the
   end even if the route was already named in "Qué mirar". Check whether port `5173` is listening
   (`Get-NetTCPConnection -LocalPort 5173 -State Listen`); if it isn't, give the command to start it
   (`npx.cmd vite --port 5173 --strictPort`) right before the link.
4. **Say it's unchecked.** State that the change has not been checked visually, so it's clear the user's look is
   the remaining step. Don't describe how it looks as if you had seen it.
5. If the user later reports what they saw, fix from their description (ask for a screenshot only if the
   description isn't enough).

Exception: if the user explicitly asks Claude to look at it in a browser in this conversation, do so for that
request only.
