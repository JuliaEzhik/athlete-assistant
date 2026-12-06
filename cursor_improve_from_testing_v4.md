# Cursor prompt — Iselle v4: let Gemini understand, let code validate

You are working in the `athlete-assistant` repo (npm workspaces, `@chief/core` + `ui`, vitest).
**Goal:** stop the regex-patch treadmill. Four rounds of live testing show the same pattern. Each round fixes the phrasings we reported, but new phrasings fail at the same rate: the unseen v4 probe set scores **20 ok / 4 weak / 34 broken of 58**, even though `paraphraseHoldout.test.ts` is green.

The fix is architectural:
- **Gemini does understanding** (intent plus structured slots).
- **Deterministic code only validates and resolves.**
- **Rules become a fast-path for exact, high-confidence cases and the offline fallback.**

Keep:
- the manager → specialists structure (iselle → scheduler / mail / briefing);
- approval cards for every write;
- EN/DE only;
- the offline demo path working with `intentLlm = null`.

---

## 0. Evidence (from the v4 test run)

- **Gemini is not even asked on half of the failures.** With a recording IntentLlm in the real orchestrator, 86 turns fail (weak or broken) across 312 test turns. `route()` is consulted on 41 of them. The other **45 are decided by pre-emptions before the LLM**:

  | Pre-emption | Failing turns decided before the LLM |
  |---|---|
  | `tryComposeEmailRoute` | **21** |
  | `tryMeetingFlowRoute` continuation | 9 |
  | `tryPendingRoute` | 11 |
  | conflicts | 2 |
  | calendar follow-up | 1 |
  | slot-after-plan | 1 |

  Overall, only 54% of all turns ever reach Gemini.
- **Predicted Gemini outcome**, using the current router prompt and function declarations: about **54 of 86 failures fixed** (63%), 20 partial, and 12 not fixable by routing (schema gaps or deterministic bugs). This is a prediction; confirm it with recorded runs (section 6).
- **Most damaging live bugs now:**
  - "meeting with **Anna** on Friday" invites **Ava herself**.
  - "sag das Training am Freitag ab" cancels **Wednesday's** training.
  - "move it to 16:30" after a rename produces a **send_email** card.
  - A pending compose draft answers "wann ist mein nächstes Meeting?" with "Ich habe keine Adresse für Move".

---

## 1. Target architecture (per turn)

```
user text + history + focus state
   │
   ├─ (A) Fast-path rules — ONLY exact high-confidence forms
   │      chips/ordinals while a list is on screen ("the second one", "die zweite", "08:45"),
   │      confirm/cancel words while a card/summary is open, bare greetings/thanks/emoji,
   │      "/commands". Each rule returns {tool,args,confidence:1}. Nothing else.
   │
   ├─ (B) Understand — Gemini function call `understand_turn` (one call)
   │      → { intent, continuation, slots, confidence, language }  (schema below)
   │      offline / error / timeout(2.5s) → (B') regex extractor producing the SAME shape
   │
   ├─ (C) Resolve + validate — deterministic, pure, unit-tested
   │      resolvePerson, resolveEventRef (future-only, Berlin TZ), resolveEmailRef,
   │      resolveTemporal (extractTemporalSlots as validator, not as parser), zod
   │
   ├─ (D) Decide
   │      confidence ≥ 0.75 and all required slots resolved uniquely → specialist tool
   │      0.45–0.75 or ambiguous resolution → clarify: best guess + 2–3 real options
   │      < 0.45 → clarify with top-3 intents as chips (never a generic help menu)
   │
   └─ (E) Specialist handler → text + approval cards (unchanged)
          optional writeReply polish (keep canned fallback)
```

**The key change:** the pre-emption ladder at the top of `orchestrateAssistantTurn` (orchestrator.ts ≈L2085–2247) becomes (A) only.

- `tryComposeEmailRoute`, `tryMeetingFlowRoute`, `tryPendingRoute`, `tryCalendarFollowUpRoute` and `tryListConflictsRoute` stop deciding *whether* the turn belongs to them.
- That decision becomes `understand_turn.continuation` (see below).
- These functions remain the **executors** once the intent is known.

### 1.1 `understand_turn` schema (Gemini function declaration + zod)

```ts
understand_turn({
  intent: "briefing" | "recap" | "free_time" | "availability_check" | "book_meeting" |
          "edit_event" | "cancel_event" | "move_event" | "rename_event" |
          "compose_email" | "reply_email" | "refine_draft" | "read_email" | "search_email" |
          "prioritize_emails" | "next_meeting" | "conflicts" | "set_reminder" |
          "list_reminders" | "cancel_reminder" | "track_reply" | "smalltalk" | "unclear",
  // NEW: does this turn answer the open state, or start something new?
  continuation: "answers_open_question" | "refines_open_draft" | "new_request",
  confidence: number,            // 0..1, model self-estimate
  language: "en" | "de",
  slots: {
    person?: { name: string; role?: "manager"|"physio"|"coach"|"sponsor"|"federation"|"other" }[],
    date?: string,               // YYYY-MM-DD (Europe/Berlin) — model resolves from the date table
    time?: string,               // HH:MM
    time_window?: { start: string; end: string },   // "zwischen 14 und 17 Uhr"
    daypart?: "morning"|"afternoon"|"evening",
    duration_minutes?: number,
    range?: "day"|"week"|"weekend"|"next_week",
    event_ref?: { title_hint?: string; date?: string; ordinal?: number; pronoun?: boolean },
    email_ref?: { from_hint?: string; topic_hint?: string; ordinal?: number; pronoun?: boolean },
    body_points?: string[],      // what the email/reply must say, in the user's words
    subject_hint?: string,
    reply_language?: "en"|"de",
    tone?: "shorter"|"longer"|"warmer"|"more_formal"|"less_formal",
    title?: string,              // meeting/event/reminder title
    new_title?: string,
    reminder_text?: string,      // clean imperative: "Pack my bag"
    when?: string,               // ISO local or RRULE for reminders
    multi?: Array<{ intent: string; slots: object }>   // two jobs in one message
  }
})
```

Notes:
- Use **arrays and objects natively**. Fix the Firebase adapter, which today flattens every non-number param to `Schema.string` (`packages/ui/src/services/firebaseAiIntentLlm.ts` `jsonSchemaToFirebaseSchema`). That flattening already breaks `ask_clarification.options`, which zod requires as `array(min 2, max 3)`. Support `type: "array"` (with `items`), `"object"`, `"boolean"` and `"integer"` recursively.
- Keep the existing 21 domain tools as **executors**. Map `understand_turn` to a tool in one pure function, `planFromUnderstanding()`, in `packages/core/src/worker/tools/planFromUnderstanding.ts`. Unit-test it.
- Add the missing executor args:
  - `cancel: boolean` on `move_meeting`/`edit_event`, or a separate `cancel_event` tool;
  - `titleHint` and `date` on `edit_event`;
  - `partOfDay` on `list_conflicts` and `daily_briefing`;
  - `language`, `tone` and `bodyPoints` on `compose_email`/`draft_reply`;
  - `timeWindow` on `find_free_slots`/`check_attendee_availability`.

### 1.2 Deterministic resolve/validate layer (code owns truth)

Everything Gemini returns is a **hint**. Code verifies it against data:

| Resolver | Rules (all pure, unit-tested) |
|---|---|
| `resolvePerson` (`tools/resolvePerson.ts`) | Exact name/alias, then initial+last, then email local part. **Never return the user's own addresses** (`profile.email`, `demoIdentity`) as a candidate for "with X / to X". Ambiguous results go to **clarify**, never `candidates[0]`. |
| `resolveEventRef` (new, extract from handlers `scoreEventsByHint` ≈L284) | **Future-only by default** (start ≥ now − 15 min), unless the user says past words (gestern/yesterday/last). Weekday or date in the ref is a hard filter: "Training am Freitag" must never match Wednesday. Pronoun ("it/es/den") → `focus.lastTouchedEventId`, which must be updated on every **proposed** move/rename/cancel card, not only on approved creates. DE↔EN title aliases (Medizincheck ↔ medical check, Gespräch ↔ call). Ties → clarify with future options only. |
| `resolveTemporal` (`tools/extractTemporalSlots.ts`) | Validate the model's `date` against the date table. On mismatch with a regex reading of an explicit weekday/date, prefer the explicit token. All formatting via `localPartsInTz(…, "Europe/Berlin")`. **Never read HH:MM from a `…Z` string.** **Never default `now` to `new Date()`**: make `now` a required parameter in every exported function (`briefingDateFromText`, `wantsDailyBriefing`, `parseBriefingDateArg`, `resolveRecapArgs`, …) so the compiler finds the missing call sites. |
| `resolveEmailRef` | Topic/sender hint ranked over subject, sender display, sender local part and DE/EN synonyms (Nominierung ↔ selection/nomination, Verband ↔ federation). Prefer `needs_you` threads. |
| Compose builder (`composeEmail.ts`) | Builds the **subject and body from `body_points`**, never from regex fragments. Subject = ≤6 words summarising the points, with no trailing preposition and no "?" unless the point is a question. DE grammar comes from templates per point type (statement / question / request), not from string surgery on the user sentence. |

### 1.3 Rules: fast-path and offline only

- Move every phrase list that currently *decides intent* (`wantsComposeEmail`, `isOtherDomainIntent`, `wantsDailyBriefing`, `isMeetingBookingIntent`, the confirm/skip lexicons, …) behind a single `regexUnderstand(text, focus, now): Understanding` that returns the **same shape** as `understand_turn`, with `confidence ≤ 0.7` unless it is an exact fast-path form.
- Online: run `regexUnderstand` in parallel with Gemini. Use it only if Gemini fails or times out, or if regex returns `confidence = 1` (exact chips, confirm words, greetings).
- Offline (demo, `intentLlm = null`): `regexUnderstand` is the understanding. It must still go through (C) and (D), so all resolver fixes help the offline demo too.

### 1.4 Continuation, not stickiness

Pending state (compose draft, meeting draft, pending clarification, track reply) is **context for the model**. It must not trap the turn.

- Put the open state in the prompt as a short `## Open state` block, for example: "Compose draft to Markus, missing: body" or "Meeting draft: slot chosen 08:00, asking: title".
- If `continuation === "new_request"`, **park** the open state (`parkedMeetingDraft` already exists; add `parkedComposeDraft` and `parkedPending`) and run the new intent. Offer a "Back to the draft" chip.
- Offline rule for the same thing: a turn that contains its own verb plus object (a question word, a new person or event, "?") is `new_request`. Only short answers (≤3 words, chips, names, times, yes/no/skip) continue the open state.

### 1.5 Confidence → clarify

Use `ask_clarification` with:
- `best_guess` = the top resolution;
- 2–3 options built **only from real resolved candidates** (future events, needs-you emails, known contacts, concrete dates);
- the question in the user's language.

Never ask twice in a row for the same request. On the second turn, act on the best guess and state the assumption.

---

## 2. Router prompt changes (`packages/core/src/worker/llmTurn.ts` `buildIselleSystemPrompt`)

1. Fix the persona. It says "Julia's personal chief-of-staff", but the user is the athlete in `profile` (Ava in the demo). Use `profile.name`. Remove the reference to the non-existent `meeting_draft` tool.
2. Add `## Open state` (see 1.4) and `## Upcoming events (next 14 days)` with **ids, Berlin local times and titles, future only**. Keep the existing date table.
3. Replace the long keyword bullets with the **slot contract**:
   - "Always fill `slots`. Put what the email must say into `body_points` in the user's words."
   - "Put a reminder's action into `reminder_text` as a clean imperative."
   - "`event_ref.pronoun = true` for it/es/den/das."
4. Add **few-shot examples from the failures, in EN and DE.** Keep them in `packages/core/src/worker/fewShots.ts` as data, at most 24, with the language balanced. Each example is `user → understand_turn(...)` JSON. Start with:
   - "drop Pia a line that I'm running 5 minutes late" → compose_email, person Pia, body_points ["I'm running 5 minutes late"]
   - "Sag Markus Bescheid, dass ich morgen später komme" → compose_email, Markus, de, body_points ["ich komme morgen später"]
   - "Frag Pia, ob Donnerstag 9 Uhr auch geht" → compose_email, Pia, de, body_points ["Geht Donnerstag 9 Uhr auch?"]
   - "grab 45 minutes with Markus on thursday morning" → book_meeting, Markus, date Thu, daypart morning, 45
   - "Mach mir einen Termin mit Anna am Freitag, eine Stunde" → book_meeting, Anna, Fri, 60
   - "sag das Training am Freitag ab" → cancel_event, event_ref {title_hint "Training", date Fri}
   - "Leg den Medizincheck auf Freitag 14 Uhr" → move_event, event_ref {title_hint "medical check"}, date Fri, time 14:00
   - "move it to 16:30" (after a rename card) → move_event, event_ref {pronoun true}, time 16:30
   - "drop the physio session on wednesday" → cancel_event
   - "don't let me forget to book the train tomorrow at 18:00" → set_reminder, reminder_text "Book the train"
   - "ping me tomorrow at 7 to pack my bag" → set_reminder, reminder_text "Pack my bag"
   - "respond to Markus' priorities mail: all good" → reply_email, email_ref {from_hint Markus, topic_hint priorities}, body_points ["all good"]
   - "Antworte auf die Nominierungs-Mail" → reply_email, topic_hint "Nominierung"
   - "auf Deutsch bitte" (open draft) → refine_draft, reply_language de
   - "add that I'd prefer Tuesday" (open draft) → refine_draft, body_points ["I'd prefer Tuesday"]
   - "Wann hätte ich am Freitag eine Stunde Luft?" → free_time, Fri, 60
   - "Kannst du bitte schauen, ob ich am Donnerstag zwischen 14 und 17 Uhr Zeit habe, und falls ja, ein Treffen mit Anna vorschlagen" → multi [availability_check {time_window 14–17}, book_meeting Anna]
   - "anything I missed today?" (19:00) → recap, date today
   - "how did today go?" → recap today
   - "Kannst du mir sagen, wann mein nächstes Meeting ist?" while a compose draft is open → next_meeting, continuation new_request
   - "which emails have deadlines this week?" → search_email / recap focus deadlines, range week
   - "super, merci" / "nope that's all" → smalltalk
5. Retire `fewShotFromIntentLog(8)` as the *only* source. Keep it, but merge it after the curated shots and dedupe.

---

## 3. Concrete bugs, ranked by demo impact (fix these even before the refactor)

1. **Demo-path card subject.** "ask if he can join the ApexWear call on Wednesday" produces the subject **"Join the ApexWear call on?"**. `composeEmail.ts` `subjectFromIntent` (≈L834) eats the weekday. Also: "'re a yes for the", "Reviewed the ApexWear offer, I'm", and "Vertrag gelesen?" for a statement.
2. **Wrong attendee (writes to self).** In `meetingFlow.ts` ≈L547, the `with|mit` capture takes two words ("anna am", "anna on"). In the local `resolvePerson` wrapper ≈L335, `candidates[0]` is taken silently. Fix both:
   - The stop-word list must include am/on/at/um/für/for/next/nächsten/weekdays. Try the one-word name first.
   - Ambiguous → clarify.
   - Exclude the user's own addresses from candidates.
3. **Wrong-event cancel.** "sag das Training am Freitag ab" after a DE move clarification cancels **Wed** Training block 16.
   - `tryPendingRoute` / `resolvePendingClarification` must not resolve a turn that is itself a full request (verb plus object plus a date that doesn't match any option). Treat it as `new_request`.
   - The weekday in the ref is a hard filter.
4. **"move it to 16:30" after a rename produces a send_email card.** Pronoun resolution must use `lastTouchedEventId`, which is set when the rename card is **proposed**.
5. **Sticky compose.** In `isOtherDomainIntent` (`composeEmail.ts` ≈L180), next-meeting, briefing, free-time and reminder questions and any "?" question are missing. Better: implement 1.4.
6. **Compose recipient from "to + verb/article".** `parseComposeSlots` (≈L537) creates recipients "Move", "Reschedule", "Afternoon" and "Invite". "to" followed by a verb or by "the" is never a recipient. Recipients must resolve via `resolvePerson`, else ask.
7. **Wall clock in briefings.** orchestrator.ts ≈L2010–2019 and ≈L2638–2647 call `wantsDailyBriefing(lower)` and `briefingDateFromText(lower)` **without `now`**, so "anything left tonight?" shows the real date. Make `now` required.
8. **"missed today" → yesterday.** `regexFallback.ts` `resolveRecapArgs` (≈L1041) has no today/heute branch.
9. **Meeting summary confirm.** "looks good", "sounds good", "ja, so passt das", "yes, book it" and "perfekt, so" at the summary step must confirm. Today they are in the agenda-skip lexicon (≈L1556/L1576), not the confirm lexicon (≈L237).
10. **Open meeting draft hijacks new questions.** "Bin ich Mittwochvormittag frei?" / "is Thursday at 4pm open?" after a draft started reply "Nothing left in that window — later today" (EN in DE). Handle via 1.4.
11. **DE move options include past events and miss the target.** "Verschieb das ApexWear-Gespräch auf Donnerstag um 10": Gespräch ↔ call alias; options future-only.
12. **Reminder text.** "Morrow pack my bag", "Am: call the federation", "Um Wochenplanung". Strip time phrases and leading prepositions (to/an/um/die/den). "don't let me forget …" must be set_reminder, not the meeting flow.
13. **Reply body ignores the content.** "reply … and say I'll be there", "…: all good": `draftReply.ts` must take body points. The greeting uses the sender's first name ("Hi Pia", not "Hi Physio").
14. **Refine.** "add that …", "auf Deutsch bitte", "less formal" (on the open draft, not a random thread), "kürzer" (DE reply, actually shorten), "warmer" (change more than the sign-off).
15. **Languages.** EN dates inside DE replies ("Thu 10 Dec bist du frei", "Fri 11 Dec" in the DE summary): use the DE date formatter everywhere when lang = de.
16. **Time window.** "zwischen 14 und 17 Uhr" answers "17:00 ist frei". The end bound is exclusive; list the free slots in the window.
17. **Smaller issues:**
    - "nächsten Dienstag" on a Monday resolves to tomorrow. Pick 15 Dec, or ask with both options.
    - "with Pia" during slot pick: "Did you mean 08:00, the last one (09:30)?"
    - C10.4: "just me, block 1 hour …" now asks for agenda. Skip agenda for self-blocks.
    - C14.1: the ApexWear reply should pick the needs-you thread.

---

## 4. Code locations (where to change)

| Change | Where |
|---|---|
| Pre-emption ladder → fast-path only + understanding call | `packages/core/src/worker/orchestrator.ts` `orchestrateAssistantTurn` (≈L2085–2270) |
| New `understand_turn` decl + zod + `planFromUnderstanding` | `packages/core/src/worker/tools/registry.ts`, `tools/zodSchemas.ts`, new `tools/planFromUnderstanding.ts` |
| Offline twin `regexUnderstand` | new `tools/regexUnderstand.ts`; reuse `regexFallback.ts`, `extractTemporalSlots.ts`, `composeEmail.ts` predicates |
| Resolvers | `tools/resolvePerson.ts`, new `tools/resolveEventRef.ts` (from `handlers.ts` `scoreEventsByHint`), new `tools/resolveEmailRef.ts` |
| Required `now` | `tools/regexFallback.ts`, `tools/briefingFollowUp.ts`, `tools/extractTemporalSlots.ts` (remove `= new Date()` defaults) |
| Prompt | `packages/core/src/worker/llmTurn.ts` `buildIselleSystemPrompt`, new `fewShots.ts` |
| Adapter schema | `packages/ui/src/services/firebaseAiIntentLlm.ts` `jsonSchemaToFirebaseSchema` (arrays, objects, booleans) |
| Open state / parking | `conversationState.ts` (`parkedComposeDraft`, `parkedPending`, `lastTouchedEventId`), `AssistantChat.tsx` "Back to …" chip |

---

## 5. Latency, cost and offline: honest tradeoffs

- **Latency.** Today an online turn already makes up to two model calls (route + writeReply). The router prompt is about 13 k characters plus 21 tool declarations, so roughly 5–6 k input tokens per route call. Expect about 0.6–1.5 s per gemini-2.0-flash function call (estimate, not measured here).
  - Recommendation: a single `understand_turn` call with a **2.5 s timeout** that falls back to `regexUnderstand`.
  - Skip `writeReply` for card turns and short replies (canned text is fine there).
  - Show the "typing" state immediately.
- **Cost.** At flash pricing this is fractions of a cent per turn, roughly ≤ $0.002 with two calls. Negligible for a demo; check current pricing and model availability (2.0-flash is older; 2.5-flash is a drop-in candidate) before production.
- **Offline.** The demo can still run with `intentLlm = null`. Because (C) and (D) are shared, every resolver fix (attendee, past events, wall clock, subjects, sticky state) improves offline too. Offline understanding will stay weaker on paraphrases; that is expected and acceptable.
- **Determinism.** Model output varies. Mitigations:
  - temperature 0;
  - zod validation;
  - resolvers as the source of truth;
  - recorded responses in CI.
- **Safety is unchanged.** The model never executes. Every write is still an approval card built by code from resolved ids.

---

## 6. Tests (CI stays deterministic)

1. **Recorded-Gemini replay.** Add `packages/core/src/worker/testing/recordedIntentLlm.ts`.
   - It implements `IntentLlm` by hashing (systemPrompt-without-volatile-lines, history, userText, tool decls) and returning a stored JSON response from `__recordings__/`.
   - It has a `RECORD=1` mode that calls the real API with `GEMINI_API_KEY` from env (never logged) and writes the recordings.
   - CI runs replay only. A missing recording fails the test with a "re-record" hint.
2. **Held-out paraphrase set** `paraphraseHeldout.v4.test.ts`:
   - ≥ 120 EN/DE utterances **written by someone other than the person fixing the rules**, including the 58 v4 probes (G01–G16) and the failing F/C turns listed above;
   - expected = `{intent, key slots, resolved ids}`, not reply text;
   - run twice: (a) recorded-Gemini, (b) offline `regexUnderstand`;
   - gates: recorded-Gemini ≥ 90% intent and ≥ 85% slot accuracy; offline must not regress against a committed baseline;
   - **Do not tune rules on this file.** Rotate in a fresh batch each round.
3. **Resolver unit tests:**
   - future-only events;
   - a weekday filter (Training Fri ≠ Wed);
   - pronoun after a proposed rename;
   - Anna ≠ Ava and the user's own address excluded;
   - "to move/to reschedule/to the afternoon" is not a recipient;
   - `now` required, checked with a frozen clock at 19:00 and "tonight".
4. **Sticky-state tests:**
   - open compose + "wann ist mein nächstes Meeting?" → next_meeting, draft parked;
   - open pending + full new cancel request → new request;
   - open meeting draft + "is Thursday at 4pm open?" → availability.
5. **Demo script test.** Keep the 08:00 demo conversation as an e2e test and add an assertion that the compose card subject contains "Wednesday".
6. **Adapter schema test.** `jsonSchemaToFirebaseSchema(ask_clarification)` yields an array of objects for `options`.

---

## 7. Order of work (keep the demo safe)

1. Hotfixes 1, 2, 3, 4, 5, 7, 9 from section 3, plus their tests. These are small, rule-side changes, safe for the demo.
2. Resolver layer and required `now` (section 1.2).
3. `understand_turn` + `regexUnderstand` + `planFromUnderstanding`, behind the flag `ISELLE_UNDERSTAND_V2`. Offline uses the same path.
4. Collapse the pre-emption ladder to the fast-path (section 1, A) when the flag is on. Run the held-out set with recordings, compare, then flip the default.
5. Prompt few-shots and the adapter schema fix.

Do not remove the old route functions until the held-out set is green with both recorded-Gemini and offline.
