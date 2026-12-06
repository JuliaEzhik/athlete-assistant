/**
 * Curated EN/DE understand_turn examples (v4 §2). Max 24.
 * Merged ahead of fewShotFromIntentLog when the understand_v2 prompt is wired.
 */
import type { Understanding } from "./tools/planFromUnderstanding.ts";

export interface UnderstandFewShot {
  user: string;
  understand: Understanding;
}

export const UNDERSTAND_FEW_SHOTS: UnderstandFewShot[] = [
  {
    user: "drop Pia a line that I'm running 5 minutes late",
    understand: {
      intent: "compose_email",
      continuation: "new_request",
      confidence: 0.92,
      language: "en",
      slots: {
        person: [{ name: "Pia" }],
        body_points: ["I'm running 5 minutes late"],
      },
    },
  },
  {
    user: "Sag Markus Bescheid, dass ich morgen später komme",
    understand: {
      intent: "compose_email",
      continuation: "new_request",
      confidence: 0.92,
      language: "de",
      slots: {
        person: [{ name: "Markus" }],
        body_points: ["ich komme morgen später"],
        reply_language: "de",
      },
    },
  },
  {
    user: "Frag Pia, ob Donnerstag 9 Uhr auch geht",
    understand: {
      intent: "compose_email",
      continuation: "new_request",
      confidence: 0.9,
      language: "de",
      slots: {
        person: [{ name: "Pia" }],
        body_points: ["Geht Donnerstag 9 Uhr auch?"],
        reply_language: "de",
      },
    },
  },
  {
    user: "grab 45 minutes with Markus on thursday morning",
    understand: {
      intent: "book_meeting",
      continuation: "new_request",
      confidence: 0.93,
      language: "en",
      slots: {
        person: [{ name: "Markus", role: "manager" }],
        daypart: "morning",
        duration_minutes: 45,
        date: "thursday",
      },
    },
  },
  {
    user: "Mach mir einen Termin mit Anna am Freitag, eine Stunde",
    understand: {
      intent: "book_meeting",
      continuation: "new_request",
      confidence: 0.93,
      language: "de",
      slots: {
        person: [{ name: "Anna" }],
        date: "friday",
        duration_minutes: 60,
      },
    },
  },
  {
    user: "sag das Training am Freitag ab",
    understand: {
      intent: "cancel_event",
      continuation: "new_request",
      confidence: 0.94,
      language: "de",
      slots: {
        event_ref: { title_hint: "Training", date: "friday" },
      },
    },
  },
  {
    user: "Leg den Medizincheck auf Freitag 14 Uhr",
    understand: {
      intent: "move_event",
      continuation: "new_request",
      confidence: 0.92,
      language: "de",
      slots: {
        event_ref: { title_hint: "medical check" },
        date: "friday",
        time: "14:00",
      },
    },
  },
  {
    user: "move it to 16:30",
    understand: {
      intent: "move_event",
      continuation: "new_request",
      confidence: 0.91,
      language: "en",
      slots: {
        event_ref: { pronoun: true },
        time: "16:30",
      },
    },
  },
  {
    user: "drop the physio session on wednesday",
    understand: {
      intent: "cancel_event",
      continuation: "new_request",
      confidence: 0.9,
      language: "en",
      slots: {
        event_ref: { title_hint: "physio", date: "wednesday" },
      },
    },
  },
  {
    user: "don't let me forget to book the train tomorrow at 18:00",
    understand: {
      intent: "set_reminder",
      continuation: "new_request",
      confidence: 0.94,
      language: "en",
      slots: {
        reminder_text: "Book the train",
        when: "tomorrowT18:00",
      },
    },
  },
  {
    user: "ping me tomorrow at 7 to pack my bag",
    understand: {
      intent: "set_reminder",
      continuation: "new_request",
      confidence: 0.94,
      language: "en",
      slots: {
        reminder_text: "Pack my bag",
        when: "tomorrowT07:00",
      },
    },
  },
  {
    user: "respond to Markus' priorities mail: all good",
    understand: {
      intent: "reply_email",
      continuation: "new_request",
      confidence: 0.93,
      language: "en",
      slots: {
        email_ref: { from_hint: "Markus", topic_hint: "priorities" },
        body_points: ["all good"],
      },
    },
  },
  {
    user: "Antworte auf die Nominierungs-Mail",
    understand: {
      intent: "reply_email",
      continuation: "new_request",
      confidence: 0.9,
      language: "de",
      slots: {
        email_ref: { topic_hint: "Nominierung" },
      },
    },
  },
  {
    user: "auf Deutsch bitte",
    understand: {
      intent: "refine_draft",
      continuation: "refines_open_draft",
      confidence: 0.95,
      language: "de",
      slots: {
        reply_language: "de",
      },
    },
  },
  {
    user: "add that I'd prefer Tuesday",
    understand: {
      intent: "refine_draft",
      continuation: "refines_open_draft",
      confidence: 0.93,
      language: "en",
      slots: {
        body_points: ["I'd prefer Tuesday"],
      },
    },
  },
  {
    user: "Wann hätte ich am Freitag eine Stunde Luft?",
    understand: {
      intent: "free_time",
      continuation: "new_request",
      confidence: 0.92,
      language: "de",
      slots: {
        date: "friday",
        duration_minutes: 60,
      },
    },
  },
  {
    user:
      "Kannst du bitte schauen, ob ich am Donnerstag zwischen 14 und 17 Uhr Zeit habe, und falls ja, ein Treffen mit Anna vorschlagen",
    understand: {
      intent: "availability_check",
      continuation: "new_request",
      confidence: 0.88,
      language: "de",
      slots: {
        date: "thursday",
        time_window: { start: "14:00", end: "17:00" },
        person: [{ name: "Anna" }],
        multi: [
          {
            intent: "availability_check",
            slots: {
              date: "thursday",
              time_window: { start: "14:00", end: "17:00" },
            },
          },
          {
            intent: "book_meeting",
            slots: { person: [{ name: "Anna" }], date: "thursday" },
          },
        ],
      },
    },
  },
  {
    user: "anything I missed today?",
    understand: {
      intent: "recap",
      continuation: "new_request",
      confidence: 0.9,
      language: "en",
      slots: { date: "today" },
    },
  },
  {
    user: "how did today go?",
    understand: {
      intent: "recap",
      continuation: "new_request",
      confidence: 0.88,
      language: "en",
      slots: { date: "today" },
    },
  },
  {
    user: "Kannst du mir sagen, wann mein nächstes Meeting ist?",
    understand: {
      intent: "next_meeting",
      continuation: "new_request",
      confidence: 0.94,
      language: "de",
      slots: {},
    },
  },
  {
    user: "which emails have deadlines this week?",
    understand: {
      intent: "search_email",
      continuation: "new_request",
      confidence: 0.86,
      language: "en",
      slots: {
        email_ref: { topic_hint: "deadlines" },
        range: "week",
      },
    },
  },
  {
    user: "super, merci",
    understand: {
      intent: "smalltalk",
      continuation: "new_request",
      confidence: 0.98,
      language: "en",
      slots: {},
    },
  },
  {
    user: "nope that's all",
    understand: {
      intent: "smalltalk",
      continuation: "new_request",
      confidence: 0.97,
      language: "en",
      slots: {},
    },
  },
];

/** Hard cap for prompt injection (v4 §2). */
export const MAX_UNDERSTAND_FEW_SHOTS = 24;

export function curatedUnderstandFewShots(
  limit = MAX_UNDERSTAND_FEW_SHOTS,
): UnderstandFewShot[] {
  return UNDERSTAND_FEW_SHOTS.slice(0, Math.min(limit, MAX_UNDERSTAND_FEW_SHOTS));
}

/** Compact prompt line: user → understand_turn({…}). */
export function formatUnderstandFewShot(shot: UnderstandFewShot): string {
  return `"${shot.user}" → understand_turn(${JSON.stringify(shot.understand)})`;
}
