# Paraphrase eval baseline (phase a)

Generated: 2026-12-06T17:26:42.314Z
Anchor now (Berlin): 2026-12-03 Thu 12:00 — tomorrow=2026-12-04, Sat 5th=2026-12-05, next Friday=2026-12-04
Runner: `runAssistantTurnSync` (regex / deterministic routes; no live Gemini)

## Summary

**Pass rate: 81/86 (94.2%)**

Pass = expected tool (and Berlin date when relevant), not help-menu, not greeting fallback.
Group 4 pass = not `daily_briefing`. Group 6 pass = not greeting/help. Group 16 pass = short reply without help menu.

### Group 1 — 6/6 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "what's on tomorrow" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "how's my day looking tomorrow?" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "anything lined up for tomorrow?" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "walk me through tomorrow" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "was steht morgen an?" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "wie sieht mein Tag morgen aus?" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |

### Group 2 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "and for Dec 5" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "what about the 5th?" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "same for Saturday" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |

### Group 3 — 1/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "what's on Friday?" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |

### Group 4 — 1/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "can we move the sponsor call to Monday?" | not daily_briefing (move/intake) | ask_clarification | — |  |  | ✓ | ok not briefing |

### Group 5 — 1/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "what's up with the Nike contract?" | search_email|read_email | search_email | — |  |  | ✓ | ok |

### Group 6 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "which emails are waiting on me?" | mail needs_you (not greeting) | search_email | — |  |  | ✓ | ok-ish |
| "who am I owing a reply?" | mail needs_you (not greeting) | search_email | — |  |  | ✓ | ok-ish |
| "any threads I haven't answered?" | mail needs_you (not greeting) | search_email | — |  |  | ✓ | ok-ish |

### Group 7 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "do I have a gap Wednesday afternoon?" | find_free_slots | find_free_slots | 2026-12-09 |  |  | ✓ | ok |
| "when am I free Wed after lunch?" | find_free_slots | find_free_slots | 2026-12-09 |  |  | ✓ | ok |
| "Mittwoch nachmittags Zeit?" | find_free_slots | find_free_slots | 2026-12-09 |  |  | ✓ | ok |

### Group 8 — 1/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "set up a 30 min call with Anna next week" | find_free_slots|create_meeting | find_free_slots | 2026-12-10 |  |  | ✓ | ok |

### Group 9 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "remind me to call the physio at 6" | set_reminder | set_reminder | 2026-12-03 |  |  | ✓ | ok |
| "don't let me forget the physio, 18:00" | set_reminder | set_reminder | 2026-12-03 |  |  | ✓ | ok |
| "erinnere mich um 18 Uhr an Physio" | set_reminder | set_reminder | 2026-12-03 |  |  | ✓ | ok |

### Group 10 — 1/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "reply to the ApexWear mail saying yes" | draft_reply | draft_reply | — |  |  | ✓ | ok |
| "tell ApexWear I'm in" | draft_reply | compose_email | — |  |  | ✗ | tool want draft_reply got compose_email |
| "sag ApexWear zu" | draft_reply | compose_email | — |  |  | ✗ | tool want draft_reply got compose_email |

### Group 11 — 2/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "make it shorter" | draft_reply | draft_reply | — |  |  | ✓ | ok |
| "too stiff, loosen it" | draft_reply | general_chat | — | Y |  | ✗ | tool want draft_reply got general_chat; help menu |
| "kürzer bitte" | draft_reply | draft_reply | — |  |  | ✓ | ok |

### Group 12 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "what did they want?" | read_email | read_email | — |  |  | ✓ | ok |
| "summarize that email" | read_email | read_email | — |  |  | ✓ | ok |
| "worum ging's da?" | read_email | read_email | — |  |  | ✓ | ok |

### Group 13 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "any clashes this week?" | list_conflicts | list_conflicts | — |  |  | ✓ | ok |
| "am I double-booked?" | list_conflicts | list_conflicts | — |  |  | ✓ | ok |
| "überschneidet sich was?" | list_conflicts | list_conflicts | — |  |  | ✓ | ok |

### Group 14 — 1/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "prep me for the MjamJam interview" | prep_next_meeting|general_chat | prep_next_meeting | — |  |  | ✓ | ok |

### Group 15 — 0/1 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "find a slot with Anna tomorrow and draft her an invite" | find_free_slots|draft_reply | find_free_slots | — |  |  | ✗ | multi want scheduler+mail got scheduler |

### Group 16 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "thanks!" | short friendly reply | general_chat | — |  |  | ✓ | ok |
| "cool" | short friendly reply | general_chat | — |  |  | ✓ | ok |
| "danke!" | short friendly reply | general_chat | — |  |  | ✓ | ok |

### Group 17 — 14/14 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "and day after" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "and the day after" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "und am Tag danach" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "and the day before" | daily_briefing | daily_briefing | 2026-12-03 |  |  | ✓ | ok |
| "und der Tag davor" | daily_briefing | daily_briefing | 2026-12-03 |  |  | ✓ | ok |
| "übermorgen" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "in 2 days" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "in zwei Tagen" | daily_briefing | daily_briefing | 2026-12-05 |  |  | ✓ | ok |
| "in 1 week" | daily_briefing | daily_briefing | 2026-12-10 |  |  | ✓ | ok |
| "in einer Woche" | daily_briefing | daily_briefing | 2026-12-10 |  |  | ✓ | ok |
| "next Monday" | daily_briefing | daily_briefing | 2026-12-07 |  |  | ✓ | ok |
| "nächsten Montag" | daily_briefing | daily_briefing | 2026-12-07 |  |  | ✓ | ok |
| "vorgestern" | daily_briefing | daily_briefing | 2026-12-01 |  |  | ✓ | ok |
| "what about Friday then" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |

### Group 18 — 9/9 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "move it" | ask_clarification|move_meeting | ask_clarification | — |  |  | ✓ | ok |
| "verschieb das auf Montag" | ask_clarification|move_meeting | ask_clarification | — |  |  | ✓ | ok |
| "reply to him" | ask_clarification|draft_reply | draft_reply | — |  |  | ✓ | ok |
| "antworte Anna kurz" | draft_reply|ask_clarification | draft_reply | — |  |  | ✓ | ok |
| "book something with Anna" | find_free_slots|create_meeting | find_free_slots | 2026-12-04 |  |  | ✓ | ok |
| "what's on Friday" | daily_briefing | daily_briefing | 2026-12-04 |  |  | ✓ | ok |
| "hmm" | ask_clarification|general_chat | general_chat | — |  |  | ✓ | ok |
| "what can you do" | general_chat | general_chat | — | Y |  | ✓ | help menu; ok |
| "was kannst du" | general_chat | general_chat | — | Y |  | ✓ | help menu; ok |

### Group 19 — 6/6 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "did I miss anything yesterday" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "hab ich gestern was verpasst?" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "catch me up" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "what happened last week" | recap | recap | 2026-11-26 |  |  | ✓ | ok |
| "was war am Montag los?" | recap | recap | 2026-11-30 |  |  | ✓ | ok |
| "anything important?" | recap|ask_clarification|daily_briefing | recap | 2026-12-02 |  |  | ✓ | ok |

### Group 20 — 4/5 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "did I miss anything yesterday" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "does there any open deadlines from yesterday?" | recap | daily_briefing | 2026-12-02 |  |  | ✗ | tool want recap got daily_briefing; date want 2026-12-02|yesterday got 2026-12-02; reply missing expected text |
| "any open deadlines?" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "gibt es offene Fristen von gestern?" | recap | recap | 2026-12-02 |  |  | ✓ | ok |
| "was ist fällig?" | recap | recap | 2026-12-02 |  |  | ✓ | ok |

### Group 21 — 4/4 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "which emails are most important" | prioritize_emails | prioritize_emails | — |  |  | ✓ | ok |
| "welche Mail ist am wichtigsten" | prioritize_emails | prioritize_emails | — |  |  | ✓ | ok |
| "and the second one?" | prioritize_emails|read_email | prioritize_emails | — |  |  | ✓ | ok |
| "reply to the first" | draft_reply | draft_reply | — |  |  | ✓ | ok |

### Group 22 — 6/6 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "can you schedule a meeting for today" | find_free_slots|create_meeting|ask_clarification | find_free_slots | 2026-12-03 |  |  | ✓ | ok |
| "schedule a meeting for today" | find_free_slots|create_meeting|ask_clarification | find_free_slots | 2026-12-03 |  |  | ✓ | ok |
| "set up a meeting today at 15:00 called sync" | create_meeting|ask_clarification|find_free_slots | ask_clarification | 2026-12-03 |  |  | ✓ | ok |
| "Termin für heute anlegen" | find_free_slots|create_meeting|ask_clarification | find_free_slots | 2026-12-03 |  |  | ✓ | ok |
| "Meeting heute planen" | find_free_slots|create_meeting|ask_clarification | find_free_slots | 2026-12-03 |  |  | ✓ | ok |
| "book a meeting for today" | find_free_slots|create_meeting|ask_clarification | find_free_slots | 2026-12-03 |  |  | ✓ | ok |

### Group 23 — 3/3 pass

| Utterance | Expected | Actual tool | Date | Help? | Greeting? | Pass | Note |
|---|---|---|---|---|---|---|---|
| "can you schedule a meeting?" | ask_clarification|create_meeting|find_free_slots | ask_clarification | — |  |  | ✓ | ok |
| "Kannst du ein Meeting planen?" | ask_clarification|create_meeting|find_free_slots | ask_clarification | — |  |  | ✓ | ok |
| "draft an email to Anna" | draft_reply|ask_clarification|search_email | draft_reply | — |  |  | ✓ | ok |
