# Cursor build prompt: "AI Chief of Staff" for a professional athlete

You are building a hackathon prototype for the challenge **"AI Chief of Staff for a Professional Athlete"** (Munich AI hackathon, 7 Dec 2026, submission by 17:00 Berlin: repo link + 5-minute live demo). Work step by step, follow the build order in section 14, and after each milestone run tests and tell me what works and what doesn't. Never invent facts about APIs: read the current docs first (links in section 15). Where my prompt and the docs differ, the docs win; tell me what you changed.

---

## 1. Goal (one paragraph)

Build a small, useful, **phone-first** agent that gives a top athlete back time in her day: **one calendar instead of two**, an **inbox sorted by what matters**, and a **short briefing before every meeting**. The agent **proposes, she decides**. Nothing is sent, accepted, created or deleted without her explicit approval. Every summary and brief must link back to the source emails.

### The challenge in short (from the organizers)
- The athlete (Olympic sport) runs a small business on her phone: sponsors, media requests, federation meetings, website enquiries, appointments.
- **Two worlds, two calendars:** main account is **Gmail** (personal address, own domain, forwarded old address, Google Calendar, Google Tasks, website enquiries). Her sport runs through a **second, separate Microsoft account** from the national federation (own mailbox + calendar, many meeting invitations). She copies the federation appointments into Google by hand today.
- **Phone is the office.** A desktop-only dashboard will not be used.
- **Out of scope:** finance, bookkeeping, tax. Social media (WhatsApp, Instagram, LinkedIn, Facebook) is only a possible extension.

### Required tasks, in order of priority (from her management)
1. **One calendar:** read invitations/appointments from the Microsoft account and bring them into Google Calendar automatically, **without duplicates**, and **flag conflicts**.
2. **Inbox triage:** read new emails from both accounts, summarise each in 1–2 lines, sort by priority, mark what needs her decision, her manager's, or no action.
3. **Daily briefing:** one short message each morning: today's appointments, the most important open emails and deadlines.
4. **Meeting preparation:** before each meeting a short brief: who, what was said before, what is open, what she wants to get out of it.
5. **Draft replies:** suggested answers to routine emails that she approves with one tap.
- Stretch: tasks from emails into Google Tasks; Telegram/WhatsApp channel for briefing + approvals; voice input; short summary of new LinkedIn messages.

### Jury criteria (design everything against these)
1. **Would she use it on her phone tomorrow?**
2. **Are priorities right** on a test inbox the jury prepared?
3. **Does every summary and brief point to the emails it is based on?**
4. **Is nothing sent without approval?**

### Deliverables
- A working prototype with a **phone-friendly interface** (PWA) and optionally a Telegram channel.
- A **demo** (5 min) covering the three flows: (a) a Microsoft invitation arrives and appears in Google **exactly once**; (b) a full inbox turns into a **ranked list with summaries**; (c) a **meeting brief** is generated. Plus our extras: reschedule detection, follow-up caught (see section 13).
- A **README** with setup, data sources, architecture and limits.
- Data: **no real data**. Two synthetic mailboxes and calendars (Google test account + Microsoft test account, or exported sample data).

### Hackathon ground rules that affect us
- Repo link + 5-minute live demo by 17:00 Berlin. Document data sources and how synthetic data was generated.
- Semvec memory (`pip install semvec`) is **optional** for this challenge ("use it if it helps"). Default plan: Firestore-based memory; Semvec only as a stretch (section 14).
- If we claim "with memory is better", be honest and measurable (e.g. fewer corrections per week); don't overclaim.
- No real customer/partner data, no real tokens or secrets in the repo.

---

## 2. Architecture overview

```
 Gmail + Google Calendar ──┐                                         ┌── PWA (phone-first)
 Microsoft Graph (mail+cal)┼─► Adapter layer ─► Unified Firestore ◄──┤   Inbox / Calendar / Waiting / Settings
 Forwarded .ics/.eml (fallback)┘   (normalize)      (single DB)       └── Telegram bot (optional)
                                        │
                           Cloud Functions (server): sync, triage, briefs, drafts, nightly cleanup
                           Secret Manager: OAuth refresh tokens / client secrets (never in client)
                           Firebase AI Logic: on-device (quick private sorting) + cloud model (briefs, drafts, hard cases)
                           Worker agent  ◄── rules + examples ◄── Teacher agent (learns from her taps)
```

Principles:
- **Adapters isolate providers.** Everything downstream sees only one normalized schema (`Message`, `Event`, `Person`). Adding an adapter must not change UI or agents.
- **Deterministic code for calendar sync** (no LLM decides what to write to a calendar). LLMs only classify, summarise, draft, and propose.
- **Human approval gate** for every outbound action (send email, create/accept/delete event, create task). Implemented as an `actions` collection with status `proposed → approved → executed | rejected`. Only an approved action is executed by a Cloud Function.
- **Tokens stay server-side.** The browser never sees OAuth refresh tokens.
- **Store IDs + metadata + summaries, not full bodies.** Fetch the full body on demand from the source.

---

## 3. Adapter layer

Create `packages/adapters` with a common interface:

```ts
interface MailAdapter {
  id: 'google' | 'microsoft' | 'ics-fallback';
  listChanges(account: Account, cursor?: string): Promise<{ messages: NormalizedMessage[]; deleted: string[]; nextCursor: string }>;
  fetchBody(account: Account, messageId: string): Promise<string>;          // on demand only
  createDraft?(...): Promise<...>; send?(...): Promise<...>;                 // only called after approval
}
interface CalendarAdapter {
  id: 'google' | 'microsoft' | 'ics-fallback';
  listChanges(account: Account, cursor?: string): Promise<{ events: NormalizedEvent[]; deleted: string[]; nextCursor: string }>;
  createEvent(account, e: NewEvent): Promise<{ id: string; iCalUID: string }>;   // only called after approval/sync rule
  updateEvent(account, id, patch): Promise<void>;
  cancelEvent(account, id): Promise<void>;
  freeBusy(accounts: Account[], range): Promise<BusyBlock[]>;
}
```

### 3.1 Google adapter (Gmail + Google Calendar)
- OAuth via a **Google Cloud project in "Testing" mode** with the synthetic test user added as test user. Scopes (minimum): `gmail.readonly`, `gmail.compose` or `gmail.send` (only used after approval), `calendar.events`, `calendar.readonly`, and optionally `tasks`.
- **Gmail:** use `users.history.list` with `historyId` for incremental sync (fall back to a full list when the history is expired). Store `messageId`, `threadId`, headers, snippet, labels. Fetch the body with `messages.get` only when needed.
- **Google Calendar:** use incremental **sync tokens** (`syncToken`; handle `410 GONE` by full resync). Optional push notifications (watch channels) → HTTPS Cloud Function; polling every few minutes is the baseline.
- Own-created events carry `extendedProperties.private.sourceMsId` and `sourceMsICalUId` so we can recognise them later.

### 3.2 Microsoft Graph adapter (Outlook mail + calendar)
- **Microsoft Entra app registration** (multi-tenant + personal accounts), delegated permissions **`Calendars.ReadWrite`**, **`Mail.Read`** (add `Mail.ReadWrite`/`Mail.Send` only if drafts/sending are needed, and only after approval), `offline_access`, `User.Read`.
- Use a free **outlook.com test account** for the demo. Note in the README: the real federation account may need IT/admin consent; the **fallback** (3.3) covers that.
- **Delta queries** for incremental sync: `/me/mailFolders/inbox/messages/delta` and `/me/calendarView/delta?startDateTime=...&endDateTime=...` with `deltaLink`. Optional **change notification webhooks** (subscriptions renew before expiry); polling with delta is the baseline.
- Use `Prefer: outlook.timezone="UTC"` and store ISO UTC + original time zone.

### 3.3 Fallback adapter: forwarded invitations (.ics / email)
- If the Microsoft account cannot be connected (IT approval), the athlete forwards invitations to a dedicated inbox address (or uploads `.ics` in the app). Parse `text/calendar` parts and `.ics` attachments (`UID`, `SEQUENCE`, `DTSTART`, `DTEND`, `SUMMARY`, `METHOD` = REQUEST/CANCEL, `ORGANIZER`, `LOCATION`). Same normalized output, same sync rules. This also gives us a demo path that needs no Microsoft login.

### 3.4 Normalized schema
`NormalizedMessage`: `{source, accountId, sourceMessageId, threadId, from, to, cc, subject, receivedAt, snippet, hasAttachments, labels, isDeletedAtSource}`.
`NormalizedEvent`: `{source, accountId, sourceEventId, iCalUID, title, start, end, timeZone, isAllDay, location, onlineMeetingUrl, organizer, attendees, status ('confirmed'|'cancelled'), sequence, lastModified}`.

---

## 4. Unified database (Firestore) — data model

All documents live under `users/{uid}/...`. Use Firestore **TTL policies** on `expiresAt` fields for automatic retention. Keep documents small (~1–2 KB per email record).

| Collection | Key fields |
|---|---|
| `accounts` | `provider`, `email`, `scopes`, `status`, `syncCursor` (historyId / syncToken / deltaLink), `secretRef` (pointer to Secret Manager, **no tokens in Firestore**), `lastSyncAt` |
| `messages` | `source`, `accountId`, `sourceMessageId`, `threadId`, `fromPersonId`, `subject`, `receivedAt`, `summary` (1–2 lines), `bucket` (`needs_you` \| `needs_manager` \| `quick_reply` \| `no_action`), `priorityScore`, `reasons[]`, `deadlines[]`, `sourceLink` (deep link to the original), `originalDeleted` (bool), `trackReply` (bool), `expiresAt` |
| `threads` | `participants[]`, `lastMessageAt`, `summary`, `messageIds[]`, `waiting` (see `followups`) |
| `events` | `source`, `sourceEventId`, `iCalUID`, `title`, `start`, `end`, `timeZone`, `location`, `isOnline`, `status`, `attendeePersonIds[]`, `linkId` (→ `eventLinks`), `unifiedColor` |
| `eventLinks` | `msEventId`, `googleEventId`, `iCalUID`, `lastStart`, `lastEnd`, `lastTitle`, `lastSequence`, `syncState` (`linked`\|`cancelled`\|`conflict`), `createdBy` (`sync`\|`manual`\|`user`), `updatedAt` |
| `people` | `names[]`, `emails[]`, `org`, `role`, `facts[]` (long-term memory: "sponsor X prefers phone", each with `sourceMessageIds[]`, `confidence`, `createdAt`), `lastContactAt` |
| `memory` | long-term items not tied to one person: `preferences[]` (e.g. "no calls before 10:00"), `decisions[]` (what she decided and why), `rules[]` (output of the teacher agent), `examples[]` |
| `briefings` | `date`, `scheduleSummary`, `conflicts[]`, `topEmails[]` (3, with `messageId`), `deadlines[]`, `restGaps[]`, `sourceMessageIds[]`, `createdAt` |
| `meetingBriefs` | `eventId`, `who[]`, `pastEmailIds[]`, `openPoints[]`, `goal`, `sources[]` (links), `confidence`, `createdAt` |
| `drafts` | `messageId`/`threadId`, `body`, `tone`, `status` (`proposed`\|`approved`\|`sent`\|`rejected`), `sources[]` |
| `actions` | `type` (`send_email`\|`create_event`\|`update_event`\|`accept_invite`\|`create_task`), `payload`, `status` (`proposed`\|`approved`\|`executed`\|`rejected`\|`failed`), `proposedBy` (`worker`), `approvedAt`, `executedAt`, `auditLog[]` |
| `followups` | `messageId`/`threadId`, `personId`, `subject`, `sentAt`, `nextCheckAt`, `status` (`waiting`\|`followup_sent`\|`answered`\|`closed`), `followupsSent`, `maxFollowups`, `answerSummary`, `draftId` |
| `corrections` | every tap/move that changes an AI decision: `messageId`, `from`, `to`, `reason?`, `features` (sender, keywords, hour), `createdAt`, `processedByTeacher` (bool) |
| `settings` | retention, deleted-at-source policy, remember-decisions toggle, reminders, follow-up defaults |
| `reminders` | `kind` (`meeting`\|`todo`), `fireAt`, `target`, `status`, `doneAt` |
| `agentRuns` | `agent` (`worker`\|`teacher`), `inputRefs`, `output`, `modelUsed` (`local`\|`cloud`), `createdAt` (for audit and demo) |

Data minimisation:
- Store **ids, metadata and summaries**, not full bodies. Raw bodies are fetched on demand via the adapter and cached briefly (short TTL, e.g. 24 h) only if needed.
- **Three layers:** (1) *raw* (on demand / short cache), (2) *summaries* (messages, threads, briefs), (3) *long-term memory* (`people.facts`, `memory.preferences`, `memory.decisions`, `memory.rules`).
- Default retention for summaries: **1 year** (`expiresAt = receivedAt + retention`). Estimate and show ~1–2 KB per email.
- Write strict **Firestore security rules**: every doc only readable/writable by its owner; clients can't write `actions.status = executed`.

---

## 5. Calendar sync: deterministic code with a link table

Implement as plain, unit-tested functions in `packages/core/calendarSync.ts` (no LLM). Direction for the demo: **Microsoft → Google** (and conflict check across both).

Algorithm per changed Microsoft event (from delta):
1. Look up `eventLinks` by `msEventId`, then by `iCalUID`.
2. **New event, no link:** search the Google calendar for a **manually copied** event (dedupe): same `iCalUID`, or same start/end ±5 min **and** similar title (normalized, fuzzy). If found → create link only (`createdBy: 'manual'`), **do not create a duplicate**. Otherwise create the Google event (with `extendedProperties.private.sourceMsId`/`sourceMsICalUId`) and store the link.
3. **Same ID, new time/title (reschedule):** compare against `lastStart/lastEnd/lastTitle` in the link; if different → `updateEvent` on Google, update `last*`, add a "rescheduled" note shown in the app ("moved from 14:00 to 15:30").
4. **Cancellation** (`isCancelled` / deleted in delta / `METHOD:CANCEL`): mark Google event cancelled (or delete, per setting; default: cancel and keep a visible "cancelled" entry), link `syncState = cancelled`.
5. **Conflict detection:** after each sync compute overlaps across **all** events of both calendars (and travel/training blocks if present). Create a `conflict` flag with both event ids; show in unified view and in the briefing. Never auto-resolve.
6. **Idempotency:** process each change keyed by `(source, sourceEventId, sequence/lastModified)`; re-running must be a no-op. Store a hash of the last applied state.
7. Edge cases to unit test: recurring events (expand instances, link per instance via `originalStartTime`), all-day events, time-zone changes/DST, attendee-only changes, deleted-then-recreated event, two events with the same title at the same time (real double-booking vs duplicate), event updated on the Google side by hand (don't overwrite blindly: flag).
8. Whether to write to Google automatically or ask first is a **setting**: default for the demo = automatic for pure copies (it's her own data and the challenge requires it), but **any invite acceptance/response, new meetings created by the agent, and deletions require approval**. Log every write in `actions.auditLog`.

Provide a Vitest suite with fixtures for each case above.

---

## 6. Stack

- **Firebase:** Auth (Google sign-in for the app user), **Firestore** (with TTL), **Cloud Functions (2nd gen, TypeScript)**, **Secret Manager** (OAuth client secrets and refresh tokens), Hosting, Remote Config (thresholds, model names), App Check. Optional: **Firestore vector search** for "search past emails with a person / topic" (embeddings on summaries only); **Semvec** only as optional long-term memory (see section 14).
- **Firebase AI Logic** (Web SDK, hybrid mode):
  - **On-device (Gemini Nano, `PREFER_ON_DEVICE` / `ONLY_ON_DEVICE`)** for quick, private first-pass sorting on the client when available (bucket suggestion, short summary, deadline spotting) — the full body never leaves the phone/browser for this step.
  - **Cloud model** for the hard parts: briefs, draft replies, meeting creation parsing, teacher agent, self-check. Use a strong model for hard cases; configurable via Remote Config. Check the docs for current model names and for the Chrome/Android requirements of on-device inference. **On a phone PWA on-device inference may be unavailable; implement graceful fallback to cloud (with an explicit privacy note) and show a LOCAL/CLOUD badge on each AI result.**
- **Mobile-first PWA:** TypeScript, Vite + React, Tailwind (or CSS variables), installable (manifest, service worker), bottom tab navigation, large tap targets, works one-handed. Offline: show cached summaries and calendar.
- **Optional Telegram bot channel** (Cloud Function webhook): morning briefing, meeting reminders, "Needs you" digests, and inline buttons **Approve / Edit / Snooze / Done**. Only the owner's Telegram user id is allowed; ignore everyone else.
- **Reuse Soarli (my BuildHybridAI project, public repo `github.com/JuliaEzhik/soarli`, Apache-2.0):** same monorepo layout (`packages/core`, `packages/ui`, `apps/web`, `functions`, `scripts/seed.ts`), the **hybrid routing pattern** (`packages/core/src/privacyRouter.ts` with a `ROUTES` table and LOCAL/CLOUD badge based on which model actually answered), `schemas.ts` (JSON schema outputs), `remoteConfig.ts`, the App Check setup, `packages/ui/src/components` (`AppShell`, `JobCard` → adapt into `MessageCard`, `FeedView` → `InboxView` with live `onSnapshot`, `Badge`, `Toast`, `PrivacyModal` "this is all the cloud sees", `SettingsView`, `tracker/*` → **"Waiting for reply" tracker**), `services/localStore.ts`, `services/runner.ts`, Firestore rules style and the README structure. Read the repo first and **copy patterns, don't reinvent**. Do not copy job-search-specific logic.

---

## 7. Two agents

### 7.1 Worker agent (does the daily work)
Responsibilities: triage, 1–2 line summaries, priority + bucket, deadline extraction, draft replies, daily briefing, meeting briefs, parsing natural-language "set a meeting", follow-up drafts.

How to make it **smarter than Soarli's single-shot prompts**:
1. **User profile context** injected every run: who she is (sport, goals, season/competition calendar, training/rest rhythm), her manager, key sponsors/federation contacts, tone of voice, languages.
2. **Memory of decisions** (`memory.decisions`, `people.facts`): retrieved by person/topic and included with source ids. Respect the "remember my decisions" toggle.
3. **Tools** (function calling, server-side): `searchEmails({personId|query, limit})` (metadata + summaries, then `fetchBody` on demand), `getCalendar({from,to})`, `getFreeBusy`, `getPerson`, `getRules`, `getExamples`. The agent fetches what it needs instead of stuffing everything in the prompt.
4. **Strict rules + JSON output schemas** for every task (bucket enum, priority 0–100, `reasons[]`, `deadlines[]`, `sources[]` of message ids). Reject and retry outputs that don't validate.
5. **Self-check step** against the sources before showing anything: a second pass verifies that every claim in a summary/brief is supported by the cited source text (or summary); unsupported claims are removed or marked uncertain. **Never invent people, dates or commitments.** If unknown: say "unknown".
6. **Strong cloud model for hard parts** (briefs, drafts, conflict-aware scheduling); on-device/small model only for quick private sorting.
7. Read `memory.rules` and `memory.examples` (written by the teacher) **at the start of every run**.

### 7.2 Learning / teacher agent
- Input: the `corrections` collection (every time she moves an email between buckets, edits a draft, rejects a proposal, snoozes, or marks "not important").
- Output: **written rules + examples** stored in `memory.rules` / `memory.examples` that the worker reads every run, e.g. rule: "Emails from the federation about training camp dates → Needs you." with 2–3 concrete examples (message ids + her decision). Rules are human-readable, editable and deletable in Settings ("What I've learned about you").
- Run after N new corrections or nightly. Validate new rules against past corrections (does it reproduce her decisions?), keep only rules that help; merge/prune duplicates and contradictions.
- **"Goes to sleep":** a weekly check measures the correction rate (corrections per 100 triaged emails). When it drops below a threshold for several weeks the teacher stays idle and only does a weekly check; it wakes up if corrections rise again. Show this status in Settings ("Learning: active / sleeping (last check …)").
- Respect "remember my decisions" off: don't store new learning.

---

## 8. Features (app screens)

Bottom tabs: **Today · Inbox · Assistant · Calendar · Waiting**, with Settings behind the profile icon. Style per section 12.

0. **Assistant chat (core, like Soarli's assistant):** a chat screen where she talks to her assistant in natural language (typed; voice input as stretch), plus a floating "Ask" button on every screen that opens it with the current item as context. The worker agent answers using tools (search emails, read both calendars, read people/memory, list follow-ups, create proposals) and always shows sources. Examples: "What's urgent today?", "What did the federation say about the March camp?", "Summarise everything from Nike this month", "Set a meeting with my manager Tuesday afternoon, 45 min", "Reply to the media request that I accept", "Track reply on the sponsor email", "Remind me to send the photos tomorrow". Any action (send, create event, track, reminder) comes back as an **action card inside the chat** with Approve / Edit / Cancel and goes through the `actions` approval gate. Chat history is stored in Firestore (`chats/{id}/messages`) under the same retention settings; corrections she makes in chat ("no, that's not urgent") are passed to the teacher agent as lessons.

1. **Unified calendar view:** Google + Microsoft events in one list/day/week view, colour-coded by source, conflict badges, "rescheduled"/"cancelled" notes, tap an event → meeting brief.
2. **Inbox triage with 4 buckets:** **Needs you · Needs manager · Quick reply · No action**. Each card: sender, 1–2 line summary, why (reason chips), deadline chip, source link, "Open original". Buttons to **move the item to another bucket** — each move is a **lesson** (writes `corrections`) and shows a tiny "Learned ✓" toast. Sort by priority inside a bucket.
3. **Daily briefing (Today tab + optional Telegram):** schedule with conflicts, **top 3 emails**, deadlines, **training/rest gaps** (free windows she can protect). Every item links to sources.
4. **Meeting prep:** before each meeting (like interview briefings): **who** (person card), **past emails** with them (links), **open points**, **her goal for the meeting** (editable), key facts, source links. Generated N hours before; regenerate button.
5. **Draft replies, one-tap approve:** for routine emails the agent shows a draft; buttons **Approve & send / Edit / Reject**. Sending happens only after approve (via `actions`). Tone follows her profile and learned rules.
6. **Natural-language "set a meeting":** e.g. "Coffee with my manager next Tuesday afternoon, 45 min". The agent parses to a structured proposal, runs the **conflict/overlap check across both calendars**, shows **free-slot suggestions** (respecting training/rest rules), and creates the event **only after approval** (in Google by default, or in the chosen calendar).
7. **Reminders:**
   - Master switch on/off.
   - **Meeting reminders:** onsite meetings **1 hour before**, online meetings **6 minutes before** (both editable).
   - **To-do reminders** with a regularity choice (default 10:00 and 17:00; options: once a day, twice, custom).
   - **Do not disturb during meetings** (no reminders while a calendar event is in progress).
   - Each to-do reminder has a **✅ Done** button.
   - Implementation: Cloud Scheduler/Tasks → FCM web push on the PWA and/or Telegram message.
8. **Follow-ups ("Waiting for reply"):** see section 9.
9. **Search/ask:** handled by the Assistant chat (item 0).
10. **Google Tasks (stretch):** "Create task" proposal from an email (approval required).

---

## 9. Follow-ups: "Waiting for reply" tracker (like an application tracker)

- On any sent/received email: a manual button **"Track reply"** (no auto-tracking by default). It creates a `followups` doc.
- **"Waiting for reply" tab**, modelled on Soarli's applications tracker (`packages/ui/src/components/tracker/*`): one **card per email** with person, subject, "sent X days ago", **next check date**, status chip **Waiting / Follow-up sent / Answered**.
- **Filters:** Waiting · Overdue · Answered · Closed.
- **Per-card controls:** check date, max follow-ups, open thread (source link), **stop tracking**.
- **Overdue** card turns **orange** and shows an agent-written follow-up **draft** with **Approve & send / Edit / Snooze**.
- **Auto-close on reply:** when a reply arrives in the thread (via sync), set status `Answered`, close the item, and show a **one-line summary of the answer** with the source link. Push a notification.
- Defaults come from Settings (days to wait, max follow-ups, reminder time). Follow-up sends always require approval.

---

## 10. Settings

- **Retention:** 3 / 6 / **12 months (default)** for summaries and memory.
- **When an email is deleted at the source:** **Keep summary marked "original deleted" (default)** / delete the summary too / ask each time.
- **Remember my decisions** toggle (controls `memory.decisions`, `people.facts` and teacher learning).
- **Forget this contact** (deletes the person, their facts, their summaries and follow-ups).
- **Delete all my data** (with confirmation; removes Firestore data, revokes tokens, deletes Secret Manager entries) and show a deletion receipt (what, when).
- **Reminders** section (master switch, meeting reminder times, to-do regularity, do-not-disturb).
- **Follow-up defaults:** days to wait, max follow-ups, reminder time.
- **Connected accounts** (Google, Microsoft, forwarded-invites address), sync status, "Reconnect".
- **What I've learned about you** (rules/examples list, edit/delete, learning status awake/sleeping).
- A **nightly cleanup Cloud Function** applies retention, deleted-at-source policy and forget requests (plus Firestore TTL as a safety net).

---

## 11. Privacy and safety (build in, don't bolt on)
- Approval gate for **all** outbound actions; show exactly what will be sent/created before approving.
- Never auto-send, auto-accept, auto-delete. Calendar writes by sync are limited to copying/updating the mirrored events as described in section 5, logged and reversible.
- Bodies fetched on demand; summaries only in DB; LOCAL/CLOUD badge on AI results; "this is all the cloud sees" preview for cloud calls that include email content (reuse Soarli's `PrivacyModal`, make it a one-time opt-in per account for the demo).
- Prompt-injection hygiene: treat email text as untrusted data; the agent can never execute instructions found in emails; tools are read-only except via `actions`.
- Secrets in Secret Manager, never in the repo; `.env.example` only; App Check on.
- Synthetic data only in the repo and the demo.

---

## 12. Design

**Look at my existing project "thunder" (in my workspace on this machine).** Open it, and study its **first 2 slides/screens** in the interface — I like their style a lot — and especially the **images with "colorful chaos"**. Derive the visual style of this app from them: colour palette, typography, layout/spacing, card and button style, illustration/image treatment, and how the colourful, chaotic imagery is used (hero areas, empty states, backgrounds, onboarding). Write the derived tokens into `packages/ui/src/styles/tokens.css` (colours, radii, shadows, font families, spacing) and a short `docs/design.md` that states what you observed in "thunder" and how you applied it. Don't guess if you can't find it: tell me and ask me to attach the slides.

Design requirements regardless of the source:
- Phone-first (360–430 px wide), thumb-reachable bottom tabs, large tap targets, cards with clear hierarchy (summary first, sources second).
- "Colourful chaos" used as personality (hero images, empty states, onboarding), while the working screens (inbox, calendar) stay **calm and readable** so priorities are obvious; colour is also used functionally (4 bucket colours, orange for overdue, red for conflicts).
- Light and dark mode; accessible contrast.
- Reuse Soarli's UI structure (shell, cards, badges, toasts) but restyle it with the "thunder" look.

---

## 13. Synthetic data, seed script and demo script

### 13.1 Seed (`scripts/seed.ts`, plus `demo/` fixtures)
Generate **two fictional mailboxes + calendars** for a fictional athlete (name, sport and contacts all fictional), as exported sample data that can also be pushed to real test accounts (Google test account + outlook.com test account) through the adapters:
- **Google mailbox (~60–100 emails, 6–8 weeks):** sponsor requests (offers, deadlines, contracts), media enquiries (interviews, deadlines), website contact forms (fans, brands, camps), private appointments (physio, family), management threads, newsletters/spam.
- **Microsoft mailbox (~30–50 emails):** federation invitations (training camps, meetings, anti-doping, selection), schedule changes, cancellations; each with `.ics`.
- **Calendars:** ~40 events in each: training blocks, competitions, federation meetings, private events; deliberately include **overlaps/conflicts**, a **manually copied** federation event already in Google (to test dedupe), a **rescheduled** event and a **cancelled** event.
- Include **jury-style edge cases**: urgent sponsor with a deadline hidden in the text, a polite email that needs no action, a look-alike spam, a thread where a reply arrives later (follow-up demo), an email in German and in English.
- A `scripts/seed.ts -- --fresh` option that re-dates everything relative to "today" before recording; a `scripts/simulate-invite.ts` that injects a **new Microsoft invitation live** during the demo, and `simulate-reschedule.ts` / `simulate-reply.ts`.
- Document how the data was generated in `demo/README.md`.

### 13.2 5-minute demo script (`DEMO.md`)
- 0:00 Hook: two calendars, two inboxes, one phone. "She copies appointments by hand today."
- 0:30 **A Microsoft invitation arrives** (run `simulate-invite`) → appears in Google **once** (and the already-copied one is linked, not duplicated) → conflict flagged.
- 1:15 **Reschedule detected** (same ID, new time) → Google updated, note "moved from … to …".
- 1:45 **Full inbox → ranked list** with 1–2 line summaries in 4 buckets; move one card (lesson) → "Learned ✓", show the rule appearing under "What I've learned".
- 2:30 **Meeting brief:** who, past emails, open points, goal, source links; click a source → opens the email.
- 3:15 **Draft reply → Approve & send** (show approval gate; nothing sent without it).
- 3:40 **Assistant chat:** ask "What's urgent today?" (answer with sources), then "Set a meeting with my manager Tuesday afternoon" → conflict check + free slots → action card → approve → created in Google.
- 4:10 **Follow-up caught:** "Waiting for reply" overdue card (orange) with draft; then a reply arrives → auto-closed with one-line answer summary.
- 4:40 **Daily briefing** on phone (and Telegram) + privacy/settings glance (retention, delete all data). 4:55 Close.

---

## 14. Suggested build order and milestones

**Prep day 1**
1. Scaffold the monorepo (copy Soarli's layout), Firebase project, Auth, Firestore rules, App Check, Hosting, PWA shell with the bottom tabs and the new design tokens.
2. Define normalized schemas (`packages/core/schemas.ts`), the Firestore model (section 4) and the adapter interfaces.
3. Seed script + fixtures (both mailboxes/calendars) **first**, so everything is testable without real accounts.
4. Calendar sync core with unit tests (section 5) against fixtures.
5. Google adapter (OAuth testing mode, Gmail history + Calendar sync tokens).
6. Microsoft adapter (Entra app, delta queries) **and** the `.ics` fallback adapter.

**Prep day 2**
7. Worker agent v1: triage → buckets + summaries + sources (JSON schema, self-check), hybrid routing (on-device sorting + cloud model).
8. Inbox UI with live `onSnapshot`, move buttons writing `corrections`; unified calendar view with conflicts.
9. Daily briefing + meeting brief generation with source links.
10. Draft replies + `actions` approval gate + execution functions.
10a. **Assistant chat screen** (item 0 of section 8): tool-calling worker agent, sources in answers, action cards with approval, floating Ask button.
11. Follow-up tracker ("Track reply", Waiting tab, overdue draft, auto-close).
12. Settings + nightly cleanup + reminders (push; Telegram optional).

**Hackathon day (7 Dec; submit by 17:00 Berlin)**
13. Teacher agent (rules/examples + sleeping mode), natural-language "set a meeting" with free slots.
14. Polish the design on the phone; fix priorities against a **test inbox you write like the jury would**; measure triage accuracy against labelled seed data and put the number in the README.
15. Optional stretch: Telegram channel, Google Tasks, vector search for past emails, Semvec as long-term memory (A/B vs Firestore memory, honest numbers).
16. Record/rehearse the demo; README final; deploy; submit repo link.

If time runs short, cut in this order: Semvec, vector search, Telegram, Google Tasks, voice, natural-language scheduling. **Never cut:** unified calendar sync (no duplicates), Assistant chat, 4-bucket triage with sources, daily briefing, meeting brief, approval gate.

---

## 15. Repo structure

```
athlete-chief-of-staff/
  apps/web/                 # PWA (Vite + React)
  packages/core/            # schemas, calendarSync, routing, prompts, rules engine, tests
  packages/adapters/        # google/, microsoft/, ics/ (+ common interfaces)
  packages/ui/              # components + styles/tokens.css (from "thunder" look)
  functions/                # sync, triage, briefs, drafts, actions, reminders, nightly cleanup, telegram
  scripts/                  # seed.ts, simulate-invite.ts, simulate-reschedule.ts, simulate-reply.ts
  demo/                     # fixtures (mailboxes, calendars, .ics), demo README
  docs/                     # design.md, architecture.md (mermaid), privacy.md
  firestore.rules  firestore.indexes.json  firebase.json  remoteconfig.template.json
  README.md  DEMO.md  LICENSE (Apache-2.0)  .env.example
```

### README requirements
- What it does (3 flows), screenshots/GIFs, architecture diagram (mermaid), data model summary.
- Setup: Firebase project, Google Cloud OAuth (Testing mode, add test users), Microsoft Entra app (permissions `Calendars.ReadWrite`, `Mail.Read`, redirect URIs), outlook.com test account, Secret Manager, `.env.example`, running the seed, deploying functions (note Blaze plan if needed), installing the PWA, Telegram bot setup (optional).
- Data sources and how synthetic data was generated; what is stored vs fetched on demand (~1–2 KB/email, 1 year default retention).
- Privacy and safety model (approval gate, tokens server-side, retention, deletion).
- Hybrid AI routing table (what runs on device vs cloud) and the LOCAL/CLOUD badge; honest limits (on-device model availability on phones, accuracy numbers measured on seed data, Microsoft admin-consent caveat, fallback via forwarded invites).
- Known limitations and what's next.

---

## 16. Docs to read before coding (check current versions)
- Firebase AI Logic hybrid inference: https://firebase.google.com/docs/ai-logic/hybrid
- Firebase agent skills / MCP for Firebase: https://firebase.google.com/docs/ai-assistance/agent-skills
- Gmail API sync (history): https://developers.google.com/gmail/api/guides/sync
- Google Calendar sync tokens + push: https://developers.google.com/calendar/api/guides/sync and https://developers.google.com/calendar/api/guides/push
- Microsoft Graph delta queries (events, messages): https://learn.microsoft.com/graph/delta-query-overview
- Microsoft Graph change notifications: https://learn.microsoft.com/graph/change-notifications-overview
- Firestore TTL: https://firebase.google.com/docs/firestore/ttl
- Soarli repo for patterns: https://github.com/JuliaEzhik/soarli

## 17. How to work
- Start by reading Soarli (README, `packages/core/src/privacyRouter.ts`, `packages/ui/src/components/*`, `firestore.rules`), then my project "thunder" for the design (section 12), then summarise your plan in 15 lines and wait for my OK.
- Implement milestone by milestone; add tests for `calendarSync`, schema validation, the approval gate and rules; run them before moving on.
- Ask me only for things you can't find yourself (credentials, which account to connect). Never put secrets in the repo.
