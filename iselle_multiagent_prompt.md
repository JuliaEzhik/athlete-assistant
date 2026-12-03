Refactor the assistant into a manager + specialist agent architecture. Keep all existing features, UI and data; change only how requests are routed and executed.

1. Iselle (manager / router) – the only agent the user talks to.
   - Receives every chat message + context (user tz Europe/Berlin, today's date, recent chat turns).
   - Uses Gemini (Firebase AI Logic) function calling with ONE tool per specialist: delegate_scheduler, delegate_mail, delegate_briefing, answer_directly.
   - Interprets casual, short, misspelled or mixed-language requests (EN/DE/RU). If required info is missing, asks ONE short clarifying question.
   - Combines specialist results into one reply in Iselle's voice, plus action cards.
   - Is the only one allowed to request user approval.

2. Specialists – each is a separate module in /agents/<name>/ with its own system prompt, its own allowed tools, and a typed input/output (zod schemas):
   - scheduler: find_free_slots, check_overlap, propose_meeting, move_meeting, cancel_meeting, set_reminder. Reads unified calendar from Firestore; never writes without an approved action card.
   - mail: triage_to_bucket (4 buckets), summarize_thread, draft_reply, draft_followup_nudge, track_reply. Never sends; returns drafts for Approve & send / Edit / Snooze.
   - briefing: daily_briefing (morning plan style), meeting_prep (interview-briefing style).
   - Specialists never call each other; only Iselle orchestrates. Least privilege: a specialist cannot call tools outside its list (enforce in code, not only in the prompt).

3. Teacher (background, not user-facing)
   - Triggered when the user corrects, edits, rejects or moves something (bucket move, edited draft, rejected slot, "no, I meant…").
   - Logs {agent, input, output, correction} to users/{uid}/feedback.
   - Periodically (Cloud Function, e.g. nightly or after 5 new corrections) turns them into short rules / few-shot examples stored in users/{uid}/agentMemory/{agent}, which are appended to that specialist's system prompt. Then goes idle ("sleeps").
   - Show a small "Iselle learned: …" note in Settings with a delete button per rule.

4. Orchestration in plain TypeScript (no heavy agent framework):
   - orchestrator.ts: route → call specialist(s) → validate output → build action cards → return.
   - Max 1 hop (Iselle → specialist → back). Timeout + one retry per call; on failure Iselle replies gracefully.
   - Log every step (agent, tool, latency, tokens) to users/{uid}/agentLogs for debugging.

5. UI
   - Each action card shows a small badge "Iselle → Scheduler" / "→ Mail" / "→ Briefing".
   - Optional dev panel (toggle in Settings) showing the routing trace for the last message.

6. Security & multi-user: keep users/{uid} scoping, server-side tokens, approval for every write/send/delete. Specialists run in Cloud Functions, never with client-side tokens.

7. Tests
   - 30+ routing tests (varied phrasings, typos, EN/DE/RU, one-word asks) → expected specialist + tool.
   - Permission tests: mail agent cannot call calendar tools, etc.
   - Teacher test: a correction produces a rule that changes the next output.

8. Demo: add 30 s showing one request split across agents ("find a slot with Anna tomorrow and draft her an invite") and one correction the Teacher learns from.

Do it in small milestones, run the tests after each, and summarize what changed.
