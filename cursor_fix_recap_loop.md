# Cursor task: fix "did I miss anything yesterday" → "What would you like to do?" loop

Repo: Athlete assistant (Iselle), local `main` with uncommitted clarify/recap work. Languages: **English and German only**. Keep approval-gated writes and simulated executors. Do not commit secrets or `.env`. Run `npm test` at the end and stop for my review.

## What happens
1. "did I miss anything yesterday" → "What would you like to do?"
2. I rephrased: "does there any open deadlines from yesterday?" → "What would you like to do?" again.

## What the code does today (verified)
- **Gemini is off on localhost.** There is no root `.env` (only `.env.example`). `apps/web/src/config.ts` `hasRealFirebaseConfig` is false without `VITE_FIREBASE_API_KEY` + `VITE_FIREBASE_PROJECT_ID`. `apps/web/src/main.tsx` L38 passes `enabled={hasRealFirebaseConfig}` to `IntentLlmProvider`, so `intentLlm` is null and every turn uses the offline path in `orchestrator.ts` (after L1063). The `catch` at ~L1058 also falls through silently, with no trace.
- **Where the text comes from:**
  - `handlers.ts` `case "general_chat"` ~L1533–1540: `makeAskClarification({ question: … "What would you like to do?" , slot: "intent" })`. The intent slot always builds 3 options (`buildClarifyOptions.ts` case "intent": Brief today / Check mail / Find a free slot), so the "options < 2 → recap" guard just above ~L1545 never fires.
  - Also `agents/iselle/compose.ts` L15 and L25 (empty results / capability blurb).
- **Recap exists:** `recap` is in `registry.ts` TOOL_NAMES (L12) and on the briefing allowlist. The offline regex (`regexFallback.ts` ~L256) matches `miss|missed|catch me up|recap|what happened|verpasst|zusammenfassung|anything important`. It does **not** match `deadline|deadlines|Frist|fällig|due`. "does there any open deadlines from yesterday?" therefore falls to the end of `regexRouteIntent` → `general_chat` → clarification.
- **"did I miss anything yesterday"** does match the recap regex when tested in isolation. If it still answered with the question, something earlier intercepted it: `tryPendingRoute` / `tryLessonShortcut` run **before** everything else (`orchestrator.ts` ~L988 async, ~L920 sync), or the dev server was serving an older bundle. The route trace will show which.
- **Pending clarification is a loop risk:** `tryPendingRoute` runs first. `resolvePendingClarification.ts` returns null when the reply doesn't match an option, and `isTopicChange` never treats a rephrase as a topic change when `missingSlot === "intent"`. So the pending question survives and the next turn asks the same thing again. Nothing counts repeated clarifications.
- **Deadlines:** recap (`handlers.ts` `case "recap"` L1221+) has sections Meetings / Emails needing a reply / Open items / Reminders / Missed. There is no **Deadlines** section. `openItems` only uses `i.deadlines` as a date filter (~L1273), and `triageLocal.extractDeadlines` returns text like "by Friday", so `inRange(d)` on a non-ISO string is false. There is no tasks source in `AssistantContext`.

## Fix

### 1. Dev route logging
- In `orchestrator.ts`, add a trace step for every early exit: `pending_resolve`, `lesson_shortcut`, `llm_route` (with decision kind / error), `llm_failed_fallback`, `regex_route`, `offline_recap`.
- In the `catch` around `llm.route` (~L1058) record the error message in the trace instead of swallowing it.
- Add a trace step `llm_available: false` when `opts.intentLlm` is null, so I can see in Settings → Show routing trace whether Gemini ran.

### 2. Never ask the same clarification twice
- Add `clarifyCount` (and `lastClarifyQuestion`) to `ConversationFocus` / `ConversationState` (`buildTurnContext.ts`, `conversationState.ts` `nextConversationState`).
- In `orchestrator.ts`, before `tryPendingRoute`: if there is a pending clarification and the new message is **not** an option match (ordinal, label, value, yes→best guess), treat it as a **rephrase of the same request**. Clear the pending state and route the new text normally. If that normal route would again be `ask_clarification` / `general_chat`, **act on the best guess** instead:
  - best guess for past/catch-up wording = `recap` (yesterday, or the date named);
  - otherwise `recap` for yesterday when the text mentions yesterday/gestern, else `daily_briefing` today.
- In `handlers.ts` `case "general_chat"` and `case "ask_clarification"`: if `ctx.focus?.clarifyCount >= 1` for this request, do not ask again; run the best-guess read-only tool and start with one line: "I assumed you meant yesterday — here's what I found:" / "Ich bin davon ausgegangen, dass du gestern meinst:".
- Add a Recap option to the intent clarification options so a tap can reach recap.

### 3. Offline route for missed / deadlines / yesterday
In `regexFallback.ts` `regexRouteIntent`, extend the recap block (~L256) and run it **before** conflicts/briefing:
```ts
const RECAP_CUES =
  /\b(miss|missed|catch me up|recap|what happened|anything important|open (deadlines?|tasks?|items?)|deadlines?|due|overdue|verpasst|zusammenfassung|fristen?|fällig(e|en)?|offen(e|en)? (fristen|aufgaben))\b/i;
```
- If `RECAP_CUES` matches → `{ tool: "recap", args: { ...resolveRecapArgs(lower, now), focus: /\bdeadline|frist|fällig|due\b/i.test(lower) ? "deadlines" : undefined } }`.
- Also add the same cues to the `general_chat` catch-up guard in `handlers.ts` ~L1526.

### 4. Recap covers deadlines (emails + tasks)
In `handlers.ts` `case "recap"`:
- Add a **Deadlines** section. Collect from triaged inbox items `i.deadlines` (from `triageLocal.extractDeadlines`) **and** from subjects/snippets containing `deadline|due|by (mon|tue|…|friday)|bis (montag|…)|frist|fällig`.
- Resolve relative deadline text ("by Friday", "bis Montag") to an ISO date in Europe/Berlin with the existing `time.ts` helpers, relative to the message's `receivedAt`. Include a deadline if its due date is in `[from, to]`, or if it is still open and was mentioned in that range.
- Format: `• Fri 4 Dec — ApexWear spring campaign (from ApexWear)`.
- Tasks: if there is no tasks source in `AssistantContext`, add an optional `tasks?: Array<{ id; title; due?; done? }>` and include open tasks due in range. If no task data exists, skip the subsection; do not invent tasks.
- If `focus === "deadlines"`, show Deadlines first and say plainly if there are none: "No open deadlines from yesterday." / "Keine offenen Fristen von gestern."
- `g_msg_deadline_hidden` is the ApexWear demo message. Don't special-case its id.

### 5. Prompt (only matters once Gemini is enabled)
In `llmTurn.ts` `buildIselleSystemPrompt`, add:
```text
- "did I miss anything", "any open deadlines", "deadlines from yesterday", "was ist offen", "Fristen" → call recap (default from = yesterday). Never answer these with a clarifying question.
- If you already asked a clarifying question and the user rephrased instead of picking an option, do not ask again. Act on your best guess and say what you assumed.
```

## Eval (`paraphraseEval.test.ts`, new group 20 — run offline via `runAssistantTurnSync` and async with a failing/blurting mock LLM)
| # | Turns | Expected |
|---|---|---|
| 20a | "did I miss anything yesterday" | `recap`, from = yesterday; reply not "What would you like to do?"; not help menu |
| 20b | "does there any open deadlines from yesterday?" | `recap`, from = yesterday, Deadlines section or "No open deadlines from yesterday." |
| 20c | 20a answered with clarification (simulate pending intent clarification) → "does there any open deadlines from yesterday?" | `recap`; no second clarification |
| 20d | "any open deadlines?" | `recap` (default yesterday) |
| 20e | "gibt es offene Fristen von gestern?" | `recap`, from = gestern |
| 20f | "was ist fällig?" | `recap` |
| 20g | pending clarification, user taps "Brief today" | `daily_briefing` today (option matching still works) |

Assert for all: `toolUsed !== "ask_clarification"` except 20g's first turn; reply does not start with "What would you like to do?".

## Done when
- Both of my phrasings return a yesterday recap with deadlines.
- A rephrase after a clarification never gets the same question again.
- The routing trace shows whether Gemini ran and which route answered.
- `npm test` green.
