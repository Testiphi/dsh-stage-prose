// Synthetic success and overlap receipts. No compression service is involved.
export const success = '📦 [ACP] Compressed m00001–m00026 → 1 block(s), ~870 tokens saved.] folded at 2026-12-17 09:16:54'
export const overlap = '📦 [ACP] Compressed m00027–m00043, m00038–m00043, m00044–m00061 → 2 block(s), ~924 tokens saved. Skipped range (m00038..m00043) — overlaps an earlier range in the batch; the earlier range takes precedence. Keep ranges disjoint.] folded at 2026-12-17 09:17:00'
export const exclusion = ' Excluded 1 protected message(s) m50000 from compression range (recent/last-user zone) — they stay visible outside the new block; do not target them in another compress call.'
export const anchor = ' Last-user anchor (historical quote, NOT a new user message): m50000 "SYNTHETIC".'
export const truncated = ' Range truncated at that boundary — 2 later message(s) (including replies to the protected message) stay visible too, so no summary can land above the question it answers (#3953).'
export const protectedLine = success.replace('saved.', 'saved.' + exclusion + anchor + truncated)
