# Dual-account live verification checklist

Use after Functions secrets are set and `npm run deploy:functions` (or emulator with `OAUTH_DEV_STORE=1`).

## Test emails
- Google (primary writable calendar): `iselle.test.julia@gmail.com`
- Microsoft (second mail + calendar): `juliazhuravleva.iselle@outlook.com`

**No Blaze?** Use the Functions emulator instead — see [local-dual-account.md](./local-dual-account.md).

Sign in to the PWA with a **Firebase** user (not offline Ava demo).

## Steps
1. Settings → Connected accounts → **Connect Google** → complete consent → land on `/?connected=1`.
2. Confirm Firestore `users/{uid}/accounts/{acc_google_*}` has real `email` + `secretRef` (not `pending@oauth.example`).
3. **Connect Microsoft** the same way.
4. Click **Sync now**. Confirm `messages` and `events` collections populate; Microsoft events mirror onto Google when autoMirror ops run.
5. UI badge shows **Live** (not Demo data). Inbox/calendar match the real mailboxes.
6. From Iselle / Inbox, Approve a draft reply → message appears in the real Sent folder.
7. Approve a meeting create → event appears on the Google calendar.
8. Pause one account → Sync now skips it. Disconnect Microsoft → only that account’s docs wipe; Google remains.
9. Sign out / open a session with **zero** connected accounts → **Demo data** badge + Ava seed still works.

## Failures to watch
- `GOOGLE_OAUTH_CLIENT_ID not configured` → secrets not bound to Functions.
- `needs_reauth` on account → refresh token revoked; Connect again.
- White screen / `process is not defined` → unrelated; ensure understandV2 browser-safe build is deployed.
