# Server issues

Found by client agents. Each entry has repro steps and the workaround used in the client.

## 1. `GET /study/stats`: `retention30d` is 0 both for "no data" and for "remembered nothing"

- Filed by: mobile (Phase B), 2026-12-19
- Severity: low (display only)
- Where: `apps/server/src/services/study.ts`, `studyStats()`: `retention30d: retN ? ret_ok / retN : 0`

Retention counts only reviews of cards that were in the review state (`state_before = 2`). A
new user who has graded only new or learning cards gets `retention30d: 0`, which a client
shows as "0% remembered". That reads as failure.

Repro:

1. Create a few new cards in a deck and grade them all Good in one review session.
2. `curl -H "authorization: Bearer $TOKEN" http://localhost:3000/api/v1/study/stats`
3. The response has `"reviewsToday": 3, "reviews30d": 3, "retention30d": 0`.

Suggested fix: return `retention30d: null` (or add `retentionSamples: retN`) when `retN` is 0,
and update the `StudyStats` schema in `packages/shared`.

Mobile workaround: shows "–" for Remembered when `retention30d` is 0.
