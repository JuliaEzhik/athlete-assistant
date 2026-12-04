# Bug: "and day after" after "what i have for tomorrow?" loses context

Code read: local repo `/Users/ezhik/Athlete assistant` on the Mac, `main` @ `f693a99` ("Ship Iselle multiagent redesign…"), clean tree, same commit on GitHub. Read-only; nothing changed.

## Trace of turn 2 ("and day after")
1. `AssistantChat.tsx` `submit()` (~L442) builds `recentTurns = turns.slice(-16)` from the `turns` of the current render. Turn 1 (user + Iselle's answer) is in it, so history is **not** lost or reset. `focus = { ...chat.active.conversationState }` (~L447) carries the stored state.
2. `runAssistantTurn` → `orchestrateAssistantTurn` (`orchestrator.ts` L739). `chatHistory = toModelHistory(opts.recentTurns, 16)` (L749/751).
3. **If Gemini is active:** `llm.route({ …, history })` (L756–761) → `firebaseAiIntentLlm.ts` `startChat({ history }).sendMessage(userText)` (~L92). History is real multi-turn, including Iselle's previous answer.
4. **If Gemini is not active, fails, or answers with a "capability blurb":** the catch at L812–814, or the `blurb` check at L766, falls through to the offline path (L817–846): `resolveBriefingFollowUp` → `resolveContextRoute` → `wantsDailyBriefing` → `regexRouteIntent`.

## Root causes
**A. The offline path can't resolve "the day after".**
- `briefingFollowUp.ts` `isBriefingDayFollowUp` L154: `if (!dateArg) return false;`.
- `parseBriefingDateArg` (L66–131) knows tomorrow/today/ISO/dotted/month names/ordinals/weekdays. It does **not** know "day after", "the day after", "next day", "übermorgen".
- So "and day after" → `resolveBriefingFollowUp` = null. `wantsDailyBriefing` needs a day word. `regexRouteIntent` ends in `general_chat` → `handlers.ts` ~L1125 `formatHelpMenu` ("Iselle here / I can help with • Brief today or tomorrow …"). That is the "lost context" answer.
- Whether Gemini is actually running on her localhost is not visible from the code. The routing trace in chat (Settings → "Show routing trace") shows `regex_route` vs `llm_tools`/`llm_text` for turn 2.

**B. Even with Gemini, nothing tells it what the last date was.**
- `ConversationFocus` (`buildTurnContext.ts` L33–38) has only `focusedMessageId`, `focusedEventId`, `lastTool`, `pendingClarification`. **No last intent, no last date.** `nextConversationState` (`conversationState.ts` L35–63) never stores the briefing date.
- The system prompt (`llmTurn.ts` L44) says follow-ups "refer to the previous topic" but gives no rule that "and the day after" = last referenced date + 1.
- Date table (`buildTurnContext.ts` `buildDateTable` L114–128): tags only `i === 0` today, `i === 1` tomorrow, `i === 7` next week. **The day after tomorrow (i === 2) has no tag.**
- Handlers: `resolveDateToken` (`handlers.ts` L354–361) understands only today/tomorrow/ISO. If Gemini passed `date: "day after"` or `"übermorgen"`, `daily_briefing` would build `new Date(NaN…)` and throw (verified with node: "Invalid time value"). The orchestrator would then show "I hit a snag with that request…".

## Fix (concrete, works with and without Gemini)

1. **Store the last briefing date in conversation state.**
```diff
--- a/packages/core/src/worker/context/buildTurnContext.ts
+++ b/packages/core/src/worker/context/buildTurnContext.ts
 export interface ConversationFocus {
   focusedMessageId?: string;
   focusedEventId?: string;
   lastTool?: string;
   pendingClarification?: string;
+  /** ISO YYYY-MM-DD (Europe/Berlin) of the day the last briefing/slot answer covered. */
+  lastDate?: string;
 }
```
In the orchestrator, return the resolved briefing date: add `briefingDate?: string` to `AssistantTurnResult` and set it in `handlers.ts` `case "daily_briefing"` (`dateIso`). In `AssistantChat.tsx` after the turn (~L515):
```diff
 chat.setConversationState((prev) =>
   nextConversationState(prev, result, {
     pinnedMessageId: pinnedRef,
     activeEmailId: askEmail?.messageId,
+    lastDate: result.briefingDate,
   }),
 );
```
and in `nextConversationState`: `lastDate: opts?.lastDate ?? prev?.lastDate`. Put it in the context focus lines: `Last day discussed: Sat 5 Dec (2026-12-05)`.

2. **Deterministic relative-day resolver (offline + safety net for Gemini).** New helper, e.g. in `briefingFollowUp.ts`:
```ts
const NEXT_DAY = /\b(the\s+)?(day\s+after(\s+that)?|next\s+day|following\s+day)\b|\b(tag\s+danach|n(ä|ae)chsten?\s+tag)\b/i;
const DAY_AFTER_TOMORROW = /\b(übermorgen|uebermorgen|day\s+after\s+tomorrow)\b/i;

export function resolveRelativeDayFollowUp(
  userText: string,
  recentTurns: RecentTurn[] | undefined,
  lastDate: string | undefined,   // from conversationState
  now: Date,
  tz = DEFAULT_TZ,
): RegexRoute | null {
  const t = normalizeIntentText(userText);
  if (/\b(remind|draft|reply|free slot|meeting with|track)\b/.test(t)) return null;
  if (DAY_AFTER_TOMORROW.test(t)) {
    return { tool: "daily_briefing", args: { date: addDaysToIsoDate(localDateInTz(now, tz), 2) } };
  }
  if (!NEXT_DAY.test(t)) return null;
  const base = lastDate ?? inferLastBriefingDate(recentTurns, now, tz); // parse heading "Tomorrow · Fri 4 Dec"
  if (!base || !wasBriefingContext(recentTurns)) return null;
  return { tool: "daily_briefing", args: { date: addDaysToIsoDate(base, 1) } };
}
```
Call it **before** Gemini in `orchestrateAssistantTurn` (next to `makeTurnContext`), or at least first in the offline block L829–831:
```diff
   const contextual =
+    resolveRelativeDayFollowUp(text, opts?.recentTurns, opts?.focus?.lastDate, ctx.now ?? new Date()) ??
     resolveBriefingFollowUp(text, opts?.recentTurns, ctx.now ?? new Date()) ??
     resolveContextRoute(text, ctxWithFocus, opts?.recentTurns);
```
Also call it in `orchestrateAssistantTurnSync`. Passing `focus` into the sync path needs the sync `OrchestrateOptions` type to include it (it already does via `Omit<…, "intentLlm">`).

3. **Handler date token guard.** `handlers.ts` `resolveDateToken`:
```diff
   if (t === "tomorrow" || t === "morgen") {
     return addDaysToIsoDate(localDateInTz(now, tz), 1);
   }
+  if (/^(übermorgen|uebermorgen|day after tomorrow)$/.test(t)) {
+    return addDaysToIsoDate(localDateInTz(now, tz), 2);
+  }
   if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
-  return t;
+  return localDateInTz(now, tz); // unknown token → today, never Invalid Date
```

4. **Date table:** tag `i === 2`:
```diff
     else if (i === 1) tag = " = tomorrow";
+    else if (i === 2) tag = " = day after tomorrow / übermorgen";
```

5. **System prompt** (`llmTurn.ts` `buildIselleSystemPrompt`, after L44):
```text
- Relative day follow-ups: "and the day after", "and day after", "the next day", "der Tag danach" = the last day discussed + 1 (see "Last day discussed"). If the last discussed day was tomorrow, that is the day after tomorrow.
- "übermorgen" / "day after tomorrow" = today + 2 (fixed from today, not from the last discussed day) unless the conversation clearly says otherwise.
- "what about Friday then" = the coming Friday from the date table.
- Always pass the tool date as YYYY-MM-DD from the date table. Never answer with the help menu for a follow-up you can resolve.
```

## Eval additions (`paraphraseEval.test.ts`, new group 17, with `recentTurns: briefingPriorTurns()` and `focus.lastDate = TOMORROW_ISO`)
| Utterance | Expected |
|---|---|
| "and day after" | `daily_briefing`, 2026-12-05 |
| "and the day after" | `daily_briefing`, 2026-12-05 |
| "und übermorgen" | `daily_briefing`, 2026-12-05 (Thu 3 Dec + 2) |
| "what about Friday then" | `daily_briefing`, 2026-12-04 |
Run it with both `runAssistantTurnSync` (offline) and the async path with a mock LLM, and assert the reply is not the help menu.

---

## UPDATE (4 Dec): make date resolution GENERAL (replaces phrase-by-phrase handling)

Do not add relative-day phrases one by one. Apply this rule instead; it supersedes the narrow "day after" resolver above (keep lastDate + the handler guard).

1. **LLM resolves, code validates.** Gemini always passes an exact `YYYY-MM-DD` (Europe/Berlin) to `daily_briefing` and every date-taking tool. The context gives it: today, the date table, and `Last day discussed: <lastDate>`.
2. **Handler guard.** `resolveDateToken` accepts only valid `YYYY-MM-DD` (plus today/tomorrow for the offline path). Anything else → Iselle asks one question: "Which day do you mean?" — never crash, never the help menu.
3. **Prompt rule (add to llmTurn.ts system prompt):**
   > Relative days: on a follow-up ("and the day before", "and the day after", "und am Tag danach") count from the last day discussed; otherwise ("in 2 days", "in a week", "next Monday", "übermorgen", "vorgestern", "in einer Woche") count from today. Always resolve to an exact YYYY-MM-DD before calling a tool. If truly ambiguous, ask one short question.
4. **One small offline parser** (`resolveRelativeDay(text, today, lastDate)` in briefingFollowUp.ts) for the no-Gemini path only:
   - `day before / Tag davor / Vortag` → lastDate − 1 (or today − 1 if no lastDate)
   - `day after / next day / Tag danach` → lastDate + 1 (or today + 1)
   - `in N days|weeks` / `in N Tagen|Wochen` (also words: one/two/a, einem/einer/zwei) → today + N (×7)
   - `übermorgen` / `day after tomorrow` → today + 2; `vorgestern` → today − 2; `gestern/yesterday` → today − 1
   - weekday names (EN/DE), "next <weekday>" / "nächsten <Wochentag>" → next occurrence
5. **Date table:** label today −2 … +7 (vorgestern, gestern, heute, morgen, übermorgen, then weekday names).

### Eval group 17 (extended), prior turn = briefing for tomorrow (lastDate = tomorrow)
| Utterance | Expected date |
|---|---|
| and day after / und am Tag danach | tomorrow + 1 |
| and the day before / und der Tag davor | today |
| übermorgen | today + 2 |
| in 2 days / in zwei Tagen | today + 2 |
| in 1 week / in einer Woche | today + 7 |
| next Monday / nächsten Montag | next Monday |
| vorgestern | today − 2 |
| what about Friday then | next Friday |
Assert: tool = daily_briefing with that date, reply is not the help menu — run offline AND with mock Gemini.

### Cursor one-liner
"Apply @followup_day_after_fix.md including the UPDATE section: general date resolution (LLM passes YYYY-MM-DD; relative days from lastDate on follow-ups, else today), handler guard that asks instead of crashing, small offline resolveRelativeDay parser, date table −2…+7, and eval group 17. Run tests after."
