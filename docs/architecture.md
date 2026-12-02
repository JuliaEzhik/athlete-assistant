# Architecture

```mermaid
flowchart LR
  Gmail[Gmail + Google Calendar] --> Adapters
  Graph[Microsoft Graph] --> Adapters
  ICS[Forwarded .ics fallback] --> Adapters
  Adapters --> Firestore[(users/uid Firestore)]
  Firestore --> PWA[PWA phone shell]
  Firestore --> Functions[Cloud Functions]
  Functions --> SecretManager[Secret Manager]
  Functions --> AI[Firebase AI Logic]
  Functions --> TG[Telegram webhook optional]
  PWA --> Gate[ApprovalGate]
  Gate --> Functions
```

## Packages

| Package | Role |
|---------|------|
| `apps/web` | Vite PWA host |
| `packages/core` | Schemas, `calendarSync`, worker (triage, briefs, drafts, assistant, teacher, reminders, cleanup) |
| `packages/adapters` | Google / Microsoft / ICS interfaces |
| `packages/ui` | Auth, tabs, calendar, inbox, assistant, settings |
| `functions` | OAuth, disconnect, cleanup/reminders stubs, Telegram webhook |

## Calendar sync (no duplicates)

`calendarSync` links MS→Google by `msEventId` then `iCalUID`, dedupes manually copied events, updates on reschedule, flags conflicts across both calendars. Idempotent hashes. Unit-tested against seed fixtures.

## Worker agent

1. Inject athlete profile + `memory.rules` / `examples`.
2. Tools: search mail, calendars, free/busy, people, follow-ups.
3. JSON schemas + self-check against cited sources.
4. Hybrid: local triage; cloud for hard briefs/drafts when wired.
5. Every outbound path → `actions` → Approve / Edit / Reject → execute.

## Auth & multi-tenant (isolated systems)

Many athletes can use Chief. Each signs in with Firebase Auth (Google / Microsoft / email) and connects **their own** Gmail / Microsoft mail + calendars. Everything — accounts, messages, events, chats, memory, actions — lives under `users/{uid}/…`.

Isolation guarantees:

- Firestore rules: `request.auth.uid == uid` on every path (no cross-user reads/writes).
- OAuth tokens in Secret Manager only (`secretRef` in that user’s `accounts`).
- Client stores (inbox, chat) keyed by uid — one user’s data never loads into another’s session.
- Hackathon pitch UI uses a single demo athlete (Ava); that does not change the multi-user model.
