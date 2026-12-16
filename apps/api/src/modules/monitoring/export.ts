import { PLATFORM_LABEL, type JobPost, type JobTarget } from '@smm/shared'
import { MONITORING_CSV_COLUMNS, publishedLabelAt, scheduledLabelAt, STATUS_LABEL } from '@smm/shared/monitoring'
import { toCsv } from '../../common/csv.js'

/**
 * Spreadsheet formula injection (REVIEW W6-2): a free-text cell that starts with `=`, `+`, `-`, `@`, tab or CR is
 * prefixed with `'` so Excel / Sheets treat it as text. Applied to the user-controlled columns only (post title,
 * Drive file name). Account handles keep their leading `@` (platform handles are `[A-Za-z0-9._]`, never a formula),
 * so the seeded export stays byte-identical to the mock's.
 */
export const defuseFormula = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s)

export type ExportRow = { post: JobPost; target: JobTarget }

/** The mock's CSV, row for row: same columns, labels, escaping, `\n` joins, no BOM, no trailing newline. */
export function monitoringCsv(rows: ExportRow[], tz: string, today: string): string {
  return toCsv([
    MONITORING_CSV_COLUMNS,
    ...rows.map(({ post, target }) => [
      target.id,
      defuseFormula(post.title),
      defuseFormula(post.file),
      PLATFORM_LABEL[target.platform],
      target.accountHandle,
      scheduledLabelAt(post.scheduledAt, tz, today),
      target.status === 'published' ? (publishedLabelAt(target.publishedAt, tz, today) ?? '') : '',
      STATUS_LABEL[target.status],
      target.status === 'failed' ? (target.error?.message ?? '') : '',
    ]),
  ])
}
