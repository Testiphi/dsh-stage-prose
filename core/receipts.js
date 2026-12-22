// Shared by the progress clock and the web client. A successful billion-context
// receipt has zero or more known overlap notices. Any other suffix (including
// a partial failure) must remain visible. Keep this function self-contained.
export function foldReceipt(line) {
  if (!line.startsWith('📦 [ACP] Compressed ')) return
  // 0.1.216 strips the closing bracket. 0.1.219 appends a timestamp after it.
  const body = line.replace(/\] folded at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u, '')
  const match = /^📦 \[ACP\] Compressed m\d{5,}–m\d{5,}(?:, m\d{5,}–m\d{5,})* → [1-9]\d* block\(s\), ~\d+ tokens saved\.(?: (.+))?$/u.exec(body)
  if (!match) return
  if (!match[1]) return { skipped: 0 }
  const warnings = match[1].split(/; (?=Skipped range )/u)
  const overlap = /^Skipped range \(m\d{5,}\.\.m\d{5,}\) — overlaps an earlier range in the batch; the earlier range takes precedence\. Keep ranges disjoint\.$/u
  if (warnings.every(warning => overlap.test(warning))) return { skipped: warnings.length }
}
