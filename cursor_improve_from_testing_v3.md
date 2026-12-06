# Cursor task: Iselle round 3 — generalise intent and slot parsing (stop fixing single sentences), fix wrong-target writes and DE compose

**Repo:** Athlete assistant (Iselle). **Base:** GitHub `main` **`f136860a868dc756f628d4952b94e753132cf1c8`**.

**How this was tested.** The real `runAssistantTurn` was driven with the demo seed (Ava Lindgren; manager Markus Weber; `loadTempMockDataset`), `intentLlm: null`, and a fake now of Mon 7 Dec 2026 at 07:45, 08:00, 12:30 and 19:00 Berlin. The UI approve/reject handlers were copied from `AssistantChat.tsx`.

| Set | ok / weak / broken |
|---|---|
| Old v1 set (118) | 107 / 3 / 8 |
| Old v2 set (80) | 65 / 8 / 7 |
| **56 fresh, unseen phrasings** | **13 / 7 / 36** |

**The 08:00 demo script passes 14/14.** Keep it green.

The pattern repeats each round: the exact sentences quoted in the last prompt now work, and new wordings of the same request fail. This prompt asks for **general mechanisms**. Do not add the example sentences below as regexes. Treat them as a **held-out evaluation set** (see §0).

## Rules (keep)
- **Languages:** EN and DE only. Reply in the user's language, including flows, chips, card titles and card bodies.
- **Structure:** Iselle (manager) routes to the specialists Scheduler, Mail, Briefing and Teacher. Specialists never call each other. Iselle splits multi-intent asks.
- **Writes:** writes **only** propose approval cards. Nothing says "done" before Approve. A card must target exactly what the user named. If unsure, propose no card and ask with options.
- **When unsure:** give the best-guess answer plus 2–3 tappable options. Never send a bare "I didn't catch that" when any calendar, mail or reminder signal is present.
- **Detection:** everything must work with `intentLlm: null`.

---

## 0. Method: a held-out paraphrase eval (do this first)

**Problem.** Patterns are tuned to the sentences in tests. Fresh wordings fail 64% of the time.

**Do:**
- Add `packages/core/src/worker/tools/paraphraseHoldout.test.ts` with ≥ 120 phrasings (EN and DE) across 12 intents.
  - **Intents:** day plan, week, weekend, free-time yes/no, free-slot search, conflicts, meeting book, event move, event cancel, event rename, compose, reply, reminder set, reminder list, reminder cancel, small talk.
  - **Start from** the fresh probes listed under each section below, plus your own new ones.
- The test asserts only **tool + key slots** (day ISO, time, duration, person, event id), not reply text.
- **Rule:** you may not add a regex that contains a full holdout sentence. Fix the mechanism (§3–§5) and let the holdout pass.
- The test must report a pass rate. CI target ≥ 90%.

## 1. Calendar writes hit past or wrong events; cancel labels show UTC (highest impact)

**Repro** (12:30):
- **"cancel friday's squad logistics"** → card **Cancel "Squad logistics 1" (Wed 11 Nov · 09:00)**. That's a past event; the right one is "Squad logistics 16", Fri 11 Dec.
- **"move my training tomorrow to the afternoon and tell Markus"** → card moves **"Training block 1" (9 Nov)** with `newStart: "afternoon"`. The Mail part says "I don't have an address for Afternoon".
- **"rename the medical check to Sports medical"** → ✔︎. Then **"move it to 16:30"** → a **send_email reply card to J. Seidel** ("Re: UPDATED: Squad meeting moved").
- **UTC label:** "cancel the squad meeting on Thursday" → card title "Cancel 'Squad meeting' (Thu 10 Dec · **14:30**)". The meeting is 15:30 Berlin. The same happens for the medical check (13:30 vs 14:30) and DE "sag das Training am Freitag ab" (08:00 vs 09:00).

**Root cause:**
- `tools/handlers.ts`, `scoreEventsByHint` (~L281) sorts by score, then the **earliest start**. There's no penalty for past events. `sourceDayIsoFromText` (~L329) only knows "on/am <day>", not possessives ("friday's", "Freitags", "the Friday …").
- The move handler accepts a daypart word as `newStart` without resolving it.
- After `edit_event`, a pronoun turn ("move it …") isn't routed to calendar. The sticky `focusedMessageId` wins and `draft_reply` runs.
- `formatEventWhenShort` (~L412) reads `HH:MM` straight out of the ISO string. For `…Z` timestamps that's the UTC hour.

**Fix (general):**
- **One event resolver** for move, cancel, rename and "when is": `resolveEventRef(text, ctx)`.
  - It extracts a title hint plus day constraints using the shared slot extractor (§3).
  - **Upcoming events are preferred:** past events score −10 unless the text says last, yesterday, letzte or gestern.
  - Ties go to the nearest upcoming start.
  - A day constraint must match when present.
  - If there are 0 or 2+ close matches → chips, no card.
- **Pronoun or ellipsis** ("it", "that", "ihn", "es", "das", "den Termin") after any calendar result → the last calendar entity (`focusedEventId`). Never mail.
- **Calendar verbs** (move, push, shift, reschedule, verschieb, cancel, sag … ab, streich, rename, umbenennen) route to Scheduler **before** any mail heuristic.
- **Daypart targets** ("to the afternoon", "auf nachmittags") → offer 2–3 free slots in that daypart as chips. Never put a non-ISO value in `newStart`. Validate the card payload (`newStart` must match `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/`).
- **Time display:** `formatEventWhenShort` must use `formatClock24(start, tz)` for any instant with `Z` or an offset. Use the regex only for floating local strings.

**Expected:**
- "cancel friday's squad logistics" → card "Cancel 'Squad logistics 16' (Fri 11 Dec · 11:00)". DE "streich die Squad logistics am Freitag" → same.
- "move it to 16:30" after the rename → "I've prepared moving 'Federation medical check' to Wed 9 Dec · 16:30–18:00 — approve to save."
- The training move → "No training tomorrow. Move today's 07:00 Training block 15 to the afternoon?" with chips 14:00 / 15:00 / 16:00, plus a compose draft to Markus.

**Tests:**
1. Edit cards never target an event with `end < now` unless the text says last/letzte/yesterday/gestern. Loop over every holdout edit phrasing.
2. Possessive and suffix days ("friday's", "Freitags", "the Friday squad logistics") resolve to Fri 11 Dec.
3. Rename then "move it to 16:30" / "verschieb es auf 16:30" → `update_event` on the same event; never `send_email`.
4. `newStart` is always ISO; a daypart → chips.
5. The card-title clock equals the Berlin local time for 4 seeded events (EN and DE).

## 2. DE compose: recipient lost; "dass" clauses garbled

**Repro:**
- **Regression:** "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist" → "An wen soll die Mail gehen?". This happens on a fresh chat; it was ok in v2.
- "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann" → subject "Ich am Mittwoch erst?", body "ich am Mittwoch erst um 16 Uhr **kannst**."
- "Hallo! Schreib Markus, dass ich den Vertrag gelesen habe" → subject "Ich den Vertrag gelesen?", body "ich den Vertrag gelesen habe."
- "write to T. Berger" → an instant card with subject "Berger", body "check in about Berger", "Dear T.,", and the reply "Draft ready for T..".

**Root cause:**
- `composeEmail.ts`, `parseComposeSlots` (~L427–470): the recipient patterns are chained with `??`.
  - The `(email|mail|e-mail|message|ping) <word>` alternative matches "E-**Mail an**" and captures "an". `cleanRecipientHint` then drops it, but the chain has already stopped, so the later `an <name>` pattern never runs.
  - The leftover name token ("Berger") becomes the intent.
- The 3rd→2nd person rewrite is applied to first-person "dass ich …" clauses ("kann" → "kannst").
- The DE verb-final clause is pasted as a main clause, and the subject is made from the clause's first words.

**Fix (general):**
- **Recipient extraction:** don't use a first-match chain. Collect **all** candidates from every pattern, drop stop-words (an, to, email, mail, e-mail, nachricht, message) and pick the best by resolving against people (§4).
- **No intent → ask.** If no intent remains after removing the recipient tokens, ask "What should the email to Tom say?" / "Was soll in der Mail an Tom stehen?". Never use the recipient name as the intent.
- **DE clause rewrite** for content:
  - `dass/ob` + subordinate clause → main clause, by moving the final finite verb to second position: "ich den Vertrag gelesen habe" → "Ich habe den Vertrag gelesen."; "ich am Mittwoch erst um 16 Uhr kann" → "Ich kann am Mittwoch erst um 16 Uhr."
  - Apply the person change **only** for 3rd-person references to the recipient (er/sie/he/she → du/you). Never to ich/I.
  - EN: keep "I …" as is.
- **Subject:** a 2–5 word noun phrase from the content's object (Vertrag, Mittwoch 16 Uhr, Squad meeting). Never a sentence fragment starting with a pronoun.
- **Display name:** first name if known, else the full display name. Never an initial with a doubled period ("T..").

**Expected:**
- "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist" → card to Markus, subject "Vertrag unterschrieben?", body "… ob der Vertrag schon unterschrieben ist."
- "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann" → subject "Mittwoch erst ab 16 Uhr", body "Hallo Pia, ich kann am Mittwoch erst um 16 Uhr. …"
- "write to T. Berger" → "What should the email to Tom say?"

**Tests:**
6. A table of 12 DE compose shapes (an X und frag ob / X, dass ich … / an meinen Manager: … / Mail an X wegen …) → correct `to`, no "kannst/hast" for ich-clauses, the subject doesn't start with Ich/Er/Sie.
7. "write to T. Berger" / "mail an Pia" → no card; asks for content.
8. Property test: every `send_email` card body contains a finite verb sentence that starts with a capital letter after the greeting.

## 3. One shared slot extractor for day/time/duration/daypart (fixes most "didn't catch" and "→ today")

**Repro** (fresh):
- "anything on Thursday?" → **today's** briefing.
- "Was ist nächsten Dienstag?" → today.
- "how packed is my Friday?" → didn't catch.
- "what's happening tomorrow afternoon?" → didn't catch.
- "give me a quick rundown of today" → didn't catch.
- "Wie sieht meine Woche aus?" → nicht verstanden.
- "Und am Wochenende?" → "Noch unklar".
- "Was muss ich morgen früh wissen?" → nicht verstanden.
- "is Thursday at 4pm open?" → didn't catch.
- "can I fit a 2 hour session in on Friday?" → didn't catch.
- "do I have a free hour on Wednesday?" → legacy intake text with no times.
- "Hab ich Donnerstag um drei Zeit?" → "Do you mean the meeting or the email?"
- "what's double-booked on Wednesday afternoon?" → includes the 09:00 clash.
- After a next-meeting brief: "and tomorrow?" → didn't catch; "what about Wednesday?" → "Still not clear".

**Root cause:** each intent has its own literal patterns (`tools/regexFallback.ts`, `tools/intentRouter.ts`, `tools/briefingFollowUp.ts`). Day and time tokens are only read when they follow specific verbs.

**Fix (general):**
- Add `extractTemporalSlots(text, now, tz)`. It returns `{dayIso?, range?: 'week'|'weekend'|'next_week', daypart?, time?, durationMin?, relative?: 'in 2h'}` and covers:
  - **Weekdays:** EN/DE, with next/nächsten/this/diesen, possessives and suffixes ("friday's", "Freitags", "Donnerstagvormittag").
  - **Relative days:** today/heute, tomorrow/morgen, übermorgen.
  - **Dates:** "24. Dezember", "Dec 24".
  - **Dayparts:** morning/früh/vormittag, afternoon/nachmittag, evening/abend, tonight.
  - **Times:** 4pm, 16:00, "um drei", "um 15 Uhr".
  - **Durations:** 1 hour, 2h, 30-minütig, eine Stunde.
  - **Relative times:** "in 2 Stunden".
- **Intent from verb/noun families, not sentences:**
  - **calendar-question nouns:** day, week, weekend, schedule, calendar, plan, packed, busy, free, open, Woche, Tag, Termine, frei, Zeit, los, an
  - **question shape:** what/how/anything/any/is/am/do, was/wie/hab/bin/gibt
  - Calendar-question noun + question shape + temporal slot → Briefing for that day, range or daypart.
  - free/open/Zeit/frei + time → yes/no availability.
  - free/fit/Platz + duration → slot search with chips (never the legacy intake text in chat).
  - clash, double-booked, overlap, Überschneidung, Konflikt + temporal slot → conflicts filtered by day **and daypart**.
- **Follow-ups:** a bare temporal slot ("and tomorrow?", "what about Wednesday?", "und am Wochenende?", "morgen früh?") after **any** read-only calendar answer (briefing, week, conflicts, next-meeting brief) → a Briefing for that slot.
- **"rundown / overview / Überblick / Zusammenfassung of <day>"** → Briefing.

**Tests:**
9. The holdout day/week/free/conflict phrasings → the correct tool and `dayIso`/range. Include every fresh example above.
10. A conflicts query with a daypart → only clashes in that daypart.
11. A follow-up after a next-meeting brief → a Briefing for that day.

## 4. One people resolver (contacts + mail senders + attendees, full name ↔ initial)

**Repro:**
- "mail Tom Berger that we're a yes for the spring campaign" → "no address for **Tom**". T. Berger (Tom) is a contact, and C40 even drafts "Hi Tom".
- "schedule a call with Tom" → doesn't resolve to T. Berger.
- "tell J. Seidel I'll be 10 minutes late to the squad meeting" → didn't catch. J. Seidel is a mail sender.
- "let Anna know I need to reschedule my physio to next week" → didn't catch.

**Fix (general):**
- `resolvePerson(name, ctx)` searches `DEMO_PEOPLE` + aliases, then mail `from` display names and local parts, then event attendees.
- Matching: first name, last name, initial + last name ("T. Berger" ↔ "Tom Berger" ↔ "Tom"), and DE/EN possessives ("Pia's", "Pias").
- 2+ hits → chips; 0 → ask for the address.
- **Compose verbs family:** email, mail, write (to), message, tell, let X know, ping, send X a note, inform; DE schreib, sag X, gib X Bescheid, teil X mit, informier.
- A verb + resolvable person + content → compose with the content (§2). Use it for Mail and as an attendee for Scheduler.

**Tests:**
12. The holdout compose phrasings with Tom / Tom Berger / T. Berger / J. Seidel / Pia / Anna / Markus → the correct `to`.
13. "tell J. Seidel I'll be 10 minutes late…" → card, body contains "10 minutes late".

## 5. Meeting flow: ordinals and DE booking

**Repro:**
- "set up a 1 hour meeting with Anna on Friday afternoon" → slots 12:00 / 15:15 / 16:30. Then **"the last one"** → the same slot list; "Rehab check", "no agenda" and "looks good" → the same list again (4× identical); no card.
- **"Plan ein 30-minütiges Gespräch mit Pia am Donnerstagvormittag"** → the **EN today briefing**. Then "die zweite" → a next-meeting brief.
- "push the selection committee to 11" → didn't catch.
- "find a free slot tomorrow afternoon and draft an invite" → legacy intake text.

**Root cause:**
- `meetingFlow.ts`, `pickOfferedSlotOrdinal` (~L1565) knows only first and second (and "erste/zweite"), not last, third, letzte, dritte, "the 16:30 one", "the later one".
- Meeting detection (`regexFallback.ts` `isScheduleMeetingIntent` ~L103) has a fixed noun list (meeting, call, event, termin). It lacks Gespräch, Treffen, session, catch-up, sync, Abstimmung, and imperative "plan/planen/plane".
- When a step answer doesn't parse, the flow re-renders the same step instead of trying the next step's parser.

**Fix (general):**
- **Ordinal and choice resolver:** first … fourth, last, letzte, erste … vierte, "the earlier/later one", "die frühere/spätere", or any clock time or prefix matching an offered slot.
- **Booking detection** = a booking verb family (book, set up, schedule, plan, arrange, organise, put in, find time for; buch, plan, plane, leg an, vereinbar, organisier, trag ein) + a meeting noun family (meeting, call, chat, session, sync, catch-up, check-in, Gespräch, Treffen, Termin, Abstimmung, Call), with modifiers allowed between them. Extract slots with §3.
- **No silent re-render:** if a step answer doesn't parse but a later step's parser accepts it (title text at the time step, "no agenda" at the title step), fill that step and advance. Otherwise re-ask **in new words with the best guess** ("Did you mean 16:30, the last one?").
- **Edits with a time** ("push X to 11", "schieb X auf 11") → the §1 resolver plus a move.

**Tests:**
14. Ordinals in EN and DE (last, letzte, third, dritte, "the 16:30 one") pick the right offered slot.
15. The DE booking family table (Plan ein …, Leg einen Termin …, Vereinbar ein Treffen …) → a guided flow with day, daypart, duration and attendee filled.
16. No two consecutive identical meeting-flow replies across the holdout.
17. "push the selection committee to 11" → `update_event` to Wed 9 Dec 11:00.

## 6. Reply targeting and refine

**Repro:**
- "answer Pia's email" → didn't catch.
- "make it a bit warmer" → clarify.
- **"Antworte auf die Nominierungs-Mail"** → a reply card to fan mail "Danke für die Inspiration" (mira.s@fanmail…) with an EN generic body.
- "kürzer" → the same body.
- "what does the selection email say?" (old) → still opens Markus' mail.

**Fix (general):**
- **Email reference resolver:** score sender (§4 people), the subject's compound parts (split "Nominierungs-Mail" → "Nominierung", stemmed; "Nominierungsfragebogen" contains it), body keywords, and an EN↔DE synonym map.
- **Reply verbs:** reply, answer, respond, get back to, antworte, beantworte.
- **Refine verbs:** warmer, friendlier, shorter, more formal, wärmer, freundlicher, kürzer, förmlicher. They act on the **open draft** (compose or reply).
- "kürzer" must actually shorten. If the body is already one sentence, say so: "It's already one line — want me to drop the greeting line?"
- **Reply language** = the thread's language (detect it from the body). A DE thread gets a DE reply.

**Tests:**
18. "Antworte auf die Nominierungs-Mail" / "reply to the selection email" / "what does the selection email say?" → the Nominierungsfragebogen thread (selection@…).
19. Refine phrasings → the body changes, or an explicit note appears.
20. A DE thread → the DE reply body.

## 7. Reminders: phrasings, relative time, UI persistence

**Repro:**
- "ping me tomorrow at 7 to pack my bag" → didn't catch.
- "set a reminder for Friday 9am: call the federation" → slot finder.
- "Erinnere mich in 2 Stunden ans Dehnen" → when "soon", text "In 2 Stunden ans Dehnen", card title in EN.
- **In the app**, "what reminders do I have?" right after approving one → "You don't have any saved reminders". The core list and cancel work when `focus.reminders` is filled.

**Root cause:**
- `parseReminderSlots` (`tools/regexFallback.ts` ~L292) has narrow triggers and doesn't parse relative times.
- `packages/ui/src/components/AssistantChat.tsx` `onApprove` never adds an approved `create_reminder` to `conversationState.reminders`, and never removes one on an approved `cancel_reminder`.

**Fix:**
- **Reminder triggers family:** remind, reminder, ping me, nudge me, don't let me forget, erinner, Erinnerung, denk dran.
- Use §3 for time, including "in N minutes/hours", "in N Minuten/Stunden" (→ absolute `when`).
- Strip the time phrase from the text.
- The card title follows the user's language.
- **UI:** on an approved `create_reminder`, push `{id, text, when}` into `conversationState.reminders`; on an approved `cancel_reminder`, remove it. Persist it with the session.

**Tests:**
21. The holdout reminder phrasings → `create_reminder` with an absolute `when`. "in 2 Stunden" at 07:45 → 09:45.
22. A UI-state unit test: approve create → list shows it; approve cancel → list is empty.

## 8. Small talk, filler and long messages

**Repro:**
- "ok cool" → didn't catch.
- "alles klar, danke dir" → "Sag mir kurz, worum es geht…".
- ❤️ → soft clarify.
- **Long EN:** "Could you please draft a short note to Markus saying that I reviewed the ApexWear offer, I'm leaning towards yes, but I want to talk about the content-day dates before Friday?" → an email search list.
- **Long DE:** "Kannst du bitte schauen, ob ich am Donnerstag zwischen 14 und 17 Uhr Zeit habe, und falls ja, ein Treffen mit Anna für eine Stunde vorschlagen?" → nicht verstanden.
- **Long DE (old):** → "keine Adresse für Geschrieben".
- **Long EN (old)** with 3 asks → only the conflicts part answered.

**Fix (general):**
- **Filler/thanks classifier:** a message made **only** of filler tokens (ok, okay, cool, nice, great, thanks, thx, cheers, perfect, alles klar, passt, super, top, danke, dir, dank, 👍 👌 ❤️ 🙏) → a thanks/ack reply in the user's language. Inside a flow → re-ask the step in new words.
- **Long messages:**
  - Strip politeness ("could you please", "kannst du bitte", "schauen, ob").
  - Split on clause boundaries (", and", "und falls ja", "and if").
  - Run §3–§5 on each part and answer up to 3 parts in one reply, in order. A conditional ("falls ja") runs part 2 only if part 1 succeeds.
  - "draft a note to X saying …" is compose (§2/§4).
- Never use a random capitalised word from a long message as a contact (e.g. "Geschrieben").

**Tests:**
23. The filler table (EN and DE, with emoji) → a thanks reply in the right language; no clarify.
24. The long EN draft-note message → a `send_email` card to Markus whose body mentions ApexWear and the content-day dates.
25. The long DE free-time + meeting message → availability for Thu 14–17 plus a proposed 1 h slot with Anna (chips or a summary).
26. No compose reply names a non-person word as the contact.

## 9. Leftovers (smaller)

- **DE next-meeting brief:** "Wer: dem Verbandsbüro" (wrong case) and EN "+14 similar federation updates" inside DE. Localise and use the nominative. **Test 27.**
- **"morning — what's my first meeting tomorrow?"** → "No more meetings today. Next up: Wed …". Say "Nothing tomorrow — your next meeting is Wed 9 Dec 08:00 …". **Test 28.**
- **DE recurring reminder payload:** `when: "Every Friday"`. Store a canonical value (`RRULE:FREQ=WEEKLY;BYDAY=FR`) and localise only the label. **Test 29.**

---

## Regression guard (must stay green)
- **The 08:00 demo script (C40)**, in order: "Good morning! What's urgent today?" → "any conflicts?" → "how do I fix the Wednesday clash?" → "Set a meeting with my manager tomorrow afternoon" → "the first one" → "Contract review" → "skip" → "confirm" → approve → "Write an email" → "to my manager" → "ask if he can join the ApexWear call on Wednesday" → approve → "what needs me in my inbox?" → "what's the most important email?" → "reply to it".
  - Exactly 3 cards: create_event, send_email, send_email (reply to Tom).
- Every v2 fix stays fixed: content-first compose, the reject → re-book flow, filler not stored, emoji → thanks, time-of-day briefing, weekend view, "Guten Abend, …" answered.
- No card from vague input.
- No edit card on a past event.
- No `send_email` from a calendar pronoun turn.
- All vitest suites pass, and the new holdout is at ≥ 90%.
