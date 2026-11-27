// Path helpers for repo matching. Paths recorded by a harness may not exist on this machine, so
// symlinks are resolved for the longest existing prefix only.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** `realpath` for the longest existing prefix of `p`, with the rest appended as is. */
export function realish(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    tail.unshift(cur.slice(up.length).replace(/^[/\\]+/, ''));
    cur = up;
  }
  let real: string;
  try {
    real = realpathSync(cur);
  } catch {
    real = cur;
  }
  return tail.length ? join(real, ...tail) : real;
}

function within(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
}

/** True when any of `paths` is one of `roots` or inside one (after resolving symlinks). */
export function inRepo(paths: readonly string[], roots: readonly string[]): boolean {
  const realRoots = roots.map(realish);
  return paths.some((p) => {
    if (!isAbsolute(p)) return false;
    const rp = realish(p);
    return realRoots.some((r) => within(rp, r));
  });
}

/** `path` relative to the first root containing it; relative paths come back without `./`. */
export function repoRelative(path: string, roots: readonly string[]): string | undefined {
  if (!isAbsolute(path)) {
    const rel = path.replace(/^\.\//, '');
    return rel === '' ? undefined : rel;
  }
  for (const root of roots) {
    for (const [p, r] of [
      [path, root],
      [realish(path), realish(root)],
    ] as const) {
      if (within(p, r)) {
        const rel = relative(r, p);
        if (rel !== '') return rel.split(sep).join('/');
      }
    }
  }
  return undefined;
}
