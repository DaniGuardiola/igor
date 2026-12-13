// What an assistant wrote in the same text meanwhile, over the owner's own.
import { Appear, Scroll, Text } from '@ui'

export const Theirs = ({ text }: { text: string }) => (
  <Appear role="status" label="Changed meanwhile" className="mb-3 gap-2 rounded-2xl border border-warning/40 bg-warning-soft px-4 py-3">
    <Text className="text-[13px] font-medium text-warning-foreground">{text.trim() ? 'Changed meanwhile' : 'Deleted meanwhile'}</Text>
    {text.trim() ? (
      <Scroll className="max-h-56">
        <Text className="text-[14px] leading-relaxed whitespace-pre-wrap">{text.trim()}</Text>
      </Scroll>
    ) : null}
  </Appear>
)
