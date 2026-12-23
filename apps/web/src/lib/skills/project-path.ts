import { posix } from 'node:path';

/** Decode one relative Markdown destination without allowing it to escape the package. */
export function relativeTarget(from: string, href: string) {
  try {
    const path = decodeURIComponent(href.split(/[?#]/)[0]!);
    if (!path || path.includes('\\') || posix.isAbsolute(path)) return null;
    const target = posix.join(posix.dirname(from), path).replace(/\/$/, '');
    return target === '..' || target.startsWith('../') ? null : target;
  } catch {
    return null;
  }
}
