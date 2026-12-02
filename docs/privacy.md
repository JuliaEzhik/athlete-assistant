# Privacy & safety

Chief is built **propose → she decides**. Outbound mail, new meetings, invite responses, and deletions go through the `actions` approval gate. Firestore rules reject client writes that set `status: executed`.

## What is stored

| Data | Where | Notes |
|------|--------|--------|
| OAuth refresh tokens | Secret Manager only | Client stores `secretRef`, never the token |
| Message metadata + 1–2 line summaries | Firestore `users/{uid}/messages` | Full body fetched on demand (~1–2 KB / email) |
| Calendar events + `eventLinks` | Firestore | MS→Google sync; conflicts flagged, never auto-resolved |
| Corrections / memory rules | Firestore | Teacher agent; respect “remember my decisions” |
| Chat history | Firestore `chats/{id}/messages` | Same retention as mail |
| Security log | Firestore | Sign-in, new device, disconnect, delete receipts |

Default retention **12 months** (Settings: 3 / 6 / 12). `expiresAt` + nightly cleanup (+ Firestore TTL as safety net).

## Isolation

Every path is under `users/{uid}/…`. User A cannot read User B’s mail, calendars, chats, or connected accounts — Firestore rules deny it, and local demo stores are keyed per uid (`demo_markus` exists only as an isolation fixture). MFA (demo TOTP `000000`) and session lock gate the shell.

## Hybrid AI

| Task | Default | Badge |
|------|---------|--------|
| Inbox triage / bucket sort | On-device / local rules | **LOCAL** |
| Meeting briefs, drafts, NL meeting parse, teacher | Cloud-capable (demo uses local deterministic) | **LOCAL** / **CLOUD** |
| Self-check vs sources | Same as brief/draft | — |

On phone PWAs, on-device inference may be unavailable — fall back to cloud with an explicit note and keep the badge honest.

## Deletion

- **Disconnect account:** revoke provider tokens (stub), delete Secret Manager version, wipe account-scoped docs, write deletion receipt to Activity.
- **Delete all data:** Settings control clears local Chief state for this device and signs out; production wires Admin recursive delete under `users/{uid}`.
- **Sign out of all devices:** revoke refresh tokens (callable stub).

## Synthetic demo

Hackathon seed data only. No real athlete mail in the repo. See README for how fixtures were generated.
