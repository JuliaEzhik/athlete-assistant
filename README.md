# Chief — AI Chief of Staff (hackathon prototype)

Phone-first agent for a professional athlete: **one calendar**, **inbox triage**, **meeting briefs**. The in-app assistant is **Iselle** — she proposes; the athlete decides.

Munich AI hackathon · 7 Dec 2026.

## What it does (3 flows)

1. **One calendar** — Microsoft invitations sync into Google without duplicates; conflicts flagged in a unified Day/Week/Month view.
2. **Inbox triage** — Both mailboxes → 4 buckets (Needs you · Needs manager · Quick reply · No action) with 1–2 line summaries, reasons, sources, **LOCAL/CLOUD** badge. Move a card → lesson (“Learned ✓”).
3. **Briefs + drafts** — Daily briefing, meeting prep with source links, draft replies and NL “set a meeting” as **action cards** — nothing sends or creates without Approve.

## Status

Milestones **M1–M14** complete · **M15** Telegram webhook stub · **M16** demo README.

**Triage accuracy (labelled seed):** **100%** (81/81 vs `expectedBuckets`, `packages/core/src/worker/triage.test.ts`).

**Users:** multi-tenant — each athlete gets `users/{uid}/…` (own mail, calendar, chats). Pitch demo = Ava; anyone else can sign in with email (Firebase, or offline isolated local session). Cross-user reads blocked.

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173 — demo works without a real Firebase project
npm test
npm run seed         # optional: write fixtures under demo/
npm run build:functions
```

Copy `.env.example` → `.env` when you create the Firebase project (`npx firebase apps:sdkconfig WEB`).

Demo walkthrough: [DEMO.md](DEMO.md).

## Architecture

```mermaid
flowchart LR
  Gmail[Gmail + Google Calendar] --> Adapters
  Graph[Microsoft Graph] --> Adapters
  ICS[Forwarded .ics] --> Adapters
  Adapters --> FS[(Firestore users/uid)]
  FS --> PWA[PWA]
  FS --> Fn[Cloud Functions]
  Fn --> SM[Secret Manager]
  Fn --> AI[Firebase AI Logic]
  PWA --> Gate[Approval gate]
```

Details: [docs/architecture.md](docs/architecture.md) · Design: [docs/design.md](docs/design.md) · Privacy: [docs/privacy.md](docs/privacy.md).

### Data model (summary)

Under `users/{uid}/`: `accounts`, `messages`, `events`, `eventLinks`, `people`, `memory`, `actions`, `followups`, `settings`, `reminders`, `corrections`, `chats`, `securityLog`, `agentRuns`. Retention default 12 months (`expiresAt` + nightly cleanup).

### Hybrid AI routing

| Task | Runs | Badge |
|------|------|--------|
| Bucket triage / priority sort | Local rules (+ optional on-device) | **LOCAL** |
| Iselle intent routing | Gemini function calling (Firebase AI Logic, AUTO); regex offline fallback | **CLOUD** / **LOCAL** |
| Daily / meeting briefs, drafts, NL meeting, teacher | Cloud when wired; demo = deterministic local | **LOCAL** / **CLOUD** |
| Self-check claims vs sources | Same path as brief/draft | — |

On phone PWAs, on-device models may be unavailable → cloud fallback with an explicit privacy note.

## Setup (real accounts)

1. **Firebase** — Auth (Google + Microsoft + email), Firestore, Hosting, Functions (**Blaze**), App Check, Remote Config, Secret Manager API enabled.
2. **Google Cloud OAuth** (Web client) — Testing mode; add test users. Redirect URI = Functions `oauthCallback`. Scopes: Gmail read/send/compose, Calendar events/readonly, `openid`, `email`.
3. **Microsoft Entra** — App with `Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`, `offline_access`, `openid`, `email`, `profile`; same Functions redirect. Admin consent may be required.
4. **Functions secrets** (never put these in Vite):
   ```bash
   firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_ID
   firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_SECRET
   firebase functions:secrets:set MICROSOFT_OAUTH_CLIENT_ID
   firebase functions:secrets:set MICROSOFT_OAUTH_CLIENT_SECRET
   firebase functions:secrets:set OAUTH_REDIRECT_URI   # https://europe-west3-<project>.cloudfunctions.net/oauthCallback
   firebase functions:secrets:set APP_ORIGIN           # http://localhost:5173 or hosted URL
   npm run build:functions && npm run deploy:functions
   ```
   Emulator: set the same vars in `functions/.env` and `OAUTH_DEV_STORE=1` (tokens under `users/{uid}/_private`, rules deny client).
5. **Connect in the app** — Sign in with Firebase → Connect Google + Microsoft → Functions exchange code → Secret Manager → `syncAccounts` fills `messages` / `events`. UI shows **Live** (not Demo data). Approve send/create runs `executeAction` server-side.
6. **Seed / offline demo** — With zero live accounts the PWA still uses TEMP Ava seed. `npm run seed` / simulators unchanged.

## Structure

```
apps/web/              # PWA (Vite + React)
packages/core/         # schemas, calendarSync, worker agents
packages/adapters/     # google / microsoft / ics
packages/ui/           # shell, auth, calendar, inbox, assistant
functions/             # OAuth, cleanup, reminders, Telegram stub
scripts/               # seed + simulators
demo/                  # fixtures
docs/                  # architecture, design, privacy
```

## Privacy & safety

- Approval gate for outbound actions (rules block client `executed`).
- Tokens server-side only (`secretRef` in Firestore).
- Per-uid isolation; MFA + session lock; **Delete all data** in Settings.
- Synthetic demo data only in this repo.

## Known limitations

- Live dual-account OAuth/sync/execute is implemented in Functions; configure client secrets + deploy to leave TEMP mock. Offline / zero accounts still uses TEMP Ava seed.
- Telegram replies are JSON stubs (no Bot API send yet). Google Tasks approve path is still simulated. Voice uses Web Speech API where available.
- On-device Gemini Nano availability varies; badge reflects actual path used.
- Microsoft admin-consent / Testing-mode OAuth constraints apply for live jury accounts.
- FCM push needs production wiring.

## What’s next

Wire live OAuth + sync tokens, FCM/Telegram delivery for reminders, Bot inline Approve buttons, optional Tasks + vector search over summaries.
