/**
 * CSV exactly like the web mock's export: quote a value when it contains `,` `"` or a newline, double inner quotes,
 * join lines with `\n`, no BOM, no trailing newline.
 */
export function csvCell(value: string | number | boolean | null | undefined) {
  const s = value == null ? '' : String(value)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: readonly (readonly (string | number | boolean | null | undefined)[])[]) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n')
}
