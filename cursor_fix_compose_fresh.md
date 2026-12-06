# Cursor task: “Write an email” must start a fresh compose after a send

Repo: Athlete assistant (Iselle). Target GitHub `main` **`3cc3a57c04eb0894dc1e5e149d14885b9f713019`** (`3cc3a57c`, 6 Dec 2026, 14:41 Europe/Berlin — “Ship Iselle confirm-step edits, next-meeting brief, track/compose mail, and mobile conflict UI.”). Languages: **English and German only**. Do not invent facts. Do not commit secrets or `.env`. Keep the Mail agent owning `compose_email`. Stop for my review after tests.

## The bug

After Julia sends an email via the `send_email` card/form, clicking the empty-chat chip **Write an email** (prompt `Write an email`) / typist **“send an email”** / **“E-Mail schreiben”** again shows the **last sent draft** instead of starting a new compose. It should ask **“Who should it go to, and what should it say?”** (DE: **“An wen soll die Mail, und was soll drinstehen?”**) unless the new prompt already has a recipient **and** content.

## Root cause (on `3cc3a57c`)

Three places reuse a finished compose. Together they re-present the last body.

1. **`composeDraft` is never cleared after Approve/Send or Reject.**
   - `packages/ui/src/components/AssistantChat.tsx` `onApprove` (~L804–858) runs the approval gate and, for calendar cards only, updates `lastCreatedEvent`. A `send_email` approval does **not** set `composeDraft: null` on conversation state.
   - `onReject` (~L860–874) also leaves `composeDraft` in place.
   - `nextConversationState` in `packages/core/src/worker/conversationState.ts` **L164–171** keeps `prev.composeDraft` unless the turn result explicitly passes `composeDraft: null`. (The `tool === "compose_email"` branch still falls through to `prev?.composeDraft`.) After a send, focus still holds `{ to, toName, subject, body, intent, recipientHint }`.

2. **A bare “Write an email” still forwards that stale draft into the tool.**
   - `tryComposeEmailRoute` in `packages/core/src/worker/orchestrator.ts` **L1200–1238** (pre-empt at ~L1777) runs whenever `wantsComposeEmail(text)` is true — including the chip. It passes `draft?.to` / `draft?.recipientHint` and `draft?.intent` as `compose_email` args (**L1215–1218**) even when the new utterance has no recipient and no intent.
   - `runComposeEmail` in `packages/core/src/worker/composeEmail.ts` **L250–254** then does `recipientHint = args?.to || parsed.recipientHint || prev?.recipientHint || prev?.to` and `intent = args?.intent || parsed.intent || prev?.intent`. A chip click with an old draft therefore looks like a complete one-shot and skips the ask.

3. **The chip phrase is treated as a draft refine, so the last body is shown verbatim.**
   - `isDraftRefineRequest` in `packages/core/src/worker/draftReply.ts` has a short-utterance heuristic (`length <= 48`, not a `?`, no who/what/… cues). **“Write an email”**, **“send an email”**, and **“E-Mail schreiben”** all match it.
   - `runComposeEmail` **L257–282**: if `prev.body && prev.to` and `isDraftRefineRequest(userText)`, it rebuilds from `baseBody: prev.body` and returns the **same card** with “Updated — approve to send.” That is the visible bug.

`shouldContinueCompose` (`composeEmail.ts` L60–70) correctly returns false for a bare chip when to+intent are already set, but that does not matter: `wantsComposeEmail` is still true, so the route runs and the refine / inheritance path wins. This is not a mock-inbox / last-sent-message issue.

## Fix

Chip click and typist **“write an email”** / **“send an email”** / **“send email”** / **“E-Mail schreiben”** (and the DE equivalents) with **no recipient and no content in the prompt** must always start a **new** compose:

- Clear any **finished / sent / rejected** `composeDraft` and drop the last `send_email` card from focus before handling the new ask. After Approve/Send **or** Reject, set `composeDraft` to `null` (UI `onApprove` / `onReject` for `type === "send_email"`, and `nextConversationState` if the gate is executed elsewhere).
- A bare compose prompt must **not** inherit `prev.to` / `prev.intent` / `prev.body` and must **not** take the refine branch. Ask “Who should it go to, and what should it say?” / the DE line. Return `composeDraft` as a fresh pending shell (no to/intent/body).
- `tryComposeEmailRoute` must not pass stale `draft?.to` / `draft?.intent` as args when the new text is a bare compose prompt.
- **Only** real follow-up edit phrases (**“make it shorter”**, **“more formal”**, **“add that the deadline is Friday”**, and DE equivalents) while an **unsent** (`proposed`) draft is open may revise that draft. Exclude `wantsComposeEmail` chip/typist phrases from `isDraftRefineRequest` (or skip the refine branch when `wantsComposeEmail(text)` and `parseComposeSlots` has no new intent that is clearly an edit).
- “Write a draft reply to this email” stays `draft_reply`. One-shot **“send email to my manager, ask if he arranged an appointment with the sponsor”** still skips the ask and drafts to Markus / sign-off Ava, even after a previous send.

## Tests

Add to `packages/core/src/worker/hackathonPrep.test.ts` (or a sibling). Persist focus with `nextConversationState` as the other tests do. Stub `intentLlm` if needed.

1. One-shot manager compose → approve/send the `send_email` card (or simulate `composeDraft` still present with the sent body, which is today’s bug). Then the chip prompt **“Write an email”** (and **“E-Mail schreiben”** / **“send an email”**). **Must ask** who + what. **No** previous body, subject, or Markus greeting in the reply or in `actionCards`. `composeDraft` has no leftover `body`. Nothing is sent.
2. After that, the one-shot manager sentence still works (Dear Markus / Kind regards, Ava, `send_email` card, not sent until Approve).
3. While that new draft is still **unsent**, “make it shorter” (or “more formal” / “add that the deadline is Friday”) still revises the **same** pending draft / card. After Approve or Reject, a bare “Write an email” asks again and does not refine the sent/rejected body.

Existing compose tests (bare ask with empty focus, one-shot, DE, refine on an unsent draft) stay green.

Run `npm test`. Stop for my review.
