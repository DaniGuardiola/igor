import { Navigate } from '@tanstack/react-router'

/** An old link: the assistant was renamed since. */
export function MovedRedirect({ slug, suffix }: { slug: string; suffix?: 'settings' }) {
  return <Navigate to={suffix ? '/a/$slug/settings' : '/a/$slug'} params={{ slug }} replace />
}
