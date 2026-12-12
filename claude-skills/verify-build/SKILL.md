---
name: verify-build
description: Type-check and production-build Jueguin on Windows PowerShell 5.1. Use after any TypeScript, WGSL or Vite config change, before telling the user the work is done.
---

# Verify the build

Jueguin runs on Windows PowerShell 5.1, where `npm.ps1` / `npx.ps1` are blocked. Always use the `.cmd` shims and never
chain with `&&` / `||`.

## Steps

1. Type-check:
   ```powershell
   npx.cmd tsc --noEmit; if ($LASTEXITCODE -ne 0) { "TSC FAILED" }
   ```
2. If the change touched `__DEBUG__` code, any `.wgsl` file, `src/wgslPreprocessor.ts` or `vite.config.ts`, also run
   the production build (`__DEBUG__ = false`, strips `// #ifdef DEBUG` blocks):
   ```powershell
   npx.cmd vite build; if ($LASTEXITCODE -ne 0) { "BUILD FAILED" }
   ```
3. Fix errors and re-run only the failing command.
4. Shader validation errors only show at runtime. If shaders changed, ask the user to open
   `http://localhost:5173/` (dev server: `npx.cmd vite --port 5173 --strictPort`) and check the error overlay / `F1`
   Inspector, since WebGPU needs a real browser with a GPU.

## Report

Tell the user (in Spanish) which commands ran and whether they passed. Don't claim runtime/visual correctness you
could not observe.
