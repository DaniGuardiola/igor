import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PluginView } from '@screens/plugins/page'
import { EditOwnDialog } from '@web/components/own-plugin'
import { ConnectAppDialog } from '@web/components/setup/connect-screen'
import { PageHeader } from '@web/components/shell/app-shell'
import { buttonVariants } from '@web/components/ui/button'
import { Empty, LoadError, Skeleton } from '@web/components/ui/misc'
import { Tooltip } from '@web/components/ui/tooltip'
import { ApiError, humanError } from '@client/api'
import { useConnector } from '@client/queries'
import { useTitle } from '@web/lib/title'

export function PluginPage() {
  const { id } = useParams({ from: '/shell/plugins/$id' })
  const q = useConnector(id)
  const isGone = q.error instanceof ApiError && q.error.status === 404
  const c = q.data
  // disconnected or removed while it's looked at
  const left = isGone && !!c
  const navigate = useNavigate()
  useEffect(() => {
    if (left) void navigate({ to: '/plugins', replace: true })
  }, [left, navigate])
  useTitle(c && `${c.name} · Plugins`)
  const { edit } = useSearch({ from: '/shell/plugins/$id' })
  const [open, setOpen] = useState<'connect' | 'again' | 'edit' | null>(edit ? 'edit' : null)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        <Tooltip label="Plugins">
          <Link to="/plugins" aria-label="Plugins" className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
            <ArrowLeft />
          </Link>
        </Tooltip>
        <h1 className="sr-only">{c?.name ?? 'Plugin'}</h1>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto w-full max-w-[640px] px-4 pt-2 pb-16 sm:px-6 sm:pt-6">
          {c ? (
            <PluginView key={c.id} c={c} onConnect={(again) => setOpen(again ? 'again' : 'connect')} onEdit={() => setOpen('edit')} />
          ) : q.isLoading ? (
            <div className="space-y-6">
              <Skeleton className="size-16 rounded-[20px]" />
              <Skeleton className="h-48 rounded-2xl" />
            </div>
          ) : isGone ? (
            <Empty title="This plugin isn’t here any more">
              <Link to="/plugins" className="underline underline-offset-2">
                Plugins
              </Link>
            </Empty>
          ) : (
            <LoadError text={humanError(q.error)} onRetry={() => void q.refetch()} loading={q.isFetching} />
          )}
        </div>
      </div>
      {c && (open === 'connect' || open === 'again') ? <ConnectAppDialog app={c} again={open === 'again'} onClose={() => setOpen(null)} /> : null}
      {c?.transport && open === 'edit' ? (
        <EditOwnDialog
          c={c}
          transport={c.transport}
          onClose={() => {
            setOpen(null)
            if (edit) void navigate({ to: '/plugins/$id', params: { id }, replace: true })
          }}
        />
      ) : null}
    </div>
  )
}
