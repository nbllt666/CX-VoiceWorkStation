import { useId } from 'react'
import { cn } from '@/lib/cn'

export interface SliderProps {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  valueText?: string
  onChange?: (value: number) => void
  className?: string
}

export function Slider({
  label,
  value,
  min = 0,
  max = 127,
  step = 1,
  disabled = false,
  valueText,
  onChange,
  className,
}: SliderProps) {
  const id = useId()
  const display = valueText ?? String(value)

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-[11px] font-medium text-muted">
          {label}
        </label>
        <span className="font-mono text-[11px] tabular-nums text-fg/80">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={display}
        onChange={(event) => onChange?.(Number(event.target.value))}
        style={{ accentColor: 'rgb(var(--vws-accent))' }}
        className={cn(
          'h-2 w-full cursor-pointer appearance-none rounded-full bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        )}
      />
    </div>
  )
}
