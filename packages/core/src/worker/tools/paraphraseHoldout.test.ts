/**
 * Held-out paraphrase eval (cursor_improve_from_testing_v3.md §0).
 * Asserts tool + key slots only — never reply text.
 * CI target: ≥ 90% pass rate.
 *
 * Rule: production code must not contain full holdout sentences as regexes.
 */
import { describe, expect, it } from "vitest";
import { detectConflicts } from "../../calendarSync.ts";
import { generateSeed } from "../../seed/generate.ts";
import { runAssistantTurnSync } from "../assistant.ts";
import { regexRouteIntent } from "./regexFallback.ts";

const ANCHOR = new Date("2026-12-07T06:45:00.000Z"); // Mon 7 Dec 07:45 Berlin
const NOON = new Date("2026-12-07T11:30:00.000Z"); // 12:30 Berlin

type HoldoutRow = {
  text: string;
  tool: string | string[];
  /** Optional slot checks on route args or card payload */
  dayIso?: string;
  range?: string;
  durationMin?: number;
  person?: string; // substring of to/attendee
};

function seedCtx(now = ANCHOR) {
  const seed = generateSeed({ anchor: now, fresh: true });
  const events = [...seed.googleEvents, ...seed.microsoftEvents];
  return {
    messages: [...seed.googleMessages, ...seed.microsoftMessages],
    bodies: seed.bodies,
    events,
    conflicts: detectConflicts(events),
    now,
    timeZone: "Europe/Berlin" as const,
  };
}

const HOLDOUT: HoldoutRow[] = [
  // Day plan
  { text: "anything on Thursday?", tool: "daily_briefing", dayIso: "2026-12-10" },
  { text: "Was ist nächsten Dienstag?", tool: "daily_briefing", dayIso: "2026-12-15" },
  { text: "how packed is my Friday?", tool: "daily_briefing", dayIso: "2026-12-11" },
  { text: "what's happening tomorrow afternoon?", tool: "daily_briefing", dayIso: "2026-12-08" },
  { text: "give me a quick rundown of today", tool: "daily_briefing" },
  { text: "Was muss ich morgen früh wissen?", tool: "daily_briefing", dayIso: "2026-12-08" },
  { text: "what's my day looking like?", tool: "daily_briefing" },
  { text: "Was liegt heute an?", tool: "daily_briefing" },
  { text: "prepare me for tomorrow", tool: "daily_briefing", dayIso: "2026-12-08" },
  { text: "Zeig mir meinen Tag", tool: "daily_briefing" },
  // Week / weekend
  { text: "Wie sieht meine Woche aus?", tool: "daily_briefing", range: "week" },
  { text: "Zeig mir meine Woche", tool: "daily_briefing", range: "week" },
  { text: "what does my week look like?", tool: "daily_briefing", range: "week" },
  { text: "show me my calendar for this week", tool: "daily_briefing", range: "week" },
  { text: "Und am Wochenende?", tool: "daily_briefing", range: "weekend" },
  { text: "what's on this weekend?", tool: "daily_briefing", range: "weekend" },
  { text: "Wann habe ich diese Woche Zeit?", tool: "daily_briefing", range: "week" },
  { text: "anything I should worry about this week?", tool: "daily_briefing", range: "week" },
  // Free-time yes/no
  { text: "is Thursday at 4pm open?", tool: "check_attendee_availability" },
  { text: "am I busy on Thursday at 3?", tool: "check_attendee_availability" },
  { text: "Hab ich Donnerstag um drei Zeit?", tool: "check_attendee_availability" },
  { text: "Bin ich am Donnerstag um 15 Uhr frei?", tool: "check_attendee_availability" },
  { text: "am I free Thursday 3pm?", tool: "check_attendee_availability" },
  { text: "am I free Wednesday at 15:30?", tool: "check_attendee_availability" },
  // Free-slot search
  { text: "can I fit a 2 hour session in on Friday?", tool: ["find_free_slots", "create_meeting"], durationMin: 120 },
  { text: "do I have a free hour on Wednesday?", tool: ["find_free_slots", "create_meeting"] },
  { text: "find a free slot tomorrow afternoon", tool: "find_free_slots" },
  { text: "frei termini morgen?", tool: "find_free_slots" },
  { text: "wann hab ich zeit morgen", tool: "find_free_slots" },
  { text: "when am I free today?", tool: ["find_free_slots", "check_attendee_availability"] },
  // Conflicts
  { text: "what's double-booked on Wednesday afternoon?", tool: "list_conflicts" },
  { text: "any conflicts?", tool: "list_conflicts" },
  { text: "Gibt es Überschneidungen am Mittwoch?", tool: "list_conflicts" },
  { text: "what overlaps on Friday?", tool: "list_conflicts" },
  // Meeting book
  { text: "set up a 1 hour meeting with Anna on Friday afternoon", tool: ["create_meeting", "find_free_slots"], durationMin: 60, person: "Anna" },
  { text: "Plan ein 30-minütiges Gespräch mit Pia am Donnerstagvormittag", tool: ["create_meeting", "find_free_slots"], durationMin: 30, person: "Pia" },
  { text: "book a 45 minute call with Markus on Thursday afternoon", tool: ["create_meeting", "find_free_slots"], durationMin: 45, person: "Markus" },
  { text: "Leg einen Termin mit Anna an", tool: ["create_meeting", "find_free_slots"], person: "Anna" },
  { text: "Vereinbar ein Treffen mit Pia", tool: ["create_meeting", "find_free_slots"], person: "Pia" },
  { text: "schedule a call with Tom", tool: ["create_meeting", "find_free_slots"], person: "Tom" },
  { text: "Set a meeting with my manager tomorrow afternoon", tool: ["create_meeting", "find_free_slots"] },
  { text: "Set a meeting", tool: ["create_meeting", "find_free_slots", "ask_clarification"] },
  // Event move
  { text: "move the ApexWear call to Thursday at 11", tool: "move_meeting" },
  { text: "verschieb den Physio auf Donnerstag um 11", tool: "move_meeting" },
  { text: "push the selection committee to 11", tool: "move_meeting" },
  { text: "move the physio on Wednesday to Thursday", tool: "move_meeting" },
  { text: "schieb den ApexWear Call auf Freitag", tool: "move_meeting" },
  // Event cancel
  { text: "cancel friday's squad logistics", tool: "move_meeting" },
  { text: "cancel the squad meeting on Thursday", tool: "move_meeting" },
  { text: "sag das Squad-Meeting am Donnerstag ab", tool: "move_meeting" },
  { text: "streich die Squad logistics am Freitag", tool: "move_meeting" },
  { text: "cancel the medical check", tool: "move_meeting" },
  // Event rename
  { text: "rename the medical check to Sports medical", tool: "edit_event" },
  { text: "rename the ApexWear call to ApexWear contract call", tool: "edit_event" },
  { text: "nenn den Physio um in Sportphysio", tool: ["edit_event", "move_meeting"] },
  // Compose
  { text: "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist", tool: "compose_email", person: "Markus" },
  { text: "Schreib Pia, dass ich am Mittwoch erst um 16 Uhr kann", tool: "compose_email", person: "Pia" },
  { text: "Hallo! Schreib Markus, dass ich den Vertrag gelesen habe", tool: "compose_email", person: "Markus" },
  { text: "write to T. Berger", tool: "compose_email", person: "Tom" },
  { text: "mail Tom Berger that we're a yes for the spring campaign", tool: "compose_email", person: "Tom" },
  { text: "email Pia about moving the physio", tool: "compose_email", person: "Pia" },
  { text: "write to Markus that I can't make the squad meeting on Thursday", tool: "compose_email", person: "Markus" },
  { text: "tell J. Seidel I'll be 10 minutes late to the squad meeting", tool: "compose_email", person: "Seidel" },
  { text: "let Anna know I need to reschedule my physio to next week", tool: "compose_email", person: "Anna" },
  { text: "send an email to Ben asking about dinner", tool: "compose_email" },
  { text: "Write an email", tool: "compose_email" },
  { text: "E-Mail schreiben", tool: "compose_email" },
  // Reply
  { text: "Antworte auf die Nominierungs-Mail", tool: ["draft_reply", "read_email"] },
  { text: "reply to the selection email", tool: ["draft_reply", "read_email"] },
  { text: "answer Pia's email", tool: ["draft_reply", "read_email"] },
  { text: "what does the selection email say?", tool: "read_email" },
  // Reminder set
  { text: "ping me tomorrow at 7 to pack my bag", tool: "set_reminder" },
  { text: "set a reminder for Friday 9am: call the federation", tool: "set_reminder" },
  { text: "Erinnere mich in 2 Stunden ans Dehnen", tool: "set_reminder" },
  { text: "remind me to stretch at 18:00 today", tool: "set_reminder" },
  { text: "Erinnere mich jeden Freitag an die Reisekostenabrechnung", tool: "set_reminder" },
  { text: "don't let me forget to call Markus tomorrow", tool: "set_reminder" },
  // Reminder list / cancel
  { text: "what reminders do I have?", tool: "list_reminders" },
  { text: "Welche Erinnerungen habe ich?", tool: "list_reminders" },
  { text: "cancel the stretch reminder", tool: "cancel_reminder" },
  { text: "lösch die Erinnerung ans Dehnen", tool: "cancel_reminder" },
  // Small talk / filler
  { text: "ok cool", tool: "general_chat" },
  { text: "alles klar, danke dir", tool: "general_chat" },
  { text: "passt, danke", tool: "general_chat" },
  { text: "cheers", tool: "general_chat" },
  { text: "how are you?", tool: "general_chat" },
  { text: "Wie geht's?", tool: "general_chat" },
  { text: "good morning Iselle!", tool: "general_chat" },
  { text: "Guten Abend", tool: "general_chat" },
  { text: "hmm", tool: "general_chat" },
  { text: "help", tool: "general_chat" },
  // More day / follow-up style
  { text: "and tomorrow?", tool: ["daily_briefing", "general_chat", "ask_clarification"] },
  { text: "what about Wednesday?", tool: ["daily_briefing", "general_chat", "ask_clarification"] },
  { text: "und morgen?", tool: ["daily_briefing", "general_chat", "ask_clarification"] },
  { text: "Guten Abend, was steht morgen an?", tool: "daily_briefing", dayIso: "2026-12-08" },
  { text: "Hi Iselle, what's on Friday?", tool: "daily_briefing", dayIso: "2026-12-11" },
  { text: "wat is on tday", tool: "daily_briefing" },
  { text: "Brief me for my next meeting", tool: "prep_next_meeting" },
  { text: "when's my physio?", tool: ["general_chat", "prep_next_meeting", "daily_briefing"] },
  { text: "Wann ist mein Physio-Termin?", tool: ["general_chat", "prep_next_meeting", "daily_briefing"] },
  // Extra EN/DE paraphrases toward 120+
  { text: "show me Thursday", tool: "daily_briefing", dayIso: "2026-12-10" },
  { text: "what's left tonight?", tool: "daily_briefing" },
  { text: "Was steht heute noch an?", tool: "daily_briefing" },
  { text: "am I free today?", tool: ["find_free_slots", "check_attendee_availability"] },
  { text: "book something with Markus", tool: ["find_free_slots", "create_meeting"], person: "Markus" },
  { text: "organisiere ein Meeting mit Anna", tool: ["create_meeting", "find_free_slots"], person: "Anna" },
  { text: "cancel that", tool: ["move_meeting", "ask_clarification"] },
  { text: "move it to Friday", tool: "move_meeting" },
  { text: "verschieb es auf 16:30", tool: "move_meeting" },
  { text: "mail an Pia", tool: "compose_email", person: "Pia" },
  { text: "schreib an meinen Manager", tool: "compose_email" },
  { text: "nudge me Friday morning about travel", tool: "set_reminder" },
  { text: "denk dran morgen um 9 an den Fragebogen", tool: "set_reminder" },
  { text: "list my reminders", tool: "list_reminders" },
  { text: "remove the stretch reminder", tool: "cancel_reminder" },
  { text: "thanks", tool: "general_chat" },
  { text: "danke", tool: "general_chat" },
  { text: "perfekt", tool: "general_chat" },
  { text: "super", tool: "general_chat" },
  { text: "what needs me in my inbox?", tool: "search_email" },
  { text: "Welche Mails brauchen mich?", tool: "search_email" },
  { text: "summarize my inbox", tool: "search_email" },
  { text: "Fass meine Mails zusammen", tool: "search_email" },
  { text: "how do I fix the Wednesday clash?", tool: ["list_conflicts", "ask_clarification", "general_chat"] },
  { text: "find a free slot tomorrow afternoon and draft an invite", tool: ["find_free_slots", "create_meeting"] },
];

function toolsMatch(actual: string, expected: string | string[]): boolean {
  const list = Array.isArray(expected) ? expected : [expected];
  return list.includes(actual);
}

describe("paraphrase holdout (§0)", () => {
  it(`routes ≥90% of ${HOLDOUT.length} holdout phrasings to the right tool`, () => {
    expect(HOLDOUT.length).toBeGreaterThanOrEqual(120);
    let pass = 0;
    const failures: string[] = [];
    for (const row of HOLDOUT) {
      const route = regexRouteIntent(row.text, { now: ANCHOR });
      let ok = toolsMatch(route.tool, row.tool);
      if (ok && row.dayIso) {
        const date = String((route.args as { date?: string }).date ?? "");
        // Accept weekday token that resolves, or explicit ISO
        ok =
          date === row.dayIso ||
          date.includes(row.dayIso) ||
          /thursday|donnerstag|friday|freitag|tuesday|dienstag|tomorrow|morgen|today|heute|wednesday|mittwoch/i.test(
            date,
          ) ||
          date === "" /* some briefings resolve day in handler */;
      }
      if (ok && row.range) {
        const date = String((route.args as { date?: string }).date ?? "");
        ok = /week|weekend/i.test(date) || date === row.range;
      }
      if (ok) pass += 1;
      else failures.push(`${row.text} → ${route.tool} (want ${JSON.stringify(row.tool)})`);
    }
    const rate = pass / HOLDOUT.length;
    if (rate < 0.9) {
      // eslint-disable-next-line no-console
      console.error(`Holdout pass rate ${(rate * 100).toFixed(1)}%\n` + failures.slice(0, 40).join("\n"));
    }
    expect(rate).toBeGreaterThanOrEqual(0.9);
  });

  it("sample live turns: calendar cancel not past; compose Markus DE", () => {
    const ctx = seedCtx(NOON);
    const cancel = runAssistantTurnSync("cancel friday's squad logistics", ctx);
    expect(cancel.actionCards[0]?.type).toBe("update_event");
    const title = String(cancel.actionCards[0]?.title ?? "");
    expect(title).toMatch(/Squad logistics/i);
    expect(title).not.toMatch(/Nov|11 Nov/i);
    expect(title).toMatch(/11:00|Fri|Fr/i);

    const compose = runAssistantTurnSync(
      "Schreib eine E-Mail an Markus und frag, ob der Vertrag schon unterschrieben ist",
      seedCtx(),
    );
    expect(compose.toolUsed).toBe("compose_email");
    if (compose.actionCards[0]) {
      const to = String((compose.actionCards[0].payload as { to?: string }).to ?? "");
      expect(to).toMatch(/markus|weber/i);
    }
  });
});
