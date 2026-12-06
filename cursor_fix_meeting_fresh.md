# Cursor task: meeting flow must start fresh (chip, topic switch, after book/cancel)

Repo: Athlete assistant (Iselle). Target GitHub `main` **`3cc3a57c04eb0894dc1e5e149d14885b9f713019`** (`3cc3a57c`, 6 Dec 2026, 14:41 Europe/Berlin). If `main` has moved, apply on the current tip. Languages: **English and German only**. Keep the Scheduler owning the meeting flow. Writes stay approval-gated (`create_event` card). Do not invent facts. Do not commit secrets or `.env`.

This can be landed **together with** the conversational-fallback prompt (`cursor_conversational_fallback.md`) and the compose-fresh clear-on-send fix. Share one “pending state reset” path (meetingDraft / composeDraft / pendingClarification) on approve, reject, cancel, and topic switch, rather than three one-off patches.

Stop for my review after tests.

## The bug (exact transcript)

Julia tapped the suggestion **“Set a meeting”** / “Set up a meeting” and got:

```
User: Set a meeting with my manager Tuesday afternoon
Iselle: Great, Tue 8 Dec you're free at 10:15, 11:00, 12:00, 12:45. Which time works?
```

She expected a **new** meeting to start from the beginning (who / when), like “Write an email”. She also believes leftover state from an unfinished booking was reused. Afternoon must not return morning slots.

## What the chip actually sends

On `3cc3a57c`, `packages/ui/src/components/AssistantChat.tsx` `STARTERS` **L47–49**:

- Label: **Set a meeting**
- Hint: Propose a slot with my manager
- **Prompt (this is what the chip submits):** `Set a meeting with my manager Tuesday afternoon`

So the chip is **not** a bare “set up a meeting”. It is a canned, fully prefilled sentence (manager + Tuesday + afternoon). That is why the user-visible turn is that long prompt. **Change the chip** so label/prompt are a bare start: EN **Set a meeting** / **Set a meeting**; DE **Termin vereinbaren** / **Termin vereinbaren**. Hint can stay short, e.g. “Pick who and when”. A typist who *does* write the old full sentence should still be honoured (manager + Tuesday + **afternoon**).

## Root causes on `3cc3a57c`

1. **Unfinished `meetingDraft` is reused.** `runMeetingFlow` (`packages/core/src/worker/meetingFlow.ts`) only starts from `emptyDraft()` + `extractFromUtterance` when there is no draft or `status` is `"cancelled"` / `"confirmed"` (the `if` at ~L1432). If `status` is `"collecting"` or `"summary"`, the new utterance is treated as an **answer to the current step**. `tryMeetingFlowRoute` (`packages/core/src/worker/orchestrator.ts`, ~L1522) calls `shouldContinueMeetingFlow` first and, when it is true, passes the **existing** draft into `runMeetingFlow`. `shouldContinueMeetingFlow` (end of `meetingFlow.ts`) returns true for almost any text while collecting/summary; the “new topic” exception is a narrow regex (`what's on`, `recap`, `draft an email`, `remind me`, …). **“Write an email”**, **“What calendar conflicts do I have?”**, and a new **“Set a meeting …”** are not clearly excluded — and a new booking intent is explicitly *kept* in the flow (`!isMeetingBookingIntent` is required to leave). So a second “Set a meeting” mid-draft continues the old one instead of starting over.

2. **State is not cleared on topic switch, approve, or reject.** `nextConversationState` (`packages/core/src/worker/conversationState.ts` **L138–143, L182**) keeps `prev.meetingDraft` unless the turn sets `meetingDraft: null`. Cancel already returns `meetingDraft: null` (`isMeetingFlowCancel` / `runMeetingFlow`). Confirm sets `status: "confirmed"` (`confirmCreate`) but does not null the draft. `AssistantChat.tsx` `onApprove` (~L804–858) updates `lastCreatedEvent` for calendar cards and **does not** clear `meetingDraft`. `onReject` (~L860–874) also leaves it. If the user switches topic and the new handler does not set `meetingDraft: null`, the unfinished draft is still in focus for the next chip.

3. **“Afternoon” is ignored on a fresh start — this alone explains 10:15–12:45.** `extractFromUtterance` still does not read daypart. `parseSlotConstraint` (`meetingFlow.ts`, afternoon = 12:00–18:00, morning = 08:00–12:00, evening = 18:00–21:00, plus DE Vormittag/Nachmittag/Abend) is used only when already on the **time** step. `advance()` calls `askTime(draft)` with **no** constraint. `findFreeSlots` / `partWindows` (`packages/core/src/worker/scheduleMeeting.ts` ~L361–511) then use the full day (08:00–21:00). The first four free starts can be `10:15, 11:00, 12:00, 12:45`. The reply text is the default askTime lead (`Great, ${day} you're free at ${slots}. Which time works?`) — not a “nothing left in that window” fallback. So this transcript can happen even with **no** leftover draft, purely because the canned chip says “afternoon” and the extractor drops it. (If a leftover `offeredSlots` list is also still on the draft, that can be re-shown too.)

## Fix

1. **Chip / bare start.** Replace the canned STARTERS prompt with **Set a meeting** / **Termin vereinbaren**. Click or typist bare phrase → **always** `emptyDraft()`, clear previous `offeredSlots`, ask who (then day / daypart). Do not jump to “free at 10:15…”. DE: “Mit wem?” / “Für welchen Tag?” as today.

2. **Fresh on a new booking request.** If the utterance is a *new* meeting request (chip/bare phrase, or “set a meeting with …”, “Termin vereinbaren”, “set up a meeting”) while an old collecting/summary draft exists, **start over** (`runMeetingFlow(text, ctx, null)`). Do not treat that sentence as a mid-flow answer. Refinements (**“make it 30 min”**, **“later”**, **“other time”**, daypart-only, confirm-step edits) apply **only** to an open **unbooked** draft.

3. **Clear pending meeting state** when: the user **cancels** (`isMeetingFlowCancel`); they **Approve** or **Reject** a `create_event` card (`onApprove` / `onReject`); they **clearly change topic** (compose, conflicts, briefing, track-reply, etc.). Set `meetingDraft: null` in the result and in `nextConversationState`. After a booking or a decline, the next “Set a meeting” starts from the beginning — same rule as compose-fresh for `composeDraft`.

4. **Honour dayparts.** On a typed “Tuesday afternoon” / “Dienstag Nachmittag”, extract and persist daypart; pass it into `askTime` / `findFreeSlots`. Offered starts must fall in the window (afternoon 12:00–18:00, morning 08:00–12:00, evening 18:00–21:00). If nothing is free in that window, say so honestly (existing “Nothing left in that window” / DE) — **do not** silently fill with morning slots. Keep the default 30 min unless she asks otherwise.

Share reset logic with compose-fresh / conversational fallback if those land in the same PR.

## Tests

Use `runMeetingFlow` / `runAssistantTurnSync` + `nextConversationState`. Europe/Berlin. Seed or fake a Tuesday 8 Dec 2026 calendar as needed. EN and DE.

| # | Turns | Expected |
|---|---|---|
| 1 | Tap chip / typist **“Set a meeting”** or **“Termin vereinbaren”** (empty focus). | Prompt is the bare phrase, not “Set a meeting with my manager Tuesday afternoon”. Asks who (and/or day) — **not** `Great, Tue 8 Dec you're free at 10:15, 11:00, 12:00, 12:45.` |
| 2 | **Exact old sentence:** “Set a meeting with my manager Tuesday afternoon” (and DE with Nachmittag) on empty focus. | Fresh draft, attendee = manager (Markus). Date = that Tuesday. **All** offered starts are in the afternoon window (≥ 12:00 and < 18:00), or an honest “nothing free in that window” line — never 10:15 / 11:00 mixed in as if afternoon was ignored. |
| 3 | Start a meeting (leave it at the time step with some `offeredSlots`), then **“Write an email”** or **“What calendar conflicts do I have?”**, then **“Set a meeting”**. | Topic switch clears `meetingDraft`. Compose/conflicts run. The later “Set a meeting” starts from the beginning (who/when), **not** the previous slot list. |
| 4 | Complete a booking (confirm + approve `create_event`), then **“Set a meeting”**. Same after **Reject** or **cancel** / **abbrechen**. | `meetingDraft` is null after approve/reject/cancel. Next request starts from the beginning. |
| 5 | Open unbooked draft at time/summary: **“make it 30 min”** / **“later”** / **“other time”**. | Still a refine of **that** draft. After cancel, those phrases do not resume it. |
| 6 | “Tuesday morning” / “Dienstag Vormittag” vs “evening” / “Abend”. | Slots stay inside the matching window, or an honest empty-window reply. |

Existing meeting-flow tests (`meetingFlow.chips.test.ts`, confirm-step edits, Other time disjoint lists) stay green.

Run `npm test`. Stop for my review.
