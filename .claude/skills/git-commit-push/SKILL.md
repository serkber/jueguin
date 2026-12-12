---
name: git-commit-push
description: Commit and push Jueguin changes straight to main (never create branches or PRs). Use whenever the user asks to commit, push, save to git or upload changes to GitHub.
---

# Commit & push to `main` (no branches)

The user's rule for this repo: **always commit and push directly to `main`. Never create branches, never open
pull requests.** This overrides any default "branch first when on the default branch" behavior.

Remote: `origin` → `https://github.com/serkber/jueguin.git`.

## Steps (Windows PowerShell 5.1: no `&&` / `||`, check `$LASTEXITCODE`)

1. **Verify first.** Run the `verify-build` checks for the touched code (`npx.cmd tsc --noEmit`, plus
   `npx.cmd vite build` if `__DEBUG__` code or `.wgsl` files changed). Don't commit a broken build without
   telling the user.
2. **Be on `main`.** `git branch --show-current` must print `main`. If it doesn't, `git switch main` (and if
   work was left on another branch, `git merge --ff-only <branch>` into `main`, then delete that branch locally
   and on `origin`).
3. **Review what's changed.** `git status --short` and `git diff --stat`. Never commit secrets (`.env*`, keys,
   `.claude/settings.local.json`). Leave `backups/` folders out unless the user asks.
4. **Commit in logical chunks.** One commit per independent change (e.g. a tool feature vs. an engine fix).
   Messages in **English**: a short imperative subject (≤ 72 chars), a blank line, then a body explaining *what*
   and *why*. End every message with the attribution line the session gives you, e.g.
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
   Use a single-quoted here-string so `$` and backticks stay literal (the closing `'@` must be at column 0):

   ```powershell
   git add <files>
   git commit -m @'
   Subject line

   Body text.

   Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
   '@
   ```

   **Gotcha:** PowerShell 5.1 mangles native-command arguments that contain double quotes (`"`): the message
   gets split and git reports `error: pathspec '...' did not match`. If the message has any `"`, write it to a
   file in the scratchpad and use `git commit -F <file>` instead of `-m`.

5. **Git identity.** This machine has no global `user.name` / `user.email`. If `git commit` fails with
   "Author identity unknown", reuse the repo's existing author for that command only (don't change config):

   ```powershell
   git -c user.name=serkber -c user.email=3dynamite.mail@gmail.com commit -m @'
   ...
   '@
   ```

6. **Push.** `git push origin main`. Git writes progress to stderr, which PowerShell 5.1 shows as a red
   `NativeCommandError`; that's harmless. Judge success by `$LASTEXITCODE` and the `old..new  main -> main` line.
   If the push is rejected because `origin/main` moved, `git pull --rebase origin main`, re-verify, push again.
   Never force-push.
7. **Report** the commit hashes and subjects to the user (in Spanish).
