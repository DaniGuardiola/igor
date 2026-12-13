/** Does igor answer? 'signed out': what stands before it asks who this is, and loading the page again brings its sign-in. */
export const reach = (): Promise<'here' | 'signed out' | 'away'> =>
  fetch('/api/health', { cache: 'no-store', redirect: 'manual' }).then(
    (res) => (res.ok ? 'here' : res.type === 'opaqueredirect' || res.status === 401 || res.status === 403 ? 'signed out' : 'away'),
    () => 'away',
  )
