import type { Trend } from '@/lib/types'
import { cn } from '@/lib/utils'

export type StatItem = {
  label: string
  value: string
  /** Short change text, e.g. "+12.4%" or "3 failed". */
  delta?: string
  trend?: Trend
  note?: string
  /** `warning` tints the cell (e.g. "Needs attention" > 0). */
  tone?: 'default' | 'warning'
  /** Makes the cell a button (e.g. "Needs reply → Show them"). */
  onClick?: () => void
  className?: string
}

const DELTA_TONE: Record<Trend, string> = {
  up: 'text-success-text',
  down: 'text-danger-text',
  neutral: 'text-muted-foreground',
}

/**
 * Figma "Stat" strip (53:311): KPIs in one bordered row split by 1px dividers,
 * replacing separate metric cards. Two columns below md.
 */
export function StatStrip({ items, className, layout = 'grid-cols-2 md:flex' }: { items: StatItem[]; className?: string; /** Grid/flex classes for the cells. */ layout?: string }) {
  // Cells draw their own top/left borders; the -1px offset inside the clipped
  // frame hides the outer ones, so dividers stay right at any column count.
  return (
    <div className={cn('overflow-hidden rounded-xl border', className)}>
      <div className={cn('-mt-px -ml-px grid', layout)}>
      {items.map((item) => {
        const body = (
          <>
            <span className="truncate text-body-sm text-muted-foreground">{item.label}</span>
            <span className="text-metric whitespace-nowrap text-foreground tabular-nums">{item.value}</span>
            {(item.delta || item.note) && (
              <span className="flex min-w-0 items-center gap-1.5 text-caption">
                {item.delta && (
                  <span className={cn('shrink-0 font-medium tabular-nums', item.tone === 'warning' ? 'text-warning-text' : DELTA_TONE[item.trend ?? 'neutral'])}>{item.delta}</span>
                )}
                {item.note && <span className="truncate text-tertiary">{item.note}</span>}
              </span>
            )}
          </>
        )
        const cell = cn(
          'flex min-w-0 flex-1 flex-col gap-1 border-t border-l border-border px-4 py-3.5 text-left',
          item.tone === 'warning' && 'bg-warning-subtle',
          item.className,
        )
        return item.onClick ? (
          <button
            key={item.label}
            type="button"
            onClick={item.onClick}
            className={cn(cell, 'transition-colors outline-none hover:bg-subtle focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted')}
          >
            {body}
          </button>
        ) : (
          <div key={item.label} className={cell}>
            {body}
          </div>
        )
      })}
      </div>
    </div>
  )
}
