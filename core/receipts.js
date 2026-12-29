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

// Server-side receipt statistics for scheduling. The caller must also
// recognize the *entire* line as one of the known forms.
export function receiptStats(line) {
  const match = /^📦 \[ACP\] Compressed (m\d{5,}–m\d{5,}(?:, m\d{5,}–m\d{5,})*) → [1-9]\d* block\(s\), ~([1-9]\d*) tokens saved\./u.exec(line)
  if (!match || !Number.isSafeInteger(+match[2])) return
  for (const range of match[1].split(', ')) {
    const [start, end] = range.slice(1).split('–m').map(Number)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return
  }
  return { ranges: match[1], saved: +match[2], prefixLength: match[0].length }
}

// A protected range is a user-visible warning, not a foldable notice.
// Recognize only the known single exclusion and its two optional clauses.
// The quoted anchor can contain arbitrary text. Never return or retain it.
export function protectedReceipt(line) {
  if (line.length > 4096 || !line.includes(' Excluded ')) return
  const stats = receiptStats(line)
  if (!stats) return
  const warning = line.slice(stats.prefixLength).replace(/\] folded at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/u, '')
  const exclusion = /^ Excluded ([1-9]\d*) protected message\(s\) (m\d{5,}(?:, m\d{5,})*) from compression range \(recent\/last-user zone\) — they stay visible outside the new block; do not target them in another compress call\./u.exec(warning)
  if (!exclusion || Number(exclusion[1]) !== exclusion[2].split(', ').length) return
  const tail = warning.slice(exclusion[0].length)
  // The host normalizes whitespace and takes at most 40 UTF-16 code units.
  const anchor = /^ Last-user anchor \(historical quote, NOT a new user message\): m\d{5,} ".{0,40}"\./.exec(tail)
  const rest = anchor ? tail.slice(anchor[0].length) : tail
  if (rest && !/^ Range truncated at that boundary — [1-9]\d* later message\(s\) \(including replies to the protected message\) stay visible too, so no summary can land above the question it answers \(#3953\)\.$/u.test(rest)) return
  return { ranges: stats.ranges, saved: stats.saved, protectedRange: true }
}
