// Model names and the default model, the same on the server and in the apps.

/** "Claude Opus 5.5" for claude-opus-5-5 (Claude Code says just "Opus"); anything else by its own name */
export function modelName(id: string, shown: string): string {
  const m = id.match(/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-[@])/)
  if (!m) return shown
  const long = id.endsWith('[1m]') ? ' (1M context)' : ''
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}${long}`
}

/** a model's name: the brain's own for it, or one made from its id (a model the brain no longer lists still runs) */
export const modelLabel = (models: readonly { id: string; name: string }[] | undefined, id: string) => models?.find((m) => m.id === id)?.name ?? modelName(id, id)

/** the wanted model while the brain lists it; otherwise the brain's first, its newest */
export const defaultFrom = (models: readonly { id: string }[], wanted: string) => (!models.length || models.some((m) => m.id === wanted) ? wanted : models[0].id)
