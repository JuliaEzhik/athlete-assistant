# Cursor task: teach Iselle to ask the right questions and learn from answers

Repo: Athlete assistant (Iselle). Languages: **English and German only**. Keep approval-gated writes and simulated executors. Run tests after each phase and **stop for my review** after each phase. Do not commit secrets.

Prerequisite already done: general date resolution (LLM passes YYYY-MM-DD, lastDate in conversation state) from @followup_day_after_fix.md.

## Goal
Iselle never shows the generic "I can help with…" menu when she is unsure. She either acts with a stated assumption (safe, read-only, confident) or asks **one short question with 2–3 options built from real data**, then remembers the answer.

## Phase 1 — `ask_clarification` tool
- Add tool to registry.ts / zodSchemas.ts / handlers.ts:
  `ask_clarification({ question: string, options: {label, value}[] (2–3), best_guess?: string, missing_slot?: string, for_tool?: string })`
- UI (ActionCardView / MessageCard): render options as tappable buttons; tapping sends `value` as the user reply. Free text still allowed.
- Tool description (EN/DE): "Use when the request is ambiguous or a required detail is missing. Ask ONE short question in the user's language. Options must come from the context (events, emails, contacts, recent days). Include your best guess first."

## Phase 2 — Required slots per tool
- In registry.ts give each tool `requiredSlots`, e.g.:
  - daily_briefing: date
  - schedule_meeting: participants, date, duration
  - move_meeting: event, new_time
  - draft_reply: message (or recipient + topic), tone optional
  - set_reminder: what, when
- Before executing, check slots. If exactly the missing ones are unknown → `ask_clarification` for **only the missing slot**. Never re-ask known slots.

## Phase 3 — Options from real context
Helper `buildClarifyOptions(slot, ctx)` in worker/context:
- event → next 3 upcoming events (title + day/time)
- message / recipient → last 3 inbox senders/threads
- person → top contact matches (users/{uid}/people) for the name fragment
- date → lastDate, today, tomorrow
- time → 2–3 free slots from calendar
Labels short, e.g. "Sponsor call · Thu 14:00".

## Phase 4 — Pending clarification
- Extend `ConversationFocus` (buildTurnContext.ts) `pendingClarification = { forTool, missingSlot, options, partialArgs, askedAt }`.
- Next turn: if pending exists, first try to resolve the reply against it ("the second", "die zweite", "Nike", "Thursday", option value/label fuzzy match). If resolved → fill slot, merge partialArgs, run the tool, clear pending. If the user clearly changes topic → clear pending and handle normally.
- Add to context text: "Pending question: … options: …".

## Phase 5 — Decision policy (system prompt in llmTurn.ts)
Add:
> When unsure:
> - Read-only intent (briefing, search, find free time) and you are fairly confident → act and state the assumption in one short line ("I assumed Friday 11 Dec — tell me if you meant another day").
> - Write intent (send, move, cancel, delete, invite) → always confirm; if any required detail is missing, call ask_clarification for that detail only.
> - Truly ambiguous → call ask_clarification with your best guess as the first option.
> - Never answer with a generic capability list unless the user explicitly asks "what can you do" / "help" / "was kannst du".
> - Max one clarifying question per turn; never two in a row for the same request — after one answer, act.
> - Reply in the user's language (German or English).

Remove/replace every `formatHelpMenu` fallback (handlers.ts general_chat, offline path in orchestrator.ts) with: offline best-guess + `ask_clarification` using `buildClarifyOptions`. Keep `formatHelpMenu` only for explicit help requests.

## Phase 6 — Learn from answers (lessons)
- On every resolved clarification, write to Firestore `users/{uid}/lessons`:
  `{ utterance, wrongOrAmbiguous: "ambiguous", resolvedTool, resolvedArgs, createdAt, lang }`
- On card reject / user correction ("no, I meant…"), store the **actual** correction text (replace hard-coded onReject strings in AssistantChat.tsx).
- In buildTurnContext, retrieve top 5 lessons by simple similarity (token overlap is fine) and inject as few-shot: "Earlier, 'move it' meant: move_meeting {event: Sponsor call}".
- Persist (not in-memory). Allow user to delete a lesson in Settings (simple list).

## Phase 7 — Eval cases (paraphraseEval.test.ts)
Assert: no help menu; either correct tool call, or ask_clarification with 2–3 options from fixture data; and correct resolution after answer.
| Utterance | Expected |
|---|---|
| move it | ask_clarification(slot=event) with next events; reply "the second" → move_meeting asks new_time |
| verschieb das auf Montag | ask_clarification(slot=event) |
| reply to him | ask_clarification(slot=message) with last senders |
| antworte Anna kurz | draft_reply to Anna's latest message, tone short |
| book something with Anna | schedule_meeting, ask only for date/duration |
| cancel that (after a meeting was discussed) | confirm cancel of focused event (write → confirm) |
| what's on Friday | daily_briefing Friday, no question |
| hmm | short "What would you like to do?" + 3 options from context (not the help menu) |
| what can you do / was kannst du | capability list (allowed) |
| after a clarification answer, same wording next time | no question (lesson applied) |

Run offline and with mock Gemini.

## Done when
- No `formatHelpMenu` except explicit help.
- All eval rows pass; existing tests green.
- Manual check: "what do I have tomorrow?" → "and the day after" → "move the first one to Monday" works in one flow.
