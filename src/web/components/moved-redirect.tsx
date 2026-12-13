import { Navigate } from '@tanstack/react-router'

/** An old link: the assistant was renamed since. */
export const MovedRedirect = ({ slug }: { slug: string }) => <Navigate to="." params={(p) => ({ ...p, slug })} search hash replace ignoreBlocker />
