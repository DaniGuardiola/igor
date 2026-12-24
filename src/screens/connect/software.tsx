// What a provider runs in the computer (Claude Code, Codex): its version, a newer one to update to, and the one before.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, humanError } from '@client/api'
import { host } from '@client/host'
import { keys, storeBrain } from '@client/queries'
import type { BrainStatus } from '@shared/types'
import { Appear, Button, Confirm, Text, View } from '@ui'
import { RefreshCw } from '@ui/icons'
import { Problem, Waiting } from './parts'

export function Software({ brain }: { brain: BrainStatus }) {
  const sw = brain.software
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const check = useMutation({ mutationFn: api.checkBrains, onSuccess: (list) => qc.setQueryData(keys.brains, list), onError: (e) => host.error(humanError(e)) })
  // said under the button
  const update = useMutation({ mutationFn: () => api.updateBrain(brain.id), onSuccess: (s) => storeBrain(qc, s), onError: () => {} })
  const back = useMutation({
    mutationFn: () => api.rollbackBrain(brain.id),
    onSuccess: (s) => {
      storeBrain(qc, s)
      setAsking(false)
    },
    onError: (e) => host.error(humanError(e)),
  })
  const installing = sw?.phase === 'installing' || update.isPending
  // brains.changed says how it goes; this covers a missed one
  useEffect(() => {
    if (!installing) return
    const t = setInterval(() => void qc.invalidateQueries({ queryKey: keys.brains }), 3_000)
    return () => clearInterval(t)
  }, [installing, qc])
  if (!sw?.version) return null
  const error = update.error ? humanError(update.error) : sw.phase === 'failed' ? sw.error : null
  return (
    <View className="mt-4 w-full items-center gap-3">
      <View className="flex-row items-center gap-1">
        <Text className="text-[13px] text-muted-foreground">{`${sw.name} ${sw.version}`}</Text>
        <Button variant="quiet" size="icon-xs" icon={RefreshCw} label="Check for updates" loading={sw.phase === 'checking' || check.isPending} disabled={installing} onPress={() => check.mutate()} />
      </View>
      {installing ? (
        <Waiting>{sw.progress ?? 'Updating'}</Waiting>
      ) : sw.update ? (
        <Appear>
          <Button variant="outline" size="sm" onPress={() => update.mutate()}>
            {`Update to ${sw.update}`}
          </Button>
        </Appear>
      ) : null}
      {error && !installing ? <Problem>{error}</Problem> : null}
      {sw.previous && !installing ? (
        <Button variant="quiet" size="sm" onPress={() => setAsking(true)}>
          Previous version
        </Button>
      ) : null}
      <Confirm open={asking} onClose={() => setAsking(false)} title={`Go back to ${sw.name} ${sw.previous}?`} action="Go back" loading={back.isPending} onConfirm={() => back.mutate()} />
    </View>
  )
}
