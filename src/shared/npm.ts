// What people type or paste to add a connector that is an npm package.

/** a name on the npm registry, with an optional version or tag: server-x, @scope/server-x, server-x@1.2.0, server-x@latest */
const PACKAGE = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*(?:@[\w.^~*+-]+)?$/i

/** The package in "@scope/name@1.2.3", or in a link to its page on npmjs.com; null when it's neither. */
export function npmPackage(text: string): string | null {
  const t = text.trim()
  const link = /^(?:https?:\/\/)?(?:www\.)?npmjs\.com\/package\/([^?#\s]+?)\/?(?:[?#]\S*)?$/i.exec(t)
  const name = (link ? decode(link[1]) : t).replace(/\/v\/(?=[^/]+$)/, '@')
  return name.length <= 250 && PACKAGE.test(name) ? name : null
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** the same package whatever its version: "@scope/name@1.2.3" → "@scope/name" */
export const npmName = (pkg: string) => pkg.replace(/(?!^)@[^/]*$/, '')

/**
 * The package and arguments in a pasted "npx -y @scope/name --flag" (already split into words), or null
 * when the line isn't npx running one package.
 */
export function fromNpx(program: string, args: string[]): { package: string; args: string[] } | null {
  if (program !== 'npx') return null
  const rest = [...args]
  while (rest[0] === '-y' || rest[0] === '--yes') rest.shift()
  const pkg = rest.length ? npmPackage(rest[0]) : null
  return pkg ? { package: pkg, args: rest.slice(1) } : null
}
