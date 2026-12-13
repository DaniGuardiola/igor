// Settings → Web access: igor's address where it runs, and the one it can have on the web, behind a Cloudflare sign-in. That
// one's address is all it takes: igor looks at the sign-in in front of it, and asks for the rest only when that doesn't say.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { RemoteAccess, ServiceStatus, WebAccess as Access } from '@shared/types'
import { api, humanError } from '@client/api'
import { formatRelative } from '@client/format'
import { keys, useMachine, useService, useWebAccess } from '@client/queries'
import { useTyped } from '@client/typed'
import { Appear, Button, Confirm, Expand, Icon, Input, LoadError, openWeb, Row, SaveBar, Section, Skeleton, Spinner, Text, View } from '@ui'
import { Check, ChevronDown, Copy, ExternalLink } from '@ui/icons'
import { LIST } from '../look'
import { useCopy } from '../use-copy'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md'
const NONE: RemoteAccess = { publicUrl: '', teamDomain: '', aud: '', viewUrl: '' }
const onError = () => {}

/** `qr`: a picture of an address, for a phone's camera */
export function WebAccess({ qr }: { qr: (text: string) => ReactNode }) {
  const service = useService()
  const access = useWebAccess()
  const error = service.error ?? access.error
  if (!service.data || !access.data)
    return error ? (
      <LoadError
        text={humanError(error)}
        onRetry={() => {
          void service.refetch()
          void access.refetch()
        }}
        loading={service.isFetching || access.isFetching}
      />
    ) : (
      <Skeleton className="mt-4 h-64 rounded-2xl" />
    )
  return (
    <>
      <Here service={service.data} />
      <Section title="From anywhere">{access.data.remote.publicUrl ? <On key={access.data.remote.publicUrl} access={access.data} service={service.data} qr={qr} /> : <Steps />}</Section>
    </>
  )
}

function CopyAddress({ text }: { text: string }) {
  const [copied, copy] = useCopy(text)
  return <Button variant="quiet" size="icon-sm" icon={copied ? Check : Copy} label={copied ? 'Copied' : 'Copy the address'} onPress={copy} />
}

function Here({ service: { address, machine } }: { service: ServiceStatus }) {
  const open = useMutation({ mutationFn: api.openBrowser })
  return (
    <View className={`mt-4 ${LIST}`}>
      <Row title={`On ${useMachine()}`} detail={address}>
        <View className="flex-row">
          <CopyAddress text={address} />
          {/* only its own browser can be given the key */}
          {machine.here ? <Button variant="quiet" size="icon-sm" icon={ExternalLink} label="Open in browser" loading={open.isPending} onPress={() => open.mutate()} /> : null}
        </View>
      </Row>
    </View>
  )
}

const Problem = ({ error }: { error: unknown }) =>
  error ? (
    <Appear role="status">
      <Text className="mt-2 text-[13.5px] text-destructive">{humanError(error)}</Text>
    </Appear>
  ) : null

/** `quiet`: what goes wrong is said beside the field */
function useSave(quiet = false) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.saveWebAccess,
    ...(quiet && { onError }),
    onSuccess: (now) => {
      qc.setQueryData(keys.webAccess, now)
      void qc.invalidateQueries({ queryKey: keys.service })
    },
  })
}

/** One at a time, and each is looked at before the next. */
function Steps() {
  const save = useSave(true)
  const [address, setAddress] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const look = useMutation({
    mutationFn: async () => {
      const found = await api.lookAtWebAccess({ publicUrl: address, aud: tag ?? '', viewUrl: '' })
      if (found.aud) await save.mutateAsync(found)
      else setTag('')
    },
    onError,
  })
  const asksTag = tag !== null
  const value = tag ?? address
  const go = () => {
    if (value.trim()) look.mutate()
  }
  return (
    <Appear key={asksTag ? 'tag' : 'address'}>
      <Input
        value={value}
        onChange={(v) => {
          look.reset()
          if (asksTag) setTag(v)
          else setAddress(v)
        }}
        label={asksTag ? 'Audience tag' : 'igor’s address'}
        placeholder={asksTag ? 'Audience (AUD) tag' : 'igor.example.com'}
        kind={asksTag ? 'code' : 'url'}
        autoFocus={asksTag}
        onSubmit={go}
      />
      <Problem error={look.error} />
      <View className="mt-3 flex-row items-center gap-2">
        {asksTag ? (
          <Button
            variant="ghost"
            onPress={() => {
              look.reset()
              setTag(null)
            }}
          >
            Back
          </Button>
        ) : null}
        <Button onPress={go} loading={look.isPending} disabled={!value.trim()}>
          Continue
        </Button>
        <Button variant="quiet" icon={ExternalLink} onPress={() => openWeb(`${GUIDE}#${asksTag ? '2-the-sign-in' : '1-the-tunnel'}`)}>
          {asksTag ? 'Where it is' : 'Make one'}
        </Button>
      </View>
    </Appear>
  )
}

function On({ access: { remote, lastVisitAt }, service, qr }: { access: Access; service: ServiceStatus; qr: (text: string) => ReactNode }) {
  const save = useSave(true)
  const off = useSave()
  const [more, setMore] = useState(false)
  const [asked, setAsked] = useState(false)
  const screen = useTyped(remote.viewUrl)
  const check = useQuery({ queryKey: [...keys.webAccess, 'check', remote], queryFn: api.checkWebAccess, staleTime: 60_000, retry: false, refetchOnWindowFocus: false })
  const troubles = check.error ? [humanError(check.error)] : (check.data ?? []).filter((c) => !c.ok).map((c) => c.text)
  // looked at before it counts; without one there's nothing to look at
  const setScreen = useMutation({
    mutationFn: async (viewUrl: string) => save.mutateAsync(viewUrl ? { ...(await api.lookAtWebAccess({ ...remote, viewUrl })), aud: remote.aud } : { ...remote, viewUrl }),
    onError,
    onSuccess: screen.drop,
  })
  return (
    <>
      <View className={`${LIST} items-center px-4 py-6`}>
        {qr(remote.publicUrl)}
        <Text className="mt-4 text-center text-[15px] font-medium break-words">{remote.publicUrl.replace('https://', '')}</Text>
        <View role="status" className="mt-1.5 items-center gap-1">
          {troubles.length ? (
            troubles.map((t) => (
              <Text key={t} className="text-center text-[13.5px] text-destructive">
                {t}
              </Text>
            ))
          ) : check.isPending ? (
            <Spinner className="size-4 text-muted-foreground" />
          ) : (
            <View className="flex-row items-center gap-1.5">
              <Icon of={Check} className="size-4 text-success" strokeWidth={2.5} />
              <Text className="text-[13.5px] text-muted-foreground">{lastVisitAt ? `Works. Last opened ${formatRelative(lastVisitAt)}` : 'Works'}</Text>
            </View>
          )}
        </View>
        <View className="mt-3 flex-row items-center gap-1">
          {troubles.length ? (
            <Button variant="outline" size="sm" loading={check.isFetching} onPress={() => void check.refetch()}>
              Try again
            </Button>
          ) : null}
          <CopyAddress text={remote.publicUrl} />
          <Button variant="quiet" size="icon-sm" icon={ExternalLink} label="Open the address" onPress={() => openWeb(remote.publicUrl)} />
        </View>
      </View>
      <View className="mt-3 flex-row items-center">
        <Button variant="quiet" size="sm" icon={ChevronDown} onPress={() => setMore(!more)}>
          More
        </Button>
        <View className="flex-1">{null}</View>
        <Button variant="destructive-ghost" size="sm" onPress={() => setAsked(true)}>
          Turn off
        </Button>
      </View>
      <View className="-mx-1">
        <Expand open={more}>
          <View className="px-1">
            <Section
              title="The screen’s address"
              action={
                <Button variant="quiet" size="sm" icon={ExternalLink} onPress={() => openWeb(`${GUIDE}#1-the-tunnel`)}>
                  Make one
                </Button>
              }
            >
              <Input
                value={screen.text}
                onChange={(v) => {
                  setScreen.reset()
                  screen.set(v)
                }}
                label="The screen’s address"
                placeholder="igor-computer.example.com"
                kind="url"
                onSubmit={() => setScreen.mutate(screen.text.trim())}
              />
              <Problem error={setScreen.error} />
            </Section>
          </View>
        </Expand>
      </View>
      <SaveBar
        show={screen.dirty}
        saving={setScreen.isPending}
        onSave={() => setScreen.mutate(screen.text.trim())}
        onDiscard={() => {
          setScreen.reset()
          screen.drop()
        }}
      />
      <Confirm
        open={asked}
        onClose={() => setAsked(false)}
        title="Turn off web access?"
        text={service.machine.here ? 'igor then only opens here.' : `igor then only opens on ${service.machine.name}. This page stops working at once.`}
        action="Turn off"
        destructive
        loading={off.isPending}
        onConfirm={() => off.mutate(NONE)}
      />
    </>
  )
}
