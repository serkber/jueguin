// Lightweight compile-time preprocessor for WGSL shaders.
// Supports both `#ifdef FLAG` and comment-form `// #ifdef FLAG` (plus `#ifndef`, `#else`, `#endif`)
// so IDE WGSL language servers (`naga`) validate `.wgsl` files cleanly without syntax errors while
// production builds (`__DEBUG__ === false`) physically strip all debug shader code before compilation.

const DIRECTIVE_RE = /^\s*(?:\/\/\s*)?#(ifdef|ifndef|else|endif)(?:\s+([A-Za-z0-9_]+))?\s*$/;

export function preprocessWgsl(source: string, defines: Record<string, boolean> = { DEBUG: __DEBUG__ }): string {
  const lines = source.split('\n');
  const out: string[] = [];
  const stack: boolean[] = [];

  const isActive = () => stack.every(Boolean);

  for (const line of lines) {
    const m = line.match(DIRECTIVE_RE);
    if (m) {
      const dir = m[1];
      const sym = m[2] ?? '';
      if (dir === 'ifdef') {
        stack.push(Boolean(defines[sym]));
      } else if (dir === 'ifndef') {
        stack.push(!defines[sym]);
      } else if (dir === 'else') {
        if (stack.length > 0) {
          stack[stack.length - 1] = !stack[stack.length - 1];
        }
      } else if (dir === 'endif') {
        stack.pop();
      }
      continue;
    }

    if (isActive()) {
      out.push(line);
    }
  }

  return out.join('\n');
}
