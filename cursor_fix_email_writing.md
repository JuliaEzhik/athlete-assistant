# Cursor prompt — Iselle: write real emails (Gemini writes, rules only fall back)

**Bug (live app, Gemini on).** Typed: `write an email to my manager if he spoke with anna already`.
Card body: `I hope you are doing well! I wanted to check in about write if he spoke with anna already — let me know what you think.`
Wanted: `Dear Markus, I hope you are doing well! I was wondering whether you've already had a chance to speak with Anna? Kind regards, Ava`.

Repo: `athlete-assistant` @ `87c39b96` (still current main). Core file: `packages/core/src/worker/composeEmail.ts`. Keep the approval card (`send_email`, same payload `{to, subject, body}`) and the mail-agent structure unchanged.

## 1. Root cause (traced and reproduced offline)

Reproduction: `parseComposeSlots(text)` returns `{recipientHint:"my manager", intent:"write if he spoke with anna already"}`; `buildComposeBody` produces exactly her body, and subject `Write if he spoke with`.

1. **Gemini is never asked to write the body — by design, in three places.**
   - `orchestrator.ts` ≈L2153 `tryComposeEmailRoute` runs *before* `llm.route()` (≈L2270) for every `wantsComposeEmail(text)`, so the model is not even consulted for routing. When it is consulted, the swap at ≈L2415–2440 calls the same route.
   - `tools/handlers.ts` ≈L2374 `compose_email` passes only `{to, intent}`; the comment says "Never pass router body/subject". `runComposeEmail` ≈L1160 repeats it ("never router body/subject"). A Gemini-written `args.body`/`args.subject` is therefore discarded even on the LLM path.
   - `writeFinalReply` (`llmTurn.ts` ≈L150) only rewrites the chat message ("Draft ready for Markus…"), never the card body, and `runToolHandler` / `runComposeEmail` are synchronous, so there is no place where an async model call could sit.
   - The IntentLlm interface (`intentRouter.ts` L23–57) has only `route()` and `writeReply()`. Neither fits "write this email".
2. **The body is a regex template, applied to a bad slot.** `composeEmail.ts` ≈L700–730 `politeRewriteIntent`: if `isAboutTopicIntent(intent)` (≤8 words, no modal verb from a short list) → ``I wanted to check in about ${topic} — let me know what you think.`` (L806). `buildComposeBody` ≈L902–970 wraps it with the fixed greeting `I hope you are doing well!`.
3. **Why "write" and "if he …" leak into the intent.** In `parseComposeSlots` (≈L537–640):
   - The fall-through branch strips `write to|email|mail|to|an|…` but **not a bare `write`** (only `write to`), nor `send|draft|compose|shoot|drop|tell|let`.
   - `askMatch` knows `ask … if|whether` and DE `ob`, but a bare EN `if/whether` after "email my manager" is not a trigger. So the question clause is never recognised as a question.
   - `isAboutTopicIntent` (≈L770) rejects only intents that start with `if|whether|ob|to|ask|…`. `write if he spoke with anna already` starts with `write`, so it passes and is treated as a noun "topic".
   - The 3rd→2nd person swap (`secondPersonForRecipient` ≈L650) runs only in the question branch, which is skipped, so "he" stays.
   - No name casing step: `anna` stays lowercase.
4. **Subject.** `subjectFromIntent` ≈L834 cuts to 5 words and strips a leading verb, giving `Write if he spoke with`, or `Join the ApexWear call on?` (the cut lands before the weekday, then `?` is appended).
5. The same defect class produces: `I wanted to kindly check whether my manager whether you have booked…`, `'re a yes for the`, `Ich morgen später komme`, `ob Markus, ob du mir den Vertrag schicken kannst`, and empty bodies for `tell Tom I'll reply by Friday` / `send Anna a quick thank-you`.

## 2. Design

```
user text ──► parse recipient (resolvePerson, as today) ──► Understand slots (see 2.1)
                 │
                 ▼
   Mail agent: writeEmail()  ── online: Gemini compose call (2.2) ──► validate (2.3) ─┐
                 │                                                                   │ fail / timeout / offline
                 └────────────────────────── deterministic fallback (2.4) ◄──────────┘
                 ▼
   same send_email card (payload {to, subject, body}), user taps Approve
```

### 2.1 Hook (single place, keeps everything else)
- Add an optional method to `IntentLlm` (`tools/intentRouter.ts`): ``compose?(input: { systemPrompt: string; userPrompt: string }): Promise<{ kind: "json"; json: unknown } | { kind: "failed"; error: string }>``.
- Implement it in `packages/ui/src/services/firebaseAiIntentLlm.ts` with `responseMimeType: "application/json"` and a `responseSchema` (2.2), `temperature: 0.3`, timeout 4 s.
- In `orchestrateAssistantTurn`, after `tryComposeEmailRoute` (≈L2153) returns a result with a `send_email` card **created from a fresh compose** (not a refine), `await polishComposeDraft(result, { llm, turnCtx, text })`. This one post-step covers both the pre-empt path and the LLM-swap path (≈L2415).
  - It builds the Gemini input, validates, and **replaces only `payload.subject`, `payload.body` and `composeDraft.body/subject`** when valid.
  - On any failure it keeps the draft already built — which is now the improved fallback (2.4).
- Also allow refine requests ("shorter", "warmer", "add that I'd prefer Tuesday", "auf Deutsch bitte") to go through `compose` with `previousBody` + `instruction`. The rules path stays as the fallback.
- Pass the *full utterance*, not the regex-extracted `intent`: the model does the understanding, so a mis-parsed slot no longer matters.

### 2.2 Gemini compose prompt (system) and JSON schema

System prompt (`packages/core/src/worker/composeWriting.ts`, exported const):

```
You write one short email for {{senderName}} (an athlete) to {{recipientName}}.
You are not chatting with {{senderName}}: you output only the email as JSON.

Recipient: {{recipientName}} — {{recipientRole}}{{recipientOrg}}. Register: {{register}}   // EN: "Dear X" for manager/sponsor, "Hi X" for physio/friends. DE: du or Sie (see contact; Sie for manager Markus, sponsors and federation; du only for physio/coach).
Language: {{language}} (en|de). Write the whole email in this language.
{{styleLines}}                                                     // "Her writing style" examples/rules from the style profile, if present

What she asked for (her exact words, may be messy or a command): """{{utterance}}"""

Rules
1. Speak TO the recipient in the second person. Never refer to them as he/she/him/her/er/sie/ihn, and never write "my manager".
   "ask him if he spoke with Anna" → "I was wondering whether you've already had a chance to speak with Anna?"
   "ask him to send me X" → "Could you please send me X?"   "tell him that I …" → "I wanted to let you know that I …"
   DE: "frag ihn, ob er schon … hat" → "Hast du schon … ?"  /  "sag ihm, dass …" → "Ich wollte dir kurz Bescheid geben, dass …"
2. Never echo her command words (write, send, email, mail, draft, ask, tell, let know, schreib, frag, sag, schick) as part of the message text.
3. Be polite and natural, 2–4 sentences total (greeting and closing excluded). One ask or one piece of information; add at most one short courtesy line.
4. Use only facts in her message and the context. Do not invent dates, prices, names, promises or reasons.
5. Fix capitalisation of names, brands, weekdays (anna → Anna, apexwear → ApexWear).
6. Subject: ≤6 words, a noun phrase or short question, no trailing preposition, no "?" truncation, same language, never starts with a verb in the imperative.
7. Greeting: "Dear {{first}}," / "Hi {{first}}," / DE "Hallo {{first}}," / "Guten Tag {{first}},". Closing: EN "Kind regards," (or "Best,") / DE "Viele Grüße," (or "Mit freundlichen Grüßen,"). Sign with {{senderFirst}}.
Return JSON only.
```

JSON schema (`responseSchema`; mirrored by a zod `ComposeWritten` in `tools/zodSchemas.ts`):

```json
{ "type": "OBJECT", "properties": {
    "subject":  { "type": "STRING" },
    "greeting": { "type": "STRING" },
    "body":     { "type": "STRING", "description": "2-4 sentences, no greeting, no closing" },
    "closing":  { "type": "STRING" },
    "language": { "type": "STRING", "enum": ["en", "de"] }
  }, "required": ["subject", "greeting", "body", "closing", "language"] }
```
Assemble: `${greeting}\n\n${body}\n\n${closing}\n${senderFirst}`. Keep the existing "I hope you are doing well!" line only if it comes from the style profile; the model should not add it by default.

**Adapter note (blocking):** `jsonSchemaToFirebaseSchema` in `firebaseAiIntentLlm.ts` flattens every non-number, non-enum param to `Schema.string`, so don't reuse it for this schema. Build the `responseSchema` with `Schema.object/string/enumString` directly (and fix the array flattening for `ask_clarification.options` while you're there).

### 2.3 Validation before accepting the model output
`validateEmailBody(body, recipient, keywords)` (reference implementation in the harness; port it to `composeWriting.ts`):
- no command-word echo: `/(write|send|draft|compose|email|schreib…|frag…|sag|schick…)\s+(an?|to|him|her|ihn|ihr)/i`, and `/(write|ask|tell|schreib|frag)\s+(if|whether|ob|that|dass)/i`;
- no 3rd-person reference to the recipient: `/\b(he|she|him|his|her|er|ihn|ihm)\b/` in the body, and no "my manager / mein Manager";
- no template leak (`about (write|ask|tell)`), no lowercase known names (anna, markus, pia, tom, apexwear);
- 1–5 sentences;
- **key nouns survive**: capitalised tokens, numbers, weekdays and nouns of the intent (extract with `fixProperNouns` plus a digit/weekday regex) must appear in the body, so nothing is invented or dropped;
- language matches (`detectLang`), subject ≤ 6 words and not ending in a preposition or `?` after a preposition.
Any failure → fallback body (2.4). Log `source: "llm_compose" | "rules_compose"` in `routeTrace` so live tests can see which one ran.

### 2.4 Deterministic fallback (offline and on validation failure)
Reference implementation: `composeRewrite.ts` (harness; it is pure and has no repo imports — move it to `packages/core/src/worker/composeRewrite.ts` and replace `politeRewriteIntent` + `subjectFromIntent` + the `askMatch`/fall-through intent extraction). Steps:
1. **Strip the command from the whole utterance** with the resolved recipient: `(write|send|draft|compose|shoot|drop) (an) (email|mail|message|note|line) (to) RECIP`, `(ask|tell|let … know|remind) RECIP …`, `email the federation office that …`; DE `schreib (eine E-Mail) (an) RECIP und …`, `frag|sag|gib … Bescheid|bitte RECIP, …`. Recipient aliases come from `resolvePerson` (full names too, so "Tom Berger" is not cut at "Tom").
2. **Classify the remaining clause:**
   - question (`if|whether|ob`, or `ask … if`) → rewrite to second person. EN: past simple → `I was wondering whether you've (already) had a chance to speak …` for communication verbs (speak, talk, meet, call, check, review, read, reply), else present perfect; `can/could/will` → `Would you be able to …?`; `has/have`, `is/are` kept. DE: pronoun er/sie → du/Sie, move the final finite verb to the front (`hat → Hast du …`, `ist → Ist der Vertrag … ?`), `kann + mir/uns → Könntest du … bitte …?`.
   - request (`ask him to …`, `asking for X`, DE `bitten …zu`) → `Could you please …?` / `Könntest du … bitte …?`
   - information (`that …`, `saying …`, `tell/let know`, `dass …`) → `I wanted to let you know that …` / `Ich wollte dir kurz Bescheid geben, dass …`
   - thanks → `I just wanted to say thank you …`; topic (`about X`) → `I wanted to check in about X. Do you have a moment to talk?`
   - unknown → do **not** guess: ask one clarifying question ("What should the email to Markus say?").
3. **Pronoun swap** he/she/they/him/her/his → you/your, `he's → you're`, `has → have`, `is → are` (EN); er/sie/ihn/ihm → du/dich/dir or Sie/Ihnen with verb conjugation table (DE).
4. **Proper nouns** from contacts, brands (ApexWear), weekdays EN/DE; `i → I`.
5. **Subject from the clause, not the raw words:** question → `Quick question about Anna` / `Quick question: <noun phrase>` (DE `Kurze Frage zu Anna`), request → the object noun (`Updated contract`), info → the object noun (`Squad meeting on Thursday`), lateness → `Running late` / `Verspätung`. Cut at word boundary, never end on a preposition/pronoun, cut at "and/und", never append `?` to a truncated phrase, ≤ 6–8 words.
6. **Register:** EN `Dear X` + "I hope you are doing well!" for manager/sponsor, `Hi X` + "Hope you're doing well!" for physio/coach. DE: add `formality?: "du"|"sie"` to `PersonDoc` (`demoPeople.ts`). **Decided by Julia (6 Dec): Sie for Markus (manager), sponsors and federation; du only for physio/coach (Pia, Anna).** Update the seed and DE templates accordingly ("Ich hoffe, es geht Ihnen gut!", "Sehr geehrter Herr Weber" or "Hallo Herr Weber", "Mit freundlichen Grüßen").

## 3. Tests
Add `packages/core/src/worker/composeWriting.test.ts`:
1. **Her sentence** (offline): input `write an email to my manager if he spoke with anna already`, recipient Markus → body exactly
   `Dear Markus,\n\nI hope you are doing well! I was wondering whether you've already had a chance to speak with Anna?\n\nKind regards,\nAva`, subject `Quick question about Anna`. Assert none of `write`, ` he `, `anna` (lowercase) appear.
2. DE twin: `Schreib meinem Manager, ob er schon mit Anna gesprochen hat` → `Hallo Herr Weber,\n\nIch hoffe, es geht Ihnen gut! Haben Sie schon mit Anna gesprochen?\n\nMit freundlichen Grüßen,\nAva`, subject `Kurze Frage zu Anna`.
3. The 27 table rows below as a parametrised test (utterance + recipient → expected body sentence + subject). These are the `compose_compare` cases in the harness.
4. Validator unit tests: each failure class (command echo, 3rd person, lowercase name, missing key noun, wrong language) rejects; a good body passes.
5. **Gemini path with a mocked `IntentLlm.compose`:** (a) valid JSON → card body equals the model body; (b) JSON with "he"/"write" → card body equals the fallback; (c) `failed`/timeout → fallback; (d) card payload shape unchanged `{to, subject, body}`, `status: "proposed"`; (e) the model is never called for refine "shorter" unless `compose` exists. Use recorded responses so CI is deterministic.
6. Demo script test (08:00 conversation C40): `ask if he can join the ApexWear call on Wednesday` after `to my manager` → subject contains `ApexWear call on Wednesday` (never `…on?`), body `Would you be able to join the ApexWear call on Wednesday?`.
7. Regression for the sibling bugs: `shoot Markus an email asking for the updated contract`, `drop Pia a line that I'm running 5 minutes late`, `tell Tom I'll reply by Friday`, `send Anna a quick thank-you for today` must not produce an empty body or "no address for …".

## 4. Honest limits
- **Gemini compose was not run** (no API key on the test box). The fallback below is measured; the Gemini prompt is designed against the real card and style-profile shapes and must be confirmed with a recorded run once `GEMINI_API_KEY` is available.
- The fallback is template-based, so the wording is repetitive ("I was wondering whether…", "I wanted to let you know…"). It is safe and grammatical for the listed patterns, not eloquent. Verb morphology (irregular verbs, DE final-verb detection) is table-driven and will miss rare verbs; unknown clauses fall to "ask what it should say", never to garbage.
- Latency: one extra Gemini call (≈0.5–1.5 s estimate) on a compose turn, with a 4 s timeout and the instant fallback; cost negligible. Offline demo behaviour improves too, and the approval card is unchanged.

## 5. Before / after on 27 example intents (offline path; AFTER = reference fallback)
Greeting and sign-off omitted; recipients: Markus (manager), Pia and Anna (physio), Markus and Tom (Sie in DE), Pia and Anna (du).

| # | Utterance | Recipient | BEFORE (subject / body) | AFTER (subject / body) |
|---|---|---|---|---|
| 1 | write an email to my manager if he spoke with anna already | Markus | **Write if he spoke with** / I hope you are doing well! I wanted to check in about write if he spoke with anna already — let me know what you think. | **Quick question about Anna** / I hope you are doing well! I was wondering whether you've already had a chance to speak with Anna? |
| 2 | write an email to my manager asking if he can join the ApexWear call on Wednesday | Markus | **Join the ApexWear call on?** / I hope you are doing well! I wanted to kindly check whether you can join the ApexWear call on Wednesday. | **Quick question: ApexWear call on Wednesday** / I hope you are doing well! Would you be able to join the ApexWear call on Wednesday? |
| 3 | email my manager and ask him to send me the updated contract | Markus | **Send me the updated contract** / I hope you are doing well! Could you please send me the updated contract? | **Updated contract** / I hope you are doing well! Could you please send me the updated contract? |
| 4 | shoot Markus an email asking for the updated contract | Markus | **For the updated contract** / I hope you are doing well! I wanted to check in about for the updated contract — let me know what you think. | **Quick question: updated contract** / I hope you are doing well! Could you please send me the updated contract? |
| 5 | ask my manager whether he has booked the sponsor slot | Markus | **My manager whether he has** / I hope you are doing well! I wanted to kindly check whether my manager whether you have booked the sponsor slot. | **Quick question: sponsor slot** / I hope you are doing well! I was wondering whether you have booked the sponsor slot? |
| 6 | tell my manager that I can't make the squad meeting on Thursday | Markus | **Squad meeting on Thursday** / I hope you are doing well! I can't make the squad meeting on Thursday. | **Squad meeting on Thursday** / I hope you are doing well! I wanted to let you know that I can't make the squad meeting on Thursday. |
| 7 | write to my manager that I reviewed the ApexWear offer and I'm leaning towards yes | Markus | **Reviewed the ApexWear offer and** / I hope you are doing well! I reviewed the ApexWear offer and I'm leaning towards yes. | **ApexWear offer** / I hope you are doing well! I wanted to let you know that I reviewed the ApexWear offer and I'm leaning towards yes. |
| 8 | email Markus about the contract | Markus | **Contract** / I hope you are doing well! I wanted to check in about the contract — let me know what you think. | **Contract** / I hope you are doing well! I wanted to check in about the contract. Do you have a moment to talk? |
| 9 | ask Markus if he already sent the invoice to the federation | Markus | **Markus if he already sent** / I hope you are doing well! I wanted to kindly check whether Markus if you already sent the invoice to the federation. | **Quick question: invoice to the federation** / I hope you are doing well! I was wondering whether you already sent the invoice to the federation? |
| 10 | drop Pia a line that I'm running 5 minutes late | Pia | **'m running 5 minutes late** / I hope you are doing well! I'm running 5 minutes late. | **Running late** / Hope you're doing well! I wanted to let you know that I'm running 5 minutes late. |
| 11 | ask Pia if Thursday at 9 works | Pia | **Pia if Thursday at 9** / I hope you are doing well! I wanted to check in about Pia if Thursday at 9 works — let me know what you think. | **Quick question: Thursday at 9 works** / Hope you're doing well! I was wondering whether Thursday at 9 works? |
| 12 | write Pia and ask whether she has time on Friday | Pia | **Time on Friday** / I hope you are doing well! I wanted to kindly check whether you have time on Friday. | **Quick question: time on Friday** / Hope you're doing well! I was wondering whether you have time on Friday? |
| 13 | let Pia know I need to move physio to next week | Pia | **Let Pia know I need** / I hope you are doing well! I wanted to check in about let Pia know I need next week — let me know what you think. | **Need to move physio to next week** / Hope you're doing well! I wanted to let you know that I need to move physio to next week. |
| 14 | write an email to Pia asking her to send me the exercise plan | Pia | **Send me the exercise plan** / I hope you are doing well! Could you please send me the exercise plan? | **Exercise plan** / Hope you're doing well! Could you please send me the exercise plan? |
| 15 | mail Tom Berger that we're a yes for the spring campaign | Tom | **'re a yes for the** / I hope you are doing well! We're a yes for the spring campaign. | **We're a yes for the spring campaign** / I hope you are doing well! I wanted to let you know that we're a yes for the spring campaign. |
| 16 | write to Tom and ask if he can send the contract details | Tom | **Send the contract details** / I hope you are doing well! I wanted to kindly check whether you can send the contract details. | **Contract details** / I hope you are doing well! Would you be able to send the contract details? |
| 17 | tell Tom I'll reply by Friday | Tom | **Quick question** / I hope you are doing well! I wanted to kindly check whether . | **I'll reply by Friday** / I hope you are doing well! I wanted to let you know that I'll reply by Friday. |
| 18 | send Anna a quick thank-you for today | Anna | **Quick question** / I hope you are doing well! I wanted to kindly check whether . | **Thank you for today** / Hope you're doing well! I just wanted to say thank you for today. |
| 19 | ask Anna whether she spoke with Markus yet | Anna | **Anna whether she spoke with** / I hope you are doing well! I wanted to check in about Anna whether she spoke with Markus yet — let me know what you think. | **Quick question about Markus** / Hope you're doing well! I was wondering whether you've had a chance to speak with Markus? |
| 20 | Schreib meinem Manager, ob er schon mit Anna gesprochen hat | Markus | **Schon mit Anna gesprochen?** / Ich hoffe, dir geht's gut! Ich wollte dich freundlich fragen, ob du schon mit Anna gesprochen hast. | **Kurze Frage zu Anna** / Ich hoffe, es geht Ihnen gut! Haben Sie schon mit Anna gesprochen? |
| 21 | Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist | Markus | **Vertrag unterschrieben?** / Ich hoffe, dir geht's gut! Ich wollte kurz wegen der Vertrag schon unterschrieben ist nachfragen. | **Kurze Frage: Vertrag** / Ich hoffe, es geht Ihnen gut! Ist der Vertrag schon unterschrieben? |
| 22 | Sag Markus Bescheid, dass ich morgen später komme | Markus | **Morgen später komme** / Ich hoffe, dir geht's gut! Ich morgen später komme. | **Verspätung** / Ich hoffe, es geht Ihnen gut! Ich wollte Ihnen kurz Bescheid geben, dass ich morgen später komme. |
| 23 | Frag Pia, ob Donnerstag 9 Uhr auch geht | Pia | **Pia, ob Donnerstag 9 Uhr** / Ich hoffe, dir geht's gut! Ich wollte kurz wegen Pia, ob Donnerstag 9 Uhr auch geht nachfragen. | **Kurze Frage: Donnerstag 9 Uhr** / Ich hoffe, dir geht's gut! Geht Donnerstag 9 Uhr auch? |
| 24 | Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann | Pia | **Mittwoch erst ab 16 Uhr** / Ich hoffe, dir geht's gut! Ich kann am Mittwoch erst um 16 Uhr. | **Mittwoch erst um 16 Uhr** / Ich hoffe, dir geht's gut! Ich wollte dir kurz Bescheid geben, dass ich am Mittwoch erst um 16 Uhr kann. |
| 25 | Frag Markus, ob er mir den Vertrag schicken kann | Markus | **Markus, ob er mir den?** / Ich hoffe, dir geht's gut! Ich wollte dich freundlich fragen, ob Markus, ob du mir den Vertrag schicken kannst. | **Kurze Frage: Vertrag** / Ich hoffe, es geht Ihnen gut! Könnten Sie mir den Vertrag bitte schicken? |
| 26 | Gib Anna Bescheid, dass das Training ausfällt | Anna | **Training ausfällt** / Ich hoffe, dir geht's gut! Ich wollte kurz wegen das Training ausfällt nachfragen. | **Training** / Ich hoffe, dir geht's gut! Ich wollte dir kurz Bescheid geben, dass das Training ausfällt. |
| 27 | Schreib Tom, ob er schon mit Markus gesprochen hat | Tom | **Schon mit Markus gesprochen?** / Ich hoffe, dir geht's gut! Ich wollte dich freundlich fragen, ob du schon mit Markus gesprochen hast. | **Kurze Frage zu Markus** / Ich hoffe, es geht Ihnen gut! Haben Sie schon mit Markus gesprochen? |

Reading the BEFORE column by hand, 14 of the 27 bodies are wrong or garbled (e.g. #1, #4, #5, #9, #11, #13, #17–19, #21–23, #25–26) and about 20 subjects are bad. A crude automated validator catches only 6 of those 27, because it cannot see grammar errors like "ob Markus, ob du mir…". After the fallback, 0/27 bodies are wrong by hand reading; some subjects are only adequate (#11 "Quick question: Thursday at 9 works").
