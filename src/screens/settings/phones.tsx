// Settings → Phones: igor's address for a phone to scan, and the phones that have its app.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { Phone } from '@shared/types'
import { api, humanError } from '@client/api'
import { formatRelative } from '@client/format'
import { keys, usePhones, useService } from '@client/queries'
import { Button, Confirm, Link, LoadError, Row, Skeleton, Text, View } from '@ui'
import { Smartphone, Trash2 } from '@ui/icons'
import { buttonBox, buttonText, LIST } from '../look'
import { RowIcon } from '../row-icon'

/** `qr`: a picture of an address, for a phone's camera; a phone has no use for it */
export function Phones({ qr }: { qr?: (text: string) => ReactNode }) {
  const phones = usePhones()
  const service = useService()
  const [removing, setRemoving] = useState<Phone | null>(null)
  const error = phones.error ?? service.error
  if (!phones.data || !service.data)
    return error ? (
      <LoadError
        text={humanError(error)}
        onRetry={() => {
          void phones.refetch()
          void service.refetch()
        }}
        loading={phones.isFetching || service.isFetching}
      />
    ) : (
      <Skeleton className="mt-4 h-64 rounded-2xl" />
    )
  const { publicUrl } = service.data
  return (
    <View className="gap-6 pt-4">
      {!publicUrl ? (
        <Link href="/settings/web" className={`self-center ${buttonBox({ size: 'lg' })}`}>
          <Text className={buttonText({ size: 'lg' })}>Set up web access</Text>
        </Link>
      ) : qr ? (
        <View className="items-center pt-2">
          {qr(publicUrl)}
          <Text className="mt-4 text-center text-[15px] font-medium break-words">{publicUrl.replace('https://', '')}</Text>
        </View>
      ) : null}
      {phones.data.length ? (
        <View role="list" className={LIST}>
          {phones.data.map((p) => (
            <View key={p.id} role="listitem">
              <Row title={p.name} detail={p.here ? 'This phone' : formatRelative(p.seenAt)} icon={<RowIcon of={Smartphone} />}>
                <Button variant="quiet" size="icon-sm" icon={Trash2} label={`Remove ${p.name}`} onPress={() => setRemoving(p)} />
              </Row>
            </View>
          ))}
        </View>
      ) : null}
      {removing ? <Remove phone={removing} onClose={() => setRemoving(null)} /> : null}
    </View>
  )
}

function Remove({ phone, onClose }: { phone: Phone; onClose: () => void }) {
  const qc = useQueryClient()
  const remove = useMutation({
    mutationFn: () => api.removePhone(phone.id),
    onSuccess: () => {
      qc.setQueryData(keys.phones, (list: Phone[] | undefined) => list?.filter((p) => p.id !== phone.id))
      onClose()
    },
  })
  return (
    <Confirm
      open
      onClose={onClose}
      title={`Remove ${phone.name}?`}
      text="It forgets igor and gets no more messages."
      action="Remove"
      destructive
      loading={remove.isPending}
      onConfirm={() => remove.mutate()}
    />
  )
}
