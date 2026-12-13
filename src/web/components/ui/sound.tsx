import { Pause, Play } from 'lucide-react'
import { useRef, useState } from 'react'
import { formatDuration } from '@client/format'
import { Button } from './button'

/** A recording: play, stop, how far it is. */
export function Sound({ src, name }: { src: string; name: string }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(0)
  const toggle = () => (playing ? audio.current!.pause() : void audio.current!.play().catch(() => {}))
  const done = length ? (at / length) * 100 : 0
  return (
    <div className="flex w-80 max-w-full items-center gap-3 rounded-xl border bg-card py-2.5 pr-4 pl-3 shadow-soft">
      <Button variant="secondary" size="icon" aria-label={`${playing ? 'Pause' : 'Play'} ${name}`} onClick={toggle} className="shrink-0">
        {playing ? <Pause /> : <Play />}
      </Button>
      <div className="min-w-0 flex-1">
        <a
          href={src}
          download={name}
          aria-label={`Save ${name}`}
          className="block truncate rounded text-[14px] font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          {name}
        </a>
        <div className="flex items-center gap-3">
          <input
            type="range"
            aria-label={`Where ${name} is`}
            aria-valuetext={formatDuration(at * 1000)}
            min={0}
            max={length || 1}
            step="any"
            value={at}
            onChange={(e) => {
              audio.current!.currentTime = e.target.valueAsNumber
              setAt(e.target.valueAsNumber)
            }}
            style={{ backgroundImage: `linear-gradient(to right, var(--color-brand) ${done}%, var(--color-border-strong) ${done}%)` }}
            className="h-1 min-w-0 flex-1 cursor-pointer appearance-none rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring [&::-moz-range-thumb]:size-0 [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:size-0 [&::-webkit-slider-thumb]:appearance-none"
          />
          <span className="text-[12px] text-muted-foreground tabular-nums">{at || length ? formatDuration((at || length) * 1000) : null}</span>
        </div>
      </div>
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setAt(0)}
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        // what a browser recorded doesn’t say how long it is
        onDurationChange={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
      />
    </div>
  )
}
