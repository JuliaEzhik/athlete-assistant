# Cursor task: fix what live testing found in Iselle (routing, meeting flow, briefing, DE)

Repo: Athlete assistant (Iselle). Base: GitHub `main` **`6294ff77d70d8035815e4443b9a5b5bc475f9d38`**. Assume **`cursor_fix_compose_new_always.md` is applied first** (new email is the default, ask-only compose chips, no sponsor subject, “email/write to <person>” is treated as compose, no `draft_reply` from a recipient name, explicit reuse). This prompt does not repeat that work. Where a compose item below overlaps, do only the part named here.

Found by driving the real `runAssistantTurn` with seed data (Ava Lindgren, manager Markus Weber, `loadTempMockDataset`), `intentLlm: null`, fake now Mon 7 Dec 2026 07:45 and 12:30 Berlin. Result: 118 turns, 37 ok, 32 weak, 49 broken.

## Rules (keep)
- Languages: EN + DE only. Reply in the user's language, including inside multi-step flows.
- Iselle (manager) routes to the specialists Scheduler, Mail, Briefing and Teacher. Specialists never call each other. Multi-intent asks are split by Iselle.
- Calendar and email writes **only** propose approval cards. Nothing claims “done” before Approve.
- When unsure, give the best-guess answer plus 2–3 tappable options. Never send a bare help menu or “What would you like to do?”.
- Prefer deterministic local detection. When Gemini is on it may phrase replies, but every fix below must work with `intentLlm: null`.

---

## 1. Vague or short input proposes a reply card to a real sender (highest impact)
**Repro** (after any briefing or list, e.g. “What's on today?”):
- `hmm`, `help`, `asdfgh`, `do the thing`, `tomorrow` each return “Draft ready for ‘Nominierungsfragebogen — bitte bis Montag’. Approve to send”, with a `send_email` card to selection@federation-sport.example.
- `summarize my inbox` after “what needs me in my inbox?” returns a `send_email` card “Re: Weekly priorities 1” to Markus.

**Root cause:**
- `tools/regexFallback.ts` **L418–434**: if `opts.contextRef` is set and `isDraftRefineRequest(text)` is true, the turn becomes `draft_reply`.
- `contextRef` is the sticky `focus.focusedMessageId`. It is set from every briefing or list (`conversationState.ts` `nextConversationState`, `fromLastResult`; `orchestrator.ts` sync ~L1650 / async ~L2221 `focusRef`).
- `isDraftRefineRequest` (`draftReply.ts` L35–58) accepts any utterance of 48 characters or less without a question word. This rule also runs before the help route (L689–692) and the “hmm” route (L695–698).

**Fix:**
- Treat a short utterance as a draft refine **only** when a `send_email` card for that thread is still `proposed` (an open unsent draft) or the user pinned an email (Topic Ask).
- A briefing or list focus is not enough. Require explicit reply words (“reply”, “antworte”, “answer them”) to start a new `draft_reply`.
- Move `help` / `hmm` / gibberish detection above all draft heuristics.
- “summarize/zusammenfassen my inbox/Mails” is read-only. Route it to a Mail inbox summary: needs-you and needs-manager counts plus the top 3 with sender and subject.

**Expected:**
- `hmm` → “Not sure what you mean — want today's plan, your inbox, or to write an email?” with 3 chips. DE: “Ich bin nicht sicher, was du meinst — Tagesplan, Posteingang oder eine E-Mail schreiben?”
- `help` → capability list (EN/DE).
- Gibberish → the same soft clarify, never a card.

**Tests:**
1. Briefing → `hmm` / `help` / `asdfgh` / `tomorrow`: `actionCards.length === 0` and `toolUsed !== "draft_reply"`.
2. “what needs me in my inbox?” → “summarize my inbox” / DE “Fass meine Mails zusammen”: no card, the reply lists senders.
3. An open unsent reply card followed by “make it shorter” still refines (regression).

## 2. After one “I didn't catch that”, the next message is force-routed to a briefing or yesterday's recap
**Repro:**
- `good morning Iselle!` (clarify) → `what can you do?` gives the full daily briefing.
- `Danke dir` (clarify) → `Wie geht's?` gives the daily briefing.
- `hmm` → `asdfgh` gives the daily briefing.
- `when am I free today?` → `am I free Thursday 3pm?` gives today's briefing.
- `Bin ich am Donnerstag um 15 Uhr frei?` → `Was habe ich übermorgen?` gives “I assumed you meant yesterday — here's yesterday” (in EN).

**Root cause:**
- `orchestrator.ts` `tryPendingRoute` **L905–950**: on rephrase or clear, if `regexRouteIntent` gives `general_chat` or `ask_clarification`, it calls `bestGuessReadOnlyRoute` (**L884**), which always picks `daily_briefing` or `recap`.
- `tools/handlers.ts` `general_chat` **L2239–2241**: `clarifyCount ≥ 1` means `recap yesterday` for any text (EN-only wording at ~L1951).

**Fix:**
- Re-route the new text normally first: greetings, thanks, help, small talk, free-time, day plan.
- Use a best guess only when the new text carries a real read-only cue (day word, “urgent”, “inbox”).
- Otherwise give one soft clarify with different wording and 3 chips. Never repeat the identical line, and never pick “yesterday” without a past cue.
- Localize the best-guess prefix.

**Tests:**
4. Clarify → `what can you do?` gives help; DE `Was kannst du?` gives the DE help.
5. Clarify → `Wie geht's?` / `how are you?` gives small talk (“Gut, danke! …”) plus chips, not a briefing.
6. Clarify → `Was habe ich übermorgen?` gives Wed 9 Dec in DE.

## 3. Day follow-ups, free-time and week questions land on email ranking or “didn't catch”
**Repro:**
- `and tomorrow?` (after a next-meeting brief), `Was ist morgen?`, `was habe ich morgen?`, `what does my week look like?`, `show me my calendar for this week`, `Wann habe ich diese Woche Zeit?`, `how are you?` all give “Most important: t berger — ApexWear …”.
- `when am I free today?` and `Bin ich am Donnerstag um 15 Uhr frei?` give “didn't catch”.
- `am I free Thursday 3pm?` gives today's briefing.

**Root cause:**
- `tools/handlers.ts` `general_chat` **L2243–2285**: when `hasUsableLastResult(focus.lastResult)` is true, any unknown text ends in `runPrioritizeEmails`.
- `regexFallback.ts` `wantsDailyBriefing` **L210–261** knows only “was hab ich”, not “was habe ich” / “was ist morgen” / “calendar for this week” / “my week”. There is no “am I free <day> <time>” intent. `wantsSlots` (L815–860) needs slot/spot words.
- “and tomorrow?” after `prep_next_meeting` is not handled by `resolveRelativeDayFollowUp`.

**Fix:**
- Add a Scheduler read-only `check_availability`: “am I free / bin ich … frei / habe ich Zeit” plus day and time. It answers yes/no, and if no, names the clashing event and offers the next 2 free starts as chips.
- Add a “week view” for the Briefing agent (“my week / this week / diese Woche”). It gives one line per day with counts and conflicts.
- Make bare day follow-ups (`and tomorrow?`, `und morgen?`, `what about Friday?`) after any briefing, brief or list open that day's plan.
- In `general_chat`, rank emails only when the text mentions mail, priority or an ordinal.

**Tests:**
7. `am I free Thursday 3pm?` → “Yes — Thursday 10 Dec 15:00 is free (Squad meeting starts 15:30).” DE: `Bin ich am Donnerstag um 15 Uhr frei?` → “Ja — Do., 10. Dez. um 15:00 ist frei …”.
8. `am I free Wednesday at 15:30?` → “No — Physio, ApexWear call and medical check overlap then” plus 2 slot chips.
9. `what does my week look like?` / `Wann habe ich diese Woche Zeit?` → 7-day overview, no email ranking.
10. Next-meeting brief → `and tomorrow?` → Tue 8 Dec plan. `Was ist morgen?` / `was habe ich morgen?` → DE plan for tomorrow.
11. `when am I free today?` at 12:30 → free windows from now on.

## 4. Meeting flow does not follow natural answers
**Repro:**
- `Set a meeting` → “For which day?” → `with Markus` gives “today you're free at 09:15…” (day assumed, Markus dropped). Then `Tuesday afternoon` gives “today … 12:00” (still Monday). `make it 45 minutes` resets to 09:15 morning slots.
- `Set a meeting with my manager Tuesday afternoon` → `the first one` / `yes, book it` / `with Pia` give “What should I change — duration, time, or attendees?” with Change/Confirm, while nothing has been chosen yet. `call it contract review` re-offers the same slots.
- `just me, block 1 hour for video review tomorrow at 4pm` gives 08:00 slots.
- The title chip suggests “Call with Anna” after she said Pia.
- Answering “confirm” at the agenda step stores agenda text “confirm”.
- The confirm reply says “Done — … is in your calendar” while the `create_event` card is only proposed.
- DE flow (`lieber später`, `abbrechen`) answers in English.

**Root cause** (`meetingFlow.ts`):
- Date-step handler **~L1797–1830** sets `draft.date = resolveMeetingDateIso(meetingDateFromText(lower))` for any text (defaults to today) and ignores attendees in that answer.
- Time step **~L1832–1868** does not apply a new day (“Tuesday afternoon”), duration (“45 minutes”), ordinal (“the first one”), “yes/book it”, or attendee/title given out of order. Duration changes call `askTime` without `draft.partOfDay`.
- `extractFromUtterance` (L389+) is only fully used on a fresh start, and “at 4pm” plus “just me” are not applied there.
- When the flow returns the same slot list, `orchestrator.ts` `guardIdenticalReply` **L156–203** replaces it with the generic change/confirm question.
- `subjectSuggestions` **L925–946** falls back to the first demo contact (Anna).
- `confirmCreate` **L1190–1196** text says “Done … is in your calendar”.
- Recovery and refine strings use `langDe` from the current utterance only.

**Fix:**
- At **every** step, run `extractFromUtterance` on the answer and merge whatever it finds (date, daypart, clock, duration, attendees, title, “just me”).
- If the answer doesn't fill the asked slot, keep the question and acknowledge what was taken (“Got it, with Markus — which day?”).
- At the time step, accept ordinals and chip-like replies (“the first/second one”, “die erste”, “yes”/“ja”/“book it” = first offered slot).
- A new day or daypart re-searches that day. A duration change keeps the date and daypart and re-checks the chosen slot.
- Exclude meeting-flow results from `guardIdenticalReply`, or make it re-ask the current step in different words.
- Title chips use only the attendee named in this draft (none → “Focus time”, “Call”).
- At the agenda step, “confirm/skip/passt/weiter” = skip.
- Confirm text: “Here's the invite — approve to add it to your calendar.” / “Hier ist der Termin — freigeben, um ihn einzutragen.” Use “Done” only after Approve.
- Keep the flow's language from the turn that started it unless the user switches with a full DE/EN sentence.
- Unknown attendee (e.g. Pia, who isn't in contacts; Pia Hofmann is in emails/events): resolve from `ctx.events` / `ctx.messages` senders before giving up. If still unknown, say so and ask for an email or offer “just block it”.

**Tests:**
12. `Set a meeting` → `with Markus` asks the day and mentions Markus. → `Tuesday afternoon` gives Tue 8 Dec slots ≥ 12:00.
13. Full sentence → `the first one` gives the title step with start 12:00. → `Contract review` → `skip` → summary → `confirm` gives a `create_event` card. The reply has no “Done”/“is in your calendar”, and after `!approve` the next `Set a meeting` is fresh.
14. `make it 45 minutes` at the time step keeps Tuesday and afternoon, and duration is 45.
15. `just me, block 1 hour for video review tomorrow at 4pm` gives a summary/card at 16:00–17:00 with no attendees and title “Video review”.
16. `with Pia` gives attendee pia.hofmann@physio-muc.example, and the title chip says “Call with Pia”.
17. DE: `Termin mit Markus am Dienstag Nachmittag vereinbaren` → `lieber später` → `abbrechen`: all replies in DE.

## 5. Daily briefing looks unpolished
**Repro:** “What's urgent today?” gives:
- the same deadline 3× (“bis Montag”, “bis Montag 12:00 ausfüllen”, “Abgabe bis Montag 12:00” for one mail);
- email bullets that are raw body snippets with no sender (“bitte den Nominierungsfragebogen …”);
- an all-day item shown as “00:00 Squad logistics 14”;
- “Protect: Tomorrow 07:00–21:00 (840 min free)” inside today's brief.

The same 3 emails and deadlines also appear on Friday, Saturday and tomorrow. The next-meeting brief treats the solo “Training block” as a meeting “with Ava”, and the DE brief contains “Wed 9 Dec”.

**Root cause:**
- `dailyBriefing.ts` L159–176: deadlines are de-duplicated by string, not by message.
- `topEmails` L154–157 uses `summary` only.
- Protect falls back to tomorrow (~L178+) with an EN label (L68).
- The calendar list doesn't special-case all-day events.
- `nextMeetingBrief.ts` counts self-only events and lists the owner as an attendee. Day labels are not localized.

**Fix:**
- One deadline per message (the most specific).
- Email lines as “**Sender** — Subject: short summary”.
- All-day events as “All day · …” / “Ganztägig · …”.
- Protect: today's gaps only, labelled “Free 09:00–21:00 (12 h)” / “Frei …”. If there are none, say “No free block today”.
- Day plans for other days show emails only when they matter that day (due that day). Otherwise show a one-line “Inbox: 3 need you” link.
- The next-meeting brief skips self-only blocks (training, rest), or labels them “Training (solo)”, and never lists Ava.
- Localize all dates in DE.

**Tests:**
18. Each deadline appears once per message.
19. Briefing email lines include the sender name.
20. All-day items show no “00:00”.
21. Protect in today's brief never says “Tomorrow”.
22. DE brief contains no “Mon/Wed/Dec”.
23. The next-meeting brief at 07:45 points to a real meeting (Selection committee 15, Wed 09:00) and doesn't say “with Ava”.

## 6. German gaps (greetings, thanks, mail)
**Repro:**
- `Hallo` gives the EN intro.
- `Guten Morgen` / `good morning Iselle!` give “didn't catch”.
- `Danke dir` gives the EN “didn't catch”.
- `Welche Mails brauchen mich?` gives “nicht verstanden”.
- `Fass meine Mails zusammen` gives today's briefing in EN.

**Root cause:**
- `regexFallback.ts` greeting **L376–383** = `^(hi|hello|hey|hallo|moin)`.
- Thanks **L305–311** is exact-match.
- `handlers.ts` greeting text **L2152–2165** is EN-only.
- The needs-you regex (L367–374) has no DE.

**Fix:**
- Greetings: good morning/evening, guten Morgen/Tag/Abend, servus, hey Iselle, plus a localized intro with 3 chips.
- Thanks: “danke dir / vielen Dank / thanks a lot”.
- Small talk: “how are you / wie geht's” → short friendly answer plus chips.
- DE needs-you: “welche Mails brauchen mich / was wartet auf mich / unbeantwortet”.
- DE inbox summary (see #1).

**Tests:**
24. Greetings, thanks and small talk in EN and DE give a reply in the same language with no card.
25. `Welche Mails brauchen mich?` gives the DE needs-you list.

## 7. Calendar edits and event questions go to mail search or the briefing
**Repro:**
- `when is the ApexWear call?` / `rename the ApexWear call to ApexWear contract call` give an email search.
- `cancel the squad meeting on Thursday` gives today's briefing.
- `move the physio on Wednesday to Thursday` gives “Which meeting?” with Squad logistics (Mon), Training block and Selection committee, but no physio.

**Root cause:**
- `regexFallback.ts`: the brand search **L945–955** runs before any event lookup. “cancel … meeting” has no route (only `^cancel that/it`, L680–687), and `wantsDailyBriefing` steals it.
- `move_meeting` (L666–679) passes no `titleHint` or day, so the handler offers the first events.

**Fix:**
- Before email search, match event titles and attendees in `ctx.events` (“call/meeting/termin/physio/squad …”).
- Questions (“when is …”) → Scheduler read-only answer: day, time, overlaps.
- Writes (move / cancel / rename) → Scheduler `update_event` / `cancel_event` card with the matched event, day and new time. Clarify with the 2–3 best title matches only.

**Tests:**
26. `when is the ApexWear call?` → “Wed 9 Dec, 15:30–16:15 (overlaps Physio and the medical check)”.
27. `move the physio on Wednesday to Thursday` → `update_event` card for “Physio — Pia Hofmann” on Thu 10 Dec at a free time, or Thursday slot chips.
28. `cancel the squad meeting on Thursday` → a cancel card (approval) for “Squad meeting” on Thu 10 Dec.
29. `rename the ApexWear call …` → `update_event` card with the new title.

## 8. Dates
**Repro:**
- `what did I have last Wednesday?` gives Wed 9 Dec (the future).
- `Was steht am 24. Dezember an?` gives today.
- `übermorgen` falls through (see #2). Also `\bmorgen\b` matches inside “übermorgen”, so it would become “tomorrow”.

**Root cause:**
- `tools/briefingFollowUp.ts` `parseBriefingDateArg` **L97–160**: the weekday branch always uses `nextWeekdayIso` (no “last/letzten/vergangenen”).
- The day+month regex does not allow “24.” (with the dot) and has no German month names checked.
- L99 tests `morgen` before `übermorgen`.

**Fix:**
- Handle “last/previous/letzten/vergangenen <weekday>” as the past date.
- Handle “24. Dezember / 24 Dez / 24.12.” and EN month names.
- Handle “übermorgen / day after tomorrow” before “morgen”, and “next Friday / nächsten Freitag” (the next one, not today if today is Friday).
- For past days, show that day's calendar (recap style).

**Tests:**
30. `last Wednesday` → Wed 2 Dec.
31. `24. Dezember` / `on December 24` → Thu 24 Dec.
32. `übermorgen` / `day after tomorrow` → Wed 9 Dec.
33. `what's on next Friday?` → Fri 11 Dec.

## 9. Mail quality left after compose-new-always
**Repro:**
- `what does the selection email say?` opens the ApexWear mail.
- Reply bodies are canned: “Thanks — that works on my side. Please send the final details” for a yes/no campaign question.
- Greetings “Hi T,” and “Hi Selection,”.
- Compose `ask if he can join the ApexWear call on Wednesday` to Markus writes “whether **he** can join” instead of “whether **you** can join”.
- DE subject “Der Vertrag schon unterschrieben ist”.
- “make it shorter” / “kürzer” leaves a leading space (“\n\n I wanted …”).
- `email Markus about the HydroFuel rider agreement` (compose pending) gives the recovery text.
- `send an email to Ben asking about dinner` → recipientHint “email to Ben asking” → “Who should it go to?” without saying Ben is unknown.

**Root cause:**
- `read_email` resolution doesn't match sender/subject keywords (“selection” = selection@… / Nominierungsfragebogen).
- `draftReply.ts` ~L255–270: template bodies keyed on loose regexes, and the greeting uses the local part / first token.
- `composeEmail.ts` `politeRewriteIntent` doesn't swap the third-person pronoun to “you”/“du” when the recipient is the subject.
- `subjectFromIntent` uses the raw clause.
- `parseComposeSlots` needs “to/an” for the recipient and has no “about/wegen/zu” intent.
- Refine strips a sentence without trimming.

**Fix:**
- `read_email` matches sender local part, display name and subject words.
- Reply greeting = display name from the signature or contact (“Tom”), otherwise a neutral “Hi,” / “Hallo,”. Never a domain word.
- The reply body reflects the thread: yes/no question → “Thanks Tom — I'm interested; Markus will confirm details by Friday.”
- Compose: swap pronouns for the recipient. Subject = short noun phrase (“Contract signed?” / “Vertrag unterschrieben?”). Trim whitespace after refine.
- Parse “email/mail/schreib <Name|my manager> about/wegen/zu <topic>”.
- Unknown recipient → “I don't have a contact called Ben — what's his email?” / “Ich habe keinen Kontakt namens Ben — wie lautet seine E-Mail?” Keep the draft pending and finish when an email address is given.

**Tests:**
34. `what does the selection email say?` shows the Nominierungsfragebogen.
35. Reply to ApexWear: greeting “Hi Tom,” and the body doesn't contain “send the final details”.
36. Compose to Markus “ask if he can join …” → body “whether you can join”.
37. DE subject has no full clause.
38. No leading space after shorter/kürzer.
39. `email Markus about the HydroFuel rider agreement` → card to Markus about the rider agreement.
40. `email Ben about dinner on Friday` → unknown-contact question → `ben@example.com` → card to ben@example.com.

## 10. Reminders
**Repro:**
- `remind me to call Pia tomorrow at 10` → card `when:"tomorrow"` (10:00 lost), `text` = the whole sentence.
- `remind me every Monday to send Markus my training plan` → `when:"soon"`.
- `Erinnere mich morgen um 9 an den Fragebogen` → 9 Uhr lost.

**Root cause:** `regexFallback.ts` **L915–927** sets `when` to tomorrow|soon only and `text` = raw input.

**Fix:**
- Parse date, time and recurrence (every Monday / jeden Montag / täglich / weekly).
- Strip “remind me to / erinnere mich an”.
- The card shows “Tue 8 Dec 10:00 — Call Pia” or “Every Monday 09:00 — Send Markus my training plan”, and the reply repeats it.

**Tests:**
41. The three repros produce the right `when` ISO / `recurrence` and a clean `text`, EN and DE.

## 11. Pending state swallows chips and multi-intent; conflicts ignore the day
**Repro:**
- `Track reply on the sponsor email` → `Brief me for my next meeting` gives “Still want me to track a reply?”.
- With a meeting pending, `move my training tomorrow to the afternoon and tell Markus` and `find a free slot tomorrow afternoon and draft an invite` only re-offer slots. The Scheduler+Mail split works without a pending draft.
- `any overlaps on Wednesday?` lists all 7 conflicts. `how do I fix the Wednesday clash?` repeats the list.

**Root cause:**
- `trackReply.ts` `isTrackTopicSwitch` **L99–111** lacks brief/next-meeting/reminder/inbox phrases, and `shouldContinueTrackReply` L136 continues on any text of 2+ characters.
- `meetingFlow.ts` `isMeetingTopicSwitch` / `shouldContinueMeetingFlow` don't yield to `detectMultiDelegate` or to move/“tell <person>” asks.
- `list_conflicts` args (`regexFallback.ts` L749–758) have no day filter and no “fix” mode.

**Fix:**
- Share one topic-switch detector across track, compose and meeting: any starter-chip prompt or another clear intent clears the pending state.
- Run multi-delegate before continuing a pending flow.
- Conflicts: filter by day. On “fix/resolve/lösen”, give per-conflict options (move X / keep both / decline) as chips that lead to approval cards.

**Tests:**
42. Pending track → `Brief me for my next meeting` gives `prep_next_meeting`, and the track state is cleared.
43. Pending meeting → `find a free slot tomorrow afternoon and draft an invite` gives specialists `["mail","scheduler"]`.
44. `any overlaps on Wednesday?` lists only the 4 Wednesday items.
45. `how do I fix the Wednesday clash?` gives options, not the same list.

---

## How to verify
Add a conversation-level test file, `packages/core/src/worker/iselleLive.test.ts`:
- Seed with `generateSeed({ anchor: new Date("2026-12-07T06:45:00Z"), fresh: true })`, triage the inbox like `TEMP_mockSource.ts` / `buildInbox`, and call `runAssistantTurn(..., { intentLlm: null, focus, recentTurns })`.
- Carry focus with `nextConversationState`, as in `composeConversational.test.ts`.
- Put tests 1–45 in it, plus a mocked `intentLlm` for #1–#3 that returns `general_chat`, to make sure the guards also hold on the LLM path.

**Done when:**
- All of the above pass, along with the existing suite.
- No turn in the repro list yields a `send_email` card unless a reply or compose was asked for.
- Every DE input gets a DE reply.
