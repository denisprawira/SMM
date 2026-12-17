import { useIsMutating, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Topbar } from '@/components/layout/topbar'
import { StatStrip } from '@/components/stat-strip'
import { PageContent, PageHeader } from '@/components/page'
import { appNow } from '@/lib/clock'
import { PLATFORM_LABEL } from '@/lib/types'
import { accountLabel, analyticsQueryOptions, resolveFilters, useAnalyticsMeta, type AnalyticsData, type SortKey } from './api'
import { PerformanceByPlatformCard, PlatformComparisonCard, TopContentCard } from './breakdowns'
import { EngagementOverTimeCard, PublishingFrequencyCard, ViewsOverTimeCard } from './charts'
import { AnalyticsFilterBar } from './filters'
import { compact, percent, rangeLabel, signedInt, signedPct, signedPt, trendOf } from './format'
import { AnalyticsEmpty, ApiErrorCard, ChartSkeleton, MetricSkeleton, TableSkeleton } from './states'

const route = getRouteApi('/_app/analytics')

/** Re-renders every 30s so "Data refreshed 14 min ago" stays truthful (server clock, DESIGN §10.2). */
function useNow(interval = 30_000) {
  const [now, setNow] = useState(() => appNow())
  useEffect(() => {
    const id = setInterval(() => setNow(appNow()), interval)
    return () => clearInterval(id)
  }, [interval])
  return now
}

function AnalyticsHeader() {
  return <PageHeader title="Analytics" description="Performance pulled from each platform’s API. Metrics a platform doesn’t report are marked N/A, never estimated." />
}

export function AnalyticsPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const meta = useAnalyticsMeta()
  const filters = resolveFilters(search, meta)
  const { data } = useSuspenseQuery(analyticsQueryOptions(filters))
  const refreshing = useIsMutating({ mutationKey: ['analytics', 'refresh'] }) > 0
  const now = useNow()

  const sort = search.sort ?? 'views'
  const setSort = (value: SortKey) => navigate({ search: (prev) => ({ ...prev, sort: value === 'views' ? undefined : value }), replace: true, resetScroll: false })
  const clearFilters = () => navigate({ search: (prev) => ({ ...prev, platform: undefined, account: undefined }), replace: true })

  const failing = data.platforms.filter((p) => data.sync[p].status === 'error')
  const period = search.range === 'custom' ? rangeLabel(data.window.from, data.window.to) : `Last ${data.window.days} days`
  const scope = filters.account === 'all' ? 'all accounts' : accountLabel(filters.account, meta)

  return (
    <>
      <Topbar breadcrumb={[{ label: 'Analytics' }]} />
      <PageContent className="xl:gap-5">
        <AnalyticsHeader />
        <AnalyticsFilterBar refreshedAt={data.refreshedAt} now={now} />
        {data.empty ? (
          <AnalyticsEmpty reason={data.empty} onClearFilters={clearFilters} />
        ) : (
          <>
            {failing.map((p) => (
              <ApiErrorCard key={p} platform={p} sync={data.sync[p]} now={now} />
            ))}
            <MetricsRow data={data} />
            <div className="grid gap-4 xl:grid-cols-2">
              <ViewsOverTimeCard daily={data.daily} platforms={data.platforms} loading={refreshing} />
              <EngagementOverTimeCard daily={data.daily} loading={refreshing} />
            </div>
            <div className="grid items-start gap-4 xl:grid-cols-2">
              <PublishingFrequencyCard daily={data.daily} loading={refreshing} />
              <PerformanceByPlatformCard rows={data.byPlatform} loading={refreshing} />
            </div>
            <PlatformComparisonCard rows={data.byPlatform} description={`${period} · ${scope}`} />
            <TopContentCard rows={data.content} sort={sort} onSortChange={setSort} />
          </>
        )}
      </PageContent>
    </>
  )
}

/* ── KPI row ───────────────────────────────────────────────────────── */

function MetricsRow({ data }: { data: AnalyticsData }) {
  const m = data.metrics
  const pct = (d: number | null) => (d === null ? '—' : signedPct(d))
  const reachNote = data.reachExcludes.length ? `excl. ${data.reachExcludes.map((p) => PLATFORM_LABEL[p]).join(', ')}` : 'vs prev.'
  const delta = (d: number | null, text: string) => ({ trend: trendOf(d), delta: text })
  return (
    <StatStrip
      layout="grid-cols-2 md:grid-cols-4 xl:flex"
      items={[
        { label: 'Views', value: compact(m.views.value ?? 0), ...delta(m.views.delta, pct(m.views.delta)), note: 'vs prev.' },
        m.reach.value === null
          ? { label: 'Reach', value: 'N/A', note: 'Not reported' }
          : { label: 'Reach', value: compact(m.reach.value), ...delta(m.reach.delta, pct(m.reach.delta)), note: reachNote },
        { label: 'Likes', value: compact(m.likes.value ?? 0), ...delta(m.likes.delta, pct(m.likes.delta)), note: 'vs prev.' },
        { label: 'Comments', value: compact(m.comments.value ?? 0), ...delta(m.comments.delta, pct(m.comments.delta)), note: 'vs prev.' },
        { label: 'Shares', value: compact(m.shares.value ?? 0), ...delta(m.shares.delta, pct(m.shares.delta)), note: 'vs prev.' },
        { label: 'Eng. rate', value: percent(m.engRate.value ?? 0), ...delta(m.engRate.delta, signedPt(m.engRate.delta ?? 0)), note: 'vs prev.' },
        { label: 'Published', value: String(m.posts.value ?? 0), trend: trendOf(m.posts.delta, 0), delta: signedInt(m.posts.delta ?? 0), note: 'posts' },
      ]}
    />
  )
}

/* ── Route pending state ───────────────────────────────────────────── */

/** Shown while the platform APIs respond (route `pendingComponent`): live filters, skeleton body. */
export function AnalyticsPending() {
  const now = useNow()
  return (
    <>
      <Topbar breadcrumb={[{ label: 'Analytics' }]} />
      <PageContent className="xl:gap-5">
        <AnalyticsHeader />
        <AnalyticsFilterBar now={now} />
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 md:gap-3 xl:flex" role="status" aria-label="Loading metrics">
          {Array.from({ length: 7 }, (_, i) => (
            <MetricSkeleton key={i} className="xl:flex-1" />
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <ChartSkeleton className="h-[312px]" />
          <ChartSkeleton className="h-[312px]" />
        </div>
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <ChartSkeleton className="h-[272px]" />
          <ChartSkeleton className="h-[220px]" />
        </div>
        <TableSkeleton rows={4} />
        <TableSkeleton rows={5} />
      </PageContent>
    </>
  )
}
