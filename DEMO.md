# Chief demo script (~5 min)

## 0:00–0:30 — Sign in & connect (security)

1. Open the app → **Sign in** screen (nothing else until authenticated).
2. Tap **Continue as Ava Lindgren** (pitch demo), or **Sign in with email** / Google / Microsoft for another athlete — each uid is isolated under `users/{uid}/…` with their own mail.
3. Complete **2-step verification** — enter `000000` (demo TOTP). Passkeys/biometric unlock when the device supports them.
4. Walk **Connect accounts**: Google → Microsoft → forwarded-invites fallback → briefing channel (App push). Finish. Connected mail is Ava’s only in the demo; production binds accounts to that signed-in uid.

## 0:30 — Unified calendar

- Calendar tab: Google + Microsoft events, conflict badges, no duplicates for the camp invite.

## 1:15 — Reschedule

- Squad meeting shows as moved (same iCalUID).

## 1:45 — Inbox triage

- Four buckets; move a card → **Learned ✓** + rule under Settings → What I've learned. **Create task** proposes a Google Task (Approve).

## 2:30 — Meeting brief

- Tap an event → **Meeting brief** (who, open points, goal, sources).

## 3:15 — Draft + approval gate

- Inbox → **Draft reply** → Approve & send (simulated). Nothing sends without Approve.

## 3:40 — Iselle (assistant)

- Ask FAB / Iselle tab: “What’s urgent today?” Sources on the answer; action cards go through the gate.
- Switch tabs and come back — chat history + composer draft stay. **Chats** / **New chat** for multiple threads.

### ~30 s — Multi-agent + Teacher (pitch beat)

1. Ask: **“Find a free slot tomorrow afternoon and draft an invite”** — Iselle hops once to **Scheduler + Mail**; reply composes both; action cards show **Iselle → Scheduler** / **Iselle → Mail** badges.
2. **Reject** a card (or edit a draft) — Teacher writes `agentMemory` (“Iselle learned: …”). Settings → **What I've learned** shows the rule with **Delete**; next similar ask reflects the preference.
3. Optional: Settings → **Show routing trace** to see `iselle → scheduler/mail` steps + latency.

## 4:10 — Waiting

- Overdue card → follow-up draft still needs Approve.

## 4:40 — Settings glance

- Connected accounts, **Activity**, retention, remember decisions, deleted-at-source, follow-up defaults, reminders/DND, **Learning**, **Delete all data**.
- Inbox **LOCAL** badges; Iselle composer has **voice** (mic).

## 4:55 — Close
