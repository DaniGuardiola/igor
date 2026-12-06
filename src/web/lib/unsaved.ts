// Unsaved text in an editor (the Files panel's), so leaving it can ask first: the panel's own
// navigation, the Computer tabs and closing or reloading the page.
let unsaved: string | null = null

const onBeforeUnload = (e: BeforeUnloadEvent) => {
  e.preventDefault()
  e.returnValue = ''
}

/** `what`: the file with unsaved changes, or null when everything is saved */
export function setUnsaved(what: string | null) {
  if (what && !unsaved) window.addEventListener('beforeunload', onBeforeUnload)
  if (!what && unsaved) window.removeEventListener('beforeunload', onBeforeUnload)
  unsaved = what
}

export const unsavedFile = () => unsaved
