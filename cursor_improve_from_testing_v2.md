# Cursor task: Iselle — fix what the v2 live re-test still finds (wrong-event edits, compose parsing, meeting entry, paraphrases)

**Repo:** Athlete assistant (Iselle). **Base:** GitHub `main` **`4443883e3b172cf552b8f2cf14b201d797e772b5`**.

**What the v2 re-test found.** It drove the real `runAssistantTurn` with the demo seed (Ava Lindgren; manager Markus Weber; `loadTempMockDataset`), `intentLlm: null`, and a fake now of Mon 7 Dec 2026 at 07:45, 08:00, 12:30 and 19:00 Berlin.
- **The 118 v1 turns:** now 91 ok / 16 weak / 11 broken.
- **80 new probing turns:** 27 ok / 16 weak / 37 broken. Most failures are paraphrases of cases that were "fixed" for one exact sentence.
- **The 08:00 demo path passes:** briefing → conflicts → fix → meeting → email → inbox → reply. Do not break it.

This prompt lists **only what is still wrong or regressed.**

## Rules (keep)
- **Languages:** EN and DE only. Reply in the user's language, including inside flows, chips and card text.
- **Structure:** Iselle (manager) routes to the specialists Scheduler, Mail, Briefing and Teacher. Specialists never call each other. Iselle splits multi-intent asks.
- **Writes:** calendar, email and reminder writes **only** propose approval cards. Nothing says "done" before Approve. A card must target the thing the user named, or not exist.
- **When unsure:** give the best-guess answer plus 2–3 tappable options. Never send a bare "I didn't catch that".
- **Detection:** prefer deterministic local detection. Every fix must work with `intentLlm: null`.
- **No overfitting:** add patterns as **families** (verb × object × time word, EN and DE). Don't add single sentences. Every fix below lists paraphrase tests that must pass too.

---

## 1. Calendar edits hit the wrong event (highest impact: wrong write card on stage)

**Repro** (12:30, same chat):
- "move the physio on Wednesday to Thursday" → card for Physio ✔︎.
- Then "cancel the squad meeting on Thursday" → card **Cancel "Physio — Pia Hofmann"**.
- Then "rename the ApexWear call to ApexWear contract call" → card **Rename "Physio — Pia Hofmann"**.
- Also: "move the ApexWear call to Thursday at 11" → newStart `2026-12-10T08:00`. The requested 11:00 is ignored, and the text shows raw ISO: "I've prepared moving … to 2026-12-10T08:00".
- Then "cancel the medical check" → card cancels **"ApexWear call"**.
- On a fresh chat, cancel and rename pick the right event.

**Root cause:**
- `packages/core/src/worker/tools/handlers.ts`, `resolveCalendarEventId` (~L335) checks `focus.lastCreatedEvent` and then `focus.focusedEventId` **before** the title hint.
- Every move, cancel or rename sets `focusedEventId` (~L1956, L2075, L2109, L2141), so the next named event loses.
- In the move handler (~L1996–2030), a day token takes `findFreeSlots(...)[0]` and drops any explicit time ("at 11", "um 11", "11:00").
- The reply template prints `newStartIso` raw (~L2118–2135).

**Fix:**
- In `resolveCalendarEventId`, if the user text names an event (title hint, or a known word such as physio, squad, medical check, ApexWear, training, selection) **and** that hint scores a match, use the match. Use the focus or last-created event only for pronoun or ellipsis turns ("move it", "cancel that", "rename it", "verschieb ihn/das").
- If the hint matches nothing, don't fall back to focus. Ask with the top 2–3 `bestEventMatches` as chips.
- In move, parse an explicit time from the text (EN "at 11", "11am", "11:00"; DE "um 11", "11 Uhr"). Use it when given. Otherwise keep the **original time of day** on the new date if it's free; else offer 2–3 free slots as chips. Never pick silently.
- Format the time as "Thu 10 Dec · 11:00" / "Do., 10. Dez. · 11:00" in the text and on the card.

**Expected:**
- "cancel the squad meeting on Thursday" after any other edit → card **Cancel "Squad meeting" (Thu 10 Dec 15:30)**. DE "sag das Squad-Meeting am Donnerstag ab" → same.
- "move the ApexWear call to Thursday at 11" → "I've prepared moving "ApexWear call" to Thu 10 Dec · 11:00–11:45 — approve to save."
- "move it to Friday" right after → the same ApexWear call.

**Tests:**
1. A move of event A, then cancel/rename naming event B → the card targets B (3 pairs, EN and DE).
2. "move X to Thursday at 11" / "verschieb X auf Donnerstag um 11" → newStart at 11:00 Berlin; the text has no `T` ISO.
3. "move X to Thursday" without a time → keeps the original time if free, else chips.
4. "move it to Friday" after a move → same event (pronoun path still works).
5. A named event with no match → clarify chips, `actionCards.length === 0`.

## 2. Compose loses content given in the first sentence; contact parsing grabs random words

**Repro:**
- "write to Markus that I can't make the squad meeting on Thursday" → "What should the email say?" Then:
  - "make it friendlier" → "Still not sure what you meant…"
  - "add that I'll call him tomorrow" → "What should the email say?"
- "Write an email" → "to Anna" → "ask her to send me the physio invoice" → "I don't have a contact called **Send** — what's his email?"
- "send an email to Ben asking about dinner" → "no contact called **Email**". **Regression:** v1 asked "Who should it go to?"
- Long DE "…ob mir Markus noch eine Mail geschrieben hat…" → "keinen Kontakt namens **Geschrieben**".
- "email Pia about moving the physio" → "no contact called Pia — what's **his** email?" Pia Hofmann `<pia.hofmann@physio-muc.example>` is in the seed mail and calendar, and the meeting flow already resolves her.
- DE "…frag, ob er die Reiseunterlagen hat" → body "ob du die Reiseunterlagen **hat**", subject "**Er die Reiseunterlagen hat?**".
- EN "email Markus about the HydroFuel rider agreement" → "I wanted to kindly check whether the HydroFuel rider agreement."
- The "To my manager…" chip shows after the manager is already chosen ("What should the email say?") and for unknown Ben/Pia.

**Root cause:**
- `packages/core/src/worker/composeEmail.ts`, `parseComposeSlots` (~L275) has no "that …" / "dass …" content clause.
- Its `askMatch` takes the text after "ask her to" as the intent but leaves the next word ("send") to the recipient fallback. The unknown-name path (`ASK_EMAIL_EN/DE` ~L225) takes any capitalised token.
- The refine gate (~L197 and ~L596) needs `prev.body`. Because content was never captured, there is no body, so refine never runs.
- Pronoun conversion and subject building don't change "er/he … hat" into the 2nd person.
- Contact lookup checks only `DEMO_PEOPLE`, not senders and attendees in mail and calendar.

**Fix:**
- **Content clause:** parse `that|dass|saying|sagen, dass` + clause as the intent ("I can't make the squad meeting on Thursday" → body "I can't make the squad meeting on Thursday…").
- **Recipient:** take it only from `to|an|für <name>`, `email|mail|write to|schreib an <name>`, or a known contact or alias. Never from a verb after ask/frag ("send", "schicken"), and never from "Email", "Mail", "E-Mail" or any word that isn't a name.
- **Resolve names** against `DEMO_PEOPLE`, then mail senders, then event attendees by first or last name (Pia → Pia Hofmann). If there are several matches → chips.
- **Unknown names:** ask "I don't have an address for Ben — what's their email?" / "Ich habe keine Adresse für Ben — wie lautet die E-Mail?" Use gender-neutral wording and keep the intent.
- **Refine:** works on any open draft with a body. Also support "add that …", "füg hinzu, dass …", "make it friendlier", "freundlicher", "more formal", "förmlicher".
- **Person and grammar:**
  - 3rd → 2nd person for the recipient in DE ("ob er … hat" → "ob du … hast") and EN ("if he has" → "if you have").
  - Subject = a short noun phrase ("Reiseunterlagen?", "HydroFuel rider agreement").
  - An EN "about <noun>" intent becomes "I wanted to check in about the HydroFuel rider agreement — …".
- **Chips:** show "To my manager…" only while the recipient is missing.

**Expected:**
- **EN:** "write to Markus that I can't make the squad meeting on Thursday" → card to Markus:
  - subject "Squad meeting on Thursday"
  - body "Hi Markus, I can't make the squad meeting on Thursday. …"
  - Then "add that I'll call him tomorrow" → the same card, with "I'll call you tomorrow." added.
- **DE:** "Schreib Markus, dass ich am Donnerstag nicht zum Squad-Meeting kann" → the same in DE.

**Tests:**
6. "write to Markus that …" / "Schreib Markus, dass …" → card at once; intent contains the clause.
7. Then "make it friendlier" / "add that …" / "freundlicher" / "füg hinzu, dass …" → the same `to`, a changed body, still 1 card.
8. "to Anna" → "ask her to send me the physio invoice" → card to Anna; the reply never contains "Send".
9. "send an email to Ben asking about dinner" → asks for Ben's address. The reply never contains "called Email". The pronoun is neutral.
10. "email Pia about moving the physio" → `to` is pia.hofmann@physio-muc.example.
11. DE "frag, ob er die Reiseunterlagen hat" → body contains "ob du die Reiseunterlagen hast". The subject does not start with "Er ".
12. No "To my manager…" chip once `composeDraft.to` is set.

## 3. Meeting flow only starts from fixed phrasings; slot answers get stored as text; an open draft swallows mail asks

**Repro:**
- "book a 45 minute call with Markus on Thursday afternoon" → `find_free_slots` legacy intake: "Here are free times around Thu 10 Dec … Pick a slot, name, duration — Skip optional attendees/location — then Propose → Approve." There is no guided `meetingDraft`. Then:
  - "the second one" → "The second slot is 13:00. Should I book it?"
  - "Sponsor prep" / "skip" / "confirm" → "I didn't catch that" / "Not sure what you mean" (identical twice).
  - After reject, "try Friday morning instead" → the same clarify. No card ever.
- In the guided flow:
  - "ok" at the title step → title **"ok"**.
  - "yes, book it" at the agenda step → agenda "yes, book it".
  - "ok thanks" / "perfekt" at the time step → the identical slot list twice.
  - "make it 45 minutes" → new slots, but 45 min isn't acknowledged, and they jump back to 12:00 after the user asked for later.
- With an open meeting draft, "send a message to the federation" and "write to T. Berger" → "For which day?" (identical).

**Root cause:**
- `packages/core/src/worker/tools/regexFallback.ts`, `isScheduleMeetingIntent` (~L103) needs `book|set|schedule (a) call|meeting` directly next to each other. "book a 45 minute call" fails, so `isSlotDurationAsk` sends it to the legacy intake (`tools/handlers.ts` ~L1367 `meetingIntake`).
- In `packages/core/src/worker/meetingFlow.ts`, the title and agenda steps accept any text. Filler and confirm words aren't filtered.
- `isMeetingTopicSwitch` (~L170) doesn't treat compose phrasing ("send a message to", "write to", "email") as a switch.

**Fix:**
- Allow modifiers between the verb and the noun: `(book|set( up)?|schedule|plan|add|arrange) (a|an)? (\d+[ -]?(min|minute|hour|h)|quick|short|30-minute)? (call|meeting|sync|catch-up)`. DE: "ein 45-minütiges Meeting / einen Call … buchen/planen".
- Route every meeting-booking ask into the guided `meetingDraft` with duration, day, part of day and attendee pre-filled. Retire the legacy intake path for chat (or keep it only for the explicit UI form).
- **Step guards:**
  - Filler (ok, okay, thanks, ok thanks, cheers, perfekt, passt, danke, super, 👍) at any step → a short ack plus the same question in **new wording** ("No rush — which time works? 08:00 · 08:45 · 09:30"). Never store filler as a value.
  - Confirm words (yes, book it, confirm, passt so, ja, buchen) at title or agenda → skip the step and go to the summary.
  - Duration change → "Got it, 45 minutes —" + slots that keep the part of day the user chose.
- **Topic switch:** compose phrasing ("send a message/email to", "write to", "schreib an", "mail an") with an open meeting draft parks the draft and starts compose. Offer "Back to the meeting" as a chip afterwards.
- **Reject → re-book:** after rejecting a create_event card, keep the attendee, title and duration. "try Friday morning instead" / "lieber Freitag Vormittag" → new slots for that day.

**Tests:**
13. "book a 45 minute call with Markus on Thursday afternoon" / "buch einen 45-minütigen Call mit Markus am Donnerstagnachmittag" → `meetingDraft` collecting, duration 45, Thu, afternoon slots as chips, no `meetingIntake`.
14. Full chain: book → "the second one" → "Sponsor prep" → "skip" → "confirm" → 1 `create_event` card (title "Sponsor prep", 45 min, Markus).
15. Reject that card → "try Friday morning instead" → Friday morning slots; the title and attendee are kept → confirm → a card dated Fri 11 Dec.
16. "ok" / "perfekt" / "ok thanks" at the time step → no value stored, reply ≠ previous reply.
17. "ok" at the title step → the title is not "ok"; "yes, book it" at agenda → summary with no agenda.
18. Open meeting draft + "write to T. Berger" → `compose_email` with recipient T. Berger; `meetingDraft` parked or cleared.
19. "make it 45 minutes" after "other time" (afternoon) → the reply says 45 and all slots are ≥ the earlier afternoon start.

## 4. Paraphrases fall through to "I didn't catch that" (EN and DE), plus follow-ups after a briefing

**Repro:**
- **EN → "I didn't catch that":**
  - day: "what's my day looking like?", "what's left today?", "prepare me for tomorrow", bare "tomorrow"
  - follow-ups after a briefing: "and tomorrow?", "what about Wednesday?" (**regression:** v1 showed Wednesday)
  - filler: "cheers"
- **EN → wrong view:** "what's on this weekend?" → today's briefing; "anything I should worry about this week?" / "show me my calendar for this week" → today, not the week overview.
- **DE:**
  - "Was liegt heute an?" → nicht verstanden.
  - "Hab ich Donnerstag um drei Zeit?" → generic clarify.
  - "Wann ist mein Physio-Termin?" → today's briefing. EN "when's my physio?" works.
  - "Zeig mir meine Woche" → **English** "I didn't catch that".
  - "passt, danke" → English "I didn't catch that".
- **Typos:** "wat is on tday" → didn't catch; "conflcts?" → generic clarify.
- **Yes/no in EN:** "am I free Thursday 3pm?" / "am I busy on Thursday at 3?" → a slot list or a day plan, no yes/no. DE "Bin ich am Donnerstag um 15 Uhr frei?" already answers "Ja — …".

**Root cause:**
- `tools/regexFallback.ts` / `tools/intentRouter.ts` match narrow literal patterns.
- The "when is <event>" path is EN-only, and the week overview triggers only for "what does my week look like" / "diese Woche Zeit".
- `general_chat`'s unknown reply uses `detectReplyLang` (`formatSections.ts` ~L63). Its DE word list lacks common words (zeig, meine, woche, passt, danke, liegt, hab, erinnerungen), so DE text gets EN replies.
- There is no follow-up resolver for "and <day>?" / "what about <day>?" when `lastResult` is a briefing.

**Fix:**
- **Day plan family:** `(what's|what is|how's|how does) (my )?(day|today|tomorrow|<weekday>|weekend|week) (look(ing)? like|have|hold)`, `what's left (today|tonight)`, `prepare me for <day>`, `anything (left|on) tonight`.
  - DE: `was (liegt|steht) (heute|morgen|<Wochentag>) (noch )?an`, `zeig (mir )?(meine )?(woche|meinen tag|den kalender)`, `was ist (heute|morgen|am <Tag>)`.
- **Weekend:** "this weekend" / "am Wochenende" → Sat and Sun combined.
- **Follow-ups:** after a briefing, a lone day phrase ("and tomorrow?", "what about Wednesday?", "tomorrow", "und morgen?", "und Mittwoch?") → a briefing for that day.
- **Yes/no free-time (EN and DE):** "am I (free|busy) <day> (at)? <time>" / "hab ich <Tag> um <Zeit> Zeit" → "Yes — Thu 10 Dec at 15:00 is free (Squad meeting starts 15:30)." / "No — …".
- **"when is <event>":** in DE "wann ist (mein|der|die) <event>".
- **"Wann habe ich diese Woche Zeit?":** list free windows per day, not event counts.
- **Fillers:** cheers, thx, passt, passt danke, perfekt, super, top, alles klar → a short thanks reply in the user's language.
- **Typo tolerance:** Levenshtein ≤ 2 on key words (today, tday, tomorow, conflicts, conflcts, calender, meeting, termin, morgen). An unknown short input after a briefing → best guess plus 2 options, not the generic clarify.
- **Language:** extend the DE detector with common function words and nouns, and route unknown replies by it.

**Tests:**
20. Each paraphrase above lands on the expected tool and day. Use table-driven tests with ≥ 3 phrasings per family, EN and DE.
21. "What's urgent today?" → "and tomorrow?" → Tue 8 Dec briefing; → "what about Wednesday?" → Wed 9 Dec briefing.
22. "Zeig mir meine Woche" / "passt, danke" → the reply is German.
23. "am I busy on Thursday at 3?" → starts with "Yes" or "No".
24. "what's on this weekend?" → contains Sat 12 Dec **and** Sun 13 Dec.

## 5. Greeting prefix eats the request; long messages and emoji are misrouted

**Repro:**
- "Guten Abend, was steht morgen an?" → only the intro "Ich bin Iselle — deine Assistentin…".
- "good morning Iselle!" (EN) → the German intro.
- Long EN: "Hi Iselle, … can you tell me what my Wednesday looks like, whether anything clashes, and if there's an email I absolutely need to answer before Friday?" → "Which email should I open?"
- Long DE (tired, wants tomorrow afternoon + whether Markus wrote) → "keinen Kontakt namens Geschrieben".
- 👍 / 🙏 / 😅 → "couldn't find a subject matching '👍'".
- Same family: after "draft a reply to the ApexWear email" (3 options), "make it shorter" / "more formal" → "couldn't find a subject matching 'make it shorter'". **Regression:** v1 picked #1.

**Root cause:**
- `tools/regexFallback.ts` greeting rule (~L649) fires on a greeting **prefix** even when a request follows.
- `tools/handlers.ts` ~L2745 counts the word `iselle` as German.
- No intent splitting for long multi-question messages. Any leftover text falls into the `read_email` / `draft_reply` subject search.
- `draft_reply` treats a refine phrase or emoji as a subject query.

**Fix:**
- **Greeting prefix:** strip a leading greeting (+ "Iselle", + punctuation) and route the rest. Answer with the intro only if nothing is left. Remove `iselle` from the DE heuristic.
- **Long messages:** split on "and/und/,/?" into known intents. Iselle answers them in order, in one reply with sections (e.g. Wednesday plan + Wednesday conflicts + the most urgent mail before Friday), as a manager → specialists fan-out. Cap it at 3 parts.
- **Emoji-only:** 👍 👌 ✅ → "thanks/ok" reply, or a confirm if a summary or card is waiting. 🙏 → thanks. Anything else → soft clarify. Never a subject search.
- **Refine while picking an email:** if `pendingClarification` is "which email?" and the user sends a refine phrase, keep the picker and ask "Which one should I shorten — 1, 2 or 3?". Or pick the top match, say so ("Using 'ApexWear spring campaign' —"), and apply the refine.

**Tests:**
25. "Guten Abend, was steht morgen an?" → Tue briefing in DE; "Hi Iselle, what's on Friday?" → Friday briefing in EN.
26. "good morning Iselle!" → EN intro.
27. The long EN message → the reply contains Wed 9 Dec events, at least 1 conflict line, and an email with a Friday deadline; no "Which email".
28. The long DE message → a Tue afternoon answer plus Markus mail status; never "Kontakt namens".
29. 👍 / 🙏 / 😅 → no `draft_reply`, no "subject matching".
30. The ApexWear picker → "make it shorter" → either the picker again (with a refine note) or a shortened draft for match #1; never "subject matching".

## 6. Reminders: can't list or cancel; cancel creates a new reminder; DE card in English

**Repro:**
- "remind me to stretch at 18:00 today" → approve ✔︎. Then:
  - "what reminders do I have?" → "I didn't catch that".
  - "cancel the stretch reminder" → **new** `create_reminder` card, text "Cancel the stretch reminder", when "soon".
- "Erinnere mich jeden Freitag an die Reisekostenabrechnung" → card "Every Friday".
- "Welche Erinnerungen habe ich?" → nicht verstanden.

**Root cause:** `tools/regexFallback.ts`, `parseReminderSlots` (~L292) catches any text with "reminder". There are no list or cancel tools. `reminderWhenLabel` (`tools/handlers.ts` ~L424) only localises dates, not recurrence.

**Fix:**
- Add `list_reminders` (read-only: from approved reminders in conversation state or memory; empty-state message if none).
- Add `cancel_reminder`, which proposes a **cancel card** for a matched reminder, or chips if ambiguous.
- Route "what/which reminders", "welche Erinnerungen", "cancel/delete/remove … reminder", "lösch/streich … Erinnerung" before `set_reminder`.
- Localise recurrence: "Jeden Freitag", "Jeden Montag".

**Tests:**
31. Create + approve, then list → the stretch reminder at 18:00 is listed (EN and DE).
32. "cancel the stretch reminder" → the card type is not `create_reminder`; it targets the stretch reminder.
33. A DE recurring reminder → `when` label "Jeden Freitag".

## 7. Briefing ignores the time of day (12:30, 19:00)

**Repro:**
- At 12:30, "What's urgent today?" lists "07:00 Training block 15" and the deadline "Abgabe bis Montag 12:00" as if still ahead.
- At 19:00, the same full-day briefing appears.
- "anything left tonight?" → the identical full-day text.
- "Was steht heute noch an?" → the full day.

**Root cause:** `packages/core/src/worker/dailyBriefing.ts` builds today from all of today's events and deadlines without `now`.

**Fix:**
- For today, split into **Done** (collapsed one-liner: "Earlier: Training block 15") and **Still ahead**.
- Mark passed deadlines as "overdue since 12:00".
- After ~18:00, add a **Tomorrow** preview line.
- "left/noch/tonight/heute Abend" → only what's ahead, plus the tomorrow preview.

**Tests:**
34. At 12:30, today's briefing has no "07:00 Training" in the upcoming list, and the 12:00 deadline is marked overdue.
35. At 19:00, "anything left tonight?" ≠ "What's urgent today?" and contains a tomorrow line; DE "Was steht heute noch an?" does the same.

## 8. Mail details

**Repro:**
- "what does the selection email say?" → opens Markus' "Weekly priorities 1". It should open "Nominierungsfragebogen — bitte bis Montag" from selection@….
- "reply to the first one" → body "Thanks for the note — I'll come back shortly." It should answer the content: Markus' priorities → "Thanks — on it: ApexWear answer today, physio invoice and travel form by Wed."

**Root cause:**
- The email-name lookup (`tools/contextRoute.ts` `isAskingAboutEmailContent` + the read_email query in `tools/regexFallback.ts`) doesn't match the sender local part or domain ("selection") or German subjects.
- Reply bodies fall back to a generic acknowledgement when no intent is given.

**Fix:**
- Score sender name, local part, domain and subject words, with a small EN↔DE synonym map (selection ↔ Nominierung/Auswahl, invoice ↔ Rechnung, travel ↔ Reise).
- For a reply with no instruction, draft from the email's asks (list items, questions, deadlines) in the email's language.

**Tests:**
36. "what does the selection email say?" → shows the Nominierungsfragebogen subject.
37. A reply to Markus' priorities → the body mentions at least 2 of his 3 items.

## 9. Next-meeting brief noise

**Repro:** "Brief me for my next meeting" (and DE) → "Selection committee 15 … with **Office**". It lists 5 related emails "Verbandsinfo 2/4/6/8/10 — Federation update #N".

**Root cause:** `packages/core/src/worker/nextMeetingBrief.ts` takes a generic organiser display name ("Office") as the counterpart and matches emails on that sender alone.

**Fix:**
- Treat role mailboxes (office, info, noreply, team) as an organisation: "with the Federation office".
- Match related emails on title keywords (selection, committee, Nominierung) first. Use at most 2 sender-only matches, and collapse repeats ("+3 similar federation updates").

**Tests:**
38. The brief doesn't contain "with Office", and has ≤ 3 email lines; the Nominierungsfragebogen mail ranks first.

## 10. Multi-intent split (manager → specialists)

**Repro:**
- "move my training tomorrow to the afternoon and tell Markus" → "What time should I move it to?" with chips "2026-12-07 · 10:00 / 14:00 / 16:00": raw ISO, Monday, afternoon ignored, "tell Markus" dropped.
- "find a free slot tomorrow afternoon and draft an invite" → an email picker for "invite".

**Fix:**
- Iselle splits on "and/und" + a second verb (tell, email, invite, sag, schreib) into the Scheduler step plus a Mail step.
- If there's no training tomorrow, say so and offer the nearest training ("No training tomorrow — move today's 07:00 Training block 15 instead?").
- Time chips use "Tue 8 Dec · 14:00".
- "draft an invite" after slots → a create_event card for the chosen slot, not an email search.

**Tests:**
39. The chips never match `/\d{4}-\d{2}-\d{2}/`.
40. The training + tell Markus ask → a move proposal (or a no-training clarify) **and** a compose draft to Markus; 2 specialists listed.
41. "find a free slot tomorrow afternoon and draft an invite" → slots, then the pick → a `create_event` card.

## 11. Small repeats

- **Identical consecutive clarifies** ("Not sure what you mean…" twice; the same slot list after "ok thanks"): the second time, rephrase or narrow the options, and never repeat word for word.
  - **Test 42:** two "hmm" in a row → reply 2 ≠ reply 1.
- **Conflict lines inside day briefings** show "Overlap 10:00–11:00" / "Überlappung 15:00–16:00" with no titles. Add both titles ("Training block 17 ↔ Squad logistics 16").
  - **Test 43:** the Friday briefing conflict line contains both titles.

---

## Regression guard (must stay green)

- **The 08:00 demo path**, in order: "Good morning! What's urgent today?" → "any conflicts?" → "how do I fix the Wednesday clash?" → "Set a meeting with my manager tomorrow afternoon" → "the first one" → "Contract review" → "skip" → "confirm" → approve → "Write an email" → "to my manager" → "ask if he can join the ApexWear call on Wednesday" → approve → "what needs me in my inbox?" → "what's the most important email?" → "reply to it".
  - Exactly 3 cards in total: create_event, send_email, send_email (reply to Tom).
- No card from vague input or gibberish.
- Bare "Write an email" always starts fresh.
- Cards are only proposed; no "done" before Approve.
- DE replies stay DE across multi-step flows.
- All existing vitest suites pass.
