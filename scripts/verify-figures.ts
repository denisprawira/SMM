type Check = { name: string; passed: boolean; detail: string }

const apiUrl = (process.env.VERIFY_FIGURES_API_URL ?? process.env.API_URL ?? 'http://localhost:3100').replace(/\/$/, '')
const origin = process.env.WEB_ORIGIN ?? 'http://localhost:5173'
const checks: Check[] = []
const payloads = new Map<string, any>()
const compactCount = (n: number) => n >= 999_500 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 99_950 ? `${Math.round(n / 1000)}K` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n))

function check(name: string, condition: unknown, detail: string) {
  checks.push({ name, passed: Boolean(condition), detail })
}

async function fetchResponse(path: string, cookie?: string) {
  return fetch(`${apiUrl}${path}`, { headers: { ...(cookie ? { Cookie: cookie } : {}) } })
}

async function getJson(label: string, path: string, cookie: string) {
  try {
    const response = await fetchResponse(path, cookie)
    const text = await response.text()
    if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 240)}`)
    const data = text ? JSON.parse(text) : null
    payloads.set(label, data)
    checks.push({ name: `GET ${path}`, passed: true, detail: `${response.status}` })
    return data
  } catch (error) {
    checks.push({ name: `GET ${path}`, passed: false, detail: (error as Error).message })
    return null
  }
}

async function getText(label: string, path: string, cookie: string) {
  try {
    const response = await fetchResponse(path, cookie)
    const text = await response.text()
    if (!response.ok) throw new Error(`${response.status} ${text.slice(0, 240)}`)
    payloads.set(label, text)
    checks.push({ name: `GET ${path}`, passed: response.headers.get('content-type')?.includes('text/csv') === true, detail: `${response.status}, ${text.split('\n').length - 1} CSV rows` })
    return text
  } catch (error) {
    checks.push({ name: `GET ${path}`, passed: false, detail: (error as Error).message })
    return null
  }
}

async function main() {
  let cookie = ''
  try {
    const login = await fetch(`${apiUrl}/api/auth/dev-login`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'usr_maya' }),
      redirect: 'manual',
    })
    const headers = login.headers as Headers & { getSetCookie?: () => string[] }
    const cookieHeader = headers.getSetCookie?.().join('; ') ?? login.headers.get('set-cookie') ?? ''
    cookie = cookieHeader.split(';').find((part) => part.trim().startsWith('relay_session='))?.trim() ?? ''
    check('Sandbox login', login.status === 204 && cookie.length > 0, `${login.status}${cookie ? ', session cookie set' : ', no session cookie'}`)
  } catch (error) {
    check('Sandbox login', false, (error as Error).message)
  }

  if (cookie) {
    await getJson('health', '/api/health', '')
    await Promise.all([
      getJson('session', '/api/session', cookie),
      getJson('overview', '/api/overview', cookie),
      getJson('overview-7d', '/api/overview?range=7d', cookie),
      getJson('overview-90d', '/api/overview?range=90d', cookie),
      getJson('analytics-meta', '/api/analytics/meta', cookie),
      getJson('analytics', '/api/analytics?from=2025-10-23&to=2025-11-21', cookie),
      getJson('best-times', '/api/analytics/best-times?limit=3', cookie),
      getJson('drive', '/api/drive', cookie),
      getJson('folders', '/api/drive/folders', cookie),
      getJson('drive-recent', '/api/drive/listings/recent', cookie),
      getJson('drive-files', '/api/drive/files?ids=f_autumn', cookie),
      getJson('drive-images', '/api/drive/images', cookie),
      getJson('library-files', '/api/library/files', cookie),
      getJson('accounts', '/api/accounts', cookie),
      getJson('account', '/api/accounts/acc_ig_studio', cookie),
      getJson('calendar', '/api/calendar/posts?month=2025-11', cookie),
      getJson('occupancy', '/api/calendar/occupancy?from=2025-11-27&to=2025-11-29', cookie),
      getJson('draft', '/api/drafts/current', cookie),
      getJson('monitoring', '/api/monitoring/jobs', cookie),
      getJson('failed-count', '/api/monitoring/jobs/failed-count', cookie),
      getJson('job-detail', '/api/monitoring/jobs/job_8f21c4', cookie),
      getJson('workspace', '/api/settings/workspace', cookie),
      getJson('team', '/api/settings/team', cookie),
      getJson('profile', '/api/me/profile', cookie),
      getJson('notifications', '/api/me/notifications', cookie),
      getJson('slack-channels', '/api/settings/notifications/slack/channels', cookie),
      getJson('integrations', '/api/settings/integrations', cookie),
    ])
    await getText('monitoring-export', '/api/monitoring/jobs/export?range=nov-2025', cookie)
  }

  const session = payloads.get('session')
  if (session) {
    check('Session figures', session.workspace?.members === 5 && session.workspace?.connectedAccounts === 9 && session.failedJobs === 3,
      `members ${session.workspace?.members}, accounts ${session.workspace?.connectedAccounts}, failed ${session.failedJobs}`)
  }
  const overview = payloads.get('overview')
  if (overview) {
    check('Overview figures', overview.metrics?.published?.value === 148 && overview.metrics?.scheduled?.value === 36 && overview.metrics?.attention?.failed === 3 && overview.metrics?.attention?.reauth === 2 && overview.metrics?.views?.value === '1.28M' && overview.metrics?.engagementRate?.value === 6.8,
      `published ${overview.metrics?.published?.value}, scheduled ${overview.metrics?.scheduled?.value}, attention ${overview.metrics?.attention?.failed}/${overview.metrics?.attention?.reauth}, views ${overview.metrics?.views?.value}, rate ${overview.metrics?.engagementRate?.value}%`)
  }
  const overviewWeek = payloads.get('overview-7d')
  if (overviewWeek) check('Overview 7-day figures',
    overviewWeek.metrics?.published?.value === 39 && overviewWeek.metrics?.published?.delta === 1 &&
      overviewWeek.metrics?.views?.value === '351K' && overviewWeek.metrics?.views?.deltaPct === 3.8 &&
      overviewWeek.metrics?.engagement?.value === '21.4K' && overviewWeek.metrics?.engagement?.deltaPct === -11.7 &&
      overviewWeek.metrics?.engagementRate?.value === 6.1 && overviewWeek.metrics?.engagementRate?.deltaPt === -0.5 &&
      overviewWeek.trend?.length === 7 && overviewWeek.trend[0]?.date === '2025-11-15' &&
      JSON.stringify(overviewWeek.platformSplit?.map((row: any) => [row.platform, row.value, row.deltaPct])) === JSON.stringify([
        ['tiktok', '163K', -5], ['instagram', '105K', 3], ['youtube', '59K', 20], ['facebook', '25K', 45],
      ]),
    `published ${overviewWeek.metrics?.published?.value}, views ${overviewWeek.metrics?.views?.value}, engagement ${overviewWeek.metrics?.engagement?.value}, rate ${overviewWeek.metrics?.engagementRate?.value}%`)
  const overviewQuarter = payloads.get('overview-90d')
  if (overviewQuarter) check('Overview 90-day figures',
    overviewQuarter.metrics?.published?.value === 409 && overviewQuarter.metrics?.published?.delta === 24 &&
      overviewQuarter.trend?.length === 90 && overviewQuarter.trend[0]?.date === '2025-08-24' &&
      JSON.stringify(overviewQuarter.platformSplit?.map((row: any) => [row.platform, row.value, row.deltaPct])) === JSON.stringify([
        ['tiktok', '1.70M', 14], ['instagram', '1.06M', 13], ['youtube', '547K', 12], ['facebook', '238K', 12],
      ]),
    `published ${overviewQuarter.metrics?.published?.value}, trend ${overviewQuarter.trend?.length} days`)
  const meta = payloads.get('analytics-meta')
  if (meta) check('Analytics window and groups', meta.dataStart === '2025-08-24' && meta.dataEnd === '2025-11-21' && meta.accounts?.length === 5,
    `${meta.dataStart} to ${meta.dataEnd}, ${meta.accounts?.length} groups`)
  const analytics = payloads.get('analytics')
  if (analytics) check('Analytics default figures', analytics.window?.days === 30 && compactCount(analytics.metrics?.views?.value ?? 0) === '1.28M' && analytics.metrics?.engRate?.value === 6.8,
    `${analytics.window?.days} days, views ${compactCount(analytics.metrics?.views?.value ?? 0)}, engagement rate ${analytics.metrics?.engRate?.value}%`)

  const drive = payloads.get('drive')
  if (drive) check('Drive storage and scheduled posts', drive.storage?.usedTb === 1.24 && drive.storage?.totalTb === 2 && drive.scheduledPosts === 12,
    `${drive.storage?.usedTb} TB of ${drive.storage?.totalTb} TB, ${drive.scheduledPosts} scheduled posts`)
  const folders = payloads.get('folders')
  if (folders) check('Drive folder index', folders.length === 11, `${folders.length} folders`)
  const library = payloads.get('library-files')
  if (library) check('Library file count', library.length === 15, `${library.length} files`)
  const accounts = payloads.get('accounts')
  if (accounts) check('Account cards', accounts.length === 9, `${accounts.length} accounts`)
  const calendar = payloads.get('calendar')
  if (calendar) {
    const targets = calendar.flatMap((post: { targets: unknown[] }) => post.targets)
    const counts = Object.fromEntries(['published', 'scheduled', 'processing', 'failed'].map((status) => [status, targets.filter((target: any) => target.status === status).length]))
    check('Calendar status split', targets.length === 179 && JSON.stringify(counts) === JSON.stringify({ published: 138, scheduled: 36, processing: 2, failed: 3 }),
      `${targets.length} targets; ${JSON.stringify(counts)}`)
  }
  const draft = payloads.get('draft')
  if (draft) check('Create Post seed draft', draft.mediaIds?.[0] === 'f_autumn' && draft.targetIds?.length === 4 && draft.showErrors === false && draft.touched === true,
    `${draft.mediaIds?.length} media, ${draft.targetIds?.length} targets, touched ${draft.touched}`)
  const monitoring = payloads.get('monitoring')
  if (monitoring) check('Monitoring status split', monitoring.counts?.all === 182 && monitoring.counts?.scheduled === 36 && monitoring.counts?.published === 138 && monitoring.counts?.failed === 3,
    `${monitoring.counts?.all} targets; scheduled ${monitoring.counts?.scheduled}, published ${monitoring.counts?.published}, failed ${monitoring.counts?.failed}`)
  const failed = payloads.get('failed-count')
  if (failed) check('Sidebar failed badge', failed.count === 3, `${failed.count} failed jobs`)
  const best = payloads.get('best-times')
  if (best) check('Best time suggestions', best[0]?.date === '2025-11-27' && best[0]?.minutes === 1080, `${best[0]?.date} ${best[0]?.label}`)
  const draftTeam = payloads.get('team')
  if (draftTeam) check('Team list', draftTeam.some((member: { email?: string }) => member.email === 'maya@northwind.studio'), `${draftTeam.length} rows`)
  const notifications = payloads.get('notifications')
  if (notifications) check('Notification catalog', notifications.events?.length === 7, `${notifications.events?.length} events`)
  const slack = payloads.get('slack-channels')
  if (slack) check('Slack channels', slack.length === 4, `${slack.length} sandbox channels`)

  const width = Math.max(...checks.map((item) => item.name.length), 5)
  for (const item of checks) {
    const result = item.passed ? 'PASS' : 'FAIL'
    process.stdout.write(`${result.padEnd(4)}  ${item.name.padEnd(width)}  ${item.detail}\n`)
  }
  const failedChecks = checks.filter((item) => !item.passed)
  process.stdout.write(`\n${checks.length - failedChecks.length}/${checks.length} checks passed against ${apiUrl}\n`)
  if (failedChecks.length) process.exitCode = 1
}

void main().catch((error) => {
  process.stderr.write(`${(error as Error).stack ?? error}\n`)
  process.exitCode = 1
})
