# Cursor task: conversational fallback when an answer is unclear (no identical repeats)

Repo: Athlete assistant (Iselle). Target GitHub `main` **`3cc3a57c04eb0894dc1e5e149d14885b9f713019`** (`3cc3a57c`, 6 Dec 2026, 14:41 Europe/Berlin). If `main` has moved, apply on the current tip and keep anything already fixed. Languages: **English and German only**. Keep the multi-agent setup (Iselle routes; Scheduler / Mail / Briefing stay on their allowlists). Writes stay approval-gated. Do not invent facts. Do not commit secrets or `.env`. Stop for my review after tests.

The earlier “fresh compose after send” prompt is **not** on this SHA. If a bare “Write an email” after Approve still resurfaces the last sent draft, clear finished `composeDraft` on approve/reject as well — but this task is the unclear-answer loop below.

## The bug (compose, exact transcript)

```
User: Write an email
Iselle: Who should it go to, and what should it say?
User: something
Iselle: Who should it go to, and what should it say?
```

Julia expects a natural recovery, e.g. *Sorry, I didn't quite get that. Do you want to write an email? Tell me who it's for and what it's about, e.g. “email my manager asking if he booked the sponsor slot.”* — not the same canned question again.

## Why it happens on `3cc3a57c`

- After the chip, `runComposeEmail` (`packages/core/src/worker/composeEmail.ts` **L289–326**) stores a pending `composeDraft` and always returns the same EN/DE string when `!resolved || !intent`.
- `shouldContinueCompose` (**L60–70**) treats any `text.trim().length >= 2` as a slot fill when `to` or `intent` is missing. `"something"` continues the compose.
- `parseComposeSlots` (**L107–155**) only extracts “to/an …”, “my manager”, or “ask/frag …”. `"something"` yields no slots, so the handler asks the **identical** question.
- `tryComposeEmailRoute` (`packages/core/src/worker/orchestrator.ts` **L1200–1238**, pre-empt ~L1777) runs **before** conflicts / briefing / meeting routes whenever `shouldContinueCompose` is true. A topic change like “What calendar conflicts do I have?” can be swallowed and get the same who/what ask.
- `conversationState.ts` already stores `lastClarifyQuestion` / `clarifyCount` (**L109–133, L179–180**) but the compose copy never uses them to vary the line. There is no compose **cancel**.

## Fix

Prefer **deterministic local detection**. You may use the existing `intentLlm` only to polish wording if that already fits the architecture (`writeFinalReply`-style); always have a deterministic EN/DE fallback. Do not call Gemini to *decide* whether the input is unclear, to invent recipients, or to send mail.

### Compose (`composeEmail.ts` / `tryComposeEmailRoute` / `conversationState.ts`)

1. **Unclear fill** (pending compose, utterance has no resolvable recipient and no usable intent — `"something"`, `"asdf qwerty"`, `"idk"`): do **not** repeat “Who should it go to, and what should it say?” (or the DE original). Acknowledge it was unclear, confirm she still wants to write an email, ask who + what, give **one example**, and offer an exit. EN shape (wording may vary slightly, all four beats required):

   > Sorry, I didn't quite get that. Do you want to write an email? Tell me who it's for and what it's about, e.g. “email my manager asking if he booked the sponsor slot.” Or say cancel.

   DE equivalent, e.g. *Sorry, das habe ich nicht verstanden. Möchtest du eine E-Mail schreiben? Sag mir an wen und worum es gehen soll, z. B. „Schreib eine E-Mail an meinen Manager und frag, ob er den Sponsor-Termin schon gebucht hat.“ Oder sag abbrechen.*

2. **Never emit the same assistant question twice in a row** (normalize whitespace/punctuation). If the next line would be identical to `lastClarifyQuestion` / the previous assistant text, switch to the recovery wording (or a third variant on a further retry). Use the existing `lastClarifyQuestion` field.

3. **Partial answers:** only recipient (“to my manager” / “an meinen Manager” / a known contact or email) → ask **only** for content. Only intent (“ask if he booked the sponsor slot”) → ask **only** for who. Don’t re-ask a slot you already have. Keep the pending `composeDraft`.

4. **Cancel:** `cancel`, `never mind`, `forget it`, `abbrechen`, `lass mal`, `doch nicht` (and close variants) while compose is pending → clear `composeDraft`, short confirmation (“Okay, cancelled.” / “Okay, abgebrochen.”), no `send_email` card.

5. **Topic switch:** if the utterance is clearly a *different* intent (`list_conflicts`, meeting flow, daily briefing, track_reply, draft_reply to a thread, next-meeting brief), **drop** `composeDraft` and handle that request. Do not let `shouldContinueCompose` steal “What calendar conflicts do I have?”. A bare “Write an email” with no slots still starts (or restarts) compose and asks who+what once.

6. One-shot “send email to my manager, ask if he arranged an appointment with the sponsor” and unsent-draft refinements stay as they are. Approval cards unchanged. Mail still owns `compose_email`.

### General (Scheduler / Mail / Briefing)

Same recovery pattern whenever a **pending** question is open (`pendingClarification`, meeting-flow slot, compose, track-reply confirm) and the reply is unrecognised: don’t repeat the identical canned line; acknowledge; briefly restate what’s pending; give an example or the missing slot; offer cancel. If the user clearly changes topic, clear that pending state and route the new request. If nothing is pending and the input is unrecognised, one short “I didn’t catch that — I can help with calendar, mail, or a briefing. What do you need?” (DE equivalent) — not a second copy of a previous help blurb, and not `What would you like to do?.`.

## Tests

Use `runAssistantTurnSync` / `nextConversationState` like `hackathonPrep.test.ts`. Europe/Berlin. EN and DE. Stub `intentLlm` so the path stays deterministic.

| # | Turns | Expected |
|---|---|---|
| 1 | “Write an email”, then **“something”** | First turn: who+what ask (current first-line is fine). Second: **not** that same sentence. Mentions it didn’t understand, that she can still write an email, an example (manager / sponsor slot), and cancel/abbrechen. `composeDraft` still pending. No `send_email` card. |
| 2 | Same, then **“asdf qwerty”** (or DE **“irgendwas”** after “E-Mail schreiben”) | Same recovery rules; question text ≠ the immediately previous assistant line (normalize). DE uses the DE recovery + example. |
| 3 | After the first who+what ask, **“What calendar conflicts do I have?”** | `list_conflicts`, `composeDraft` cleared. Not a compose ask. |
| 4 | After the first ask, **“cancel”** / **“never mind”** / **“abbrechen”** | Compose cleared. Short confirmation. No card. A later “Write an email” starts fresh. |
| 5 | After the first ask, **“to my manager”** / **“an meinen Manager”** | Asks **only** what it should say (not the full who+what). Then “ask if he booked the sponsor slot” produces the Markus/Ava `send_email` card. |
| 5b | After the first ask, only **“ask if he booked the sponsor slot”** | Asks **only** who. Then “my manager” produces the same card. |
| 6 | Existing one-shot manager compose, unsent “make it shorter”, and (if still needed) bare chip after a send must not regress. | Still green. |

Run `npm test`. Stop for my review.
