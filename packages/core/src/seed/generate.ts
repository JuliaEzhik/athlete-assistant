import type { MessageBucket, NormalizedEvent, NormalizedMessage } from "../schemas.ts";
import type { RelativeEvent, RelativeMessage, SeedBundle, SeedMeta } from "./types.ts";

const TZ = "Europe/Berlin";
const GOOGLE = "acc_google";
const MS = "acc_microsoft";
const AVA = "ava@lindgren-sport.example";
const AVA_MS = "ava.lindgren@federation-sport.example";
const MANAGER = "markus@weber-mgmt.example";

function atDay(anchor: Date, dayOffset: number, hour = 9, minute = 0): Date {
  const d = new Date(anchor);
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + dayOffset);
  // Store as UTC approximating Berlin business hours for the demo
  d.setUTCHours(hour - 1, minute, 0, 0);
  return d;
}

function iso(d: Date): string {
  return d.toISOString();
}

function materializeMessage(m: RelativeMessage, anchor: Date): NormalizedMessage {
  const received = atDay(anchor, m.dayOffset, m.receivedHour ?? 9);
  const { dayOffset: _d, receivedHour: _h, body: _b, expectedBucket: _e, tags: _t, ...rest } = m;
  return { ...rest, receivedAt: iso(received) };
}

function materializeEvent(e: RelativeEvent, anchor: Date): NormalizedEvent {
  const start = atDay(anchor, e.dayOffset, Math.floor(e.startHour), Math.round((e.startHour % 1) * 60));
  const end = new Date(start.getTime() + e.durationHours * 3600_000);
  const lastMod = atDay(anchor, e.lastModifiedDayOffset ?? e.dayOffset - 1, 10);
  const {
    dayOffset: _d,
    startHour: _s,
    durationHours: _dur,
    lastModifiedDayOffset: _lm,
    tags: _t,
    icsMethod: _m,
    ...rest
  } = e;
  return { ...rest, start: iso(start), end: iso(end), lastModified: iso(lastMod) };
}

function icsFor(event: NormalizedEvent, method: "REQUEST" | "CANCEL" = "REQUEST"): string {
  const dt = (s: string) => s.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Chief Demo//EN",
    "METHOD:" + method,
    "BEGIN:VEVENT",
    `UID:${event.iCalUID}`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${dt(event.lastModified)}`,
    `DTSTART:${dt(event.start)}`,
    `DTEND:${dt(event.end)}`,
    `SUMMARY:${event.title}`,
    event.location ? `LOCATION:${event.location}` : "",
    event.organizer ? `ORGANIZER:mailto:${event.organizer}` : "",
    `STATUS:${event.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

function buildGoogleMessages(): RelativeMessage[] {
  const msgs: RelativeMessage[] = [];

  // —— Jury edge cases (carefully written) ——
  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_deadline_hidden",
    threadId: "g_thr_apex_offer",
    from: "t.berger@apexwear.example",
    to: [AVA],
    cc: [MANAGER],
    subject: "ApexWear spring campaign — quick thoughts",
    snippet: "Loved your last race. If you are free to chat about a spring campaign…",
    hasAttachments: true,
    labels: ["INBOX", "IMPORTANT"],
    isDeletedAtSource: false,
    dayOffset: -2,
    receivedHour: 8,
    expectedBucket: "needs_you",
    tags: ["deadline-hidden", "sponsor", "en", "jury"],
    body: `Hi Ava,\n\nLoved your last race. If you are free to chat about a spring campaign we have a concept ready.\n\nNo rush to reply today — but please note the brand board needs a yes/no by Friday 17:00 CET or the slot goes to another athlete.\n\nBest,\nTom Berger\nApexWear Partnerships`,
  });

  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_polite_no_action",
    threadId: "g_thr_fan_thanks",
    from: "mira.s@fanmail.example",
    to: [AVA],
    cc: [],
    subject: "Danke für die Inspiration",
    snippet: "Ich wollte mich nur bedanken — keine Antwort nötig.",
    hasAttachments: false,
    labels: ["INBOX"],
    isDeletedAtSource: false,
    dayOffset: -1,
    receivedHour: 19,
    expectedBucket: "no_action",
    tags: ["no-action-polite", "de", "jury"],
    body: `Liebe Ava,\n\nvielen Dank für dein Rennen am Wochenende. Ich wollte mich nur bedanken — keine Antwort nötig.\n\nAlles Gute\nMira`,
  });

  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_spam_lookalike",
    threadId: "g_thr_spam",
    from: "partnerships@apexwear-brands.example",
    to: [AVA],
    cc: [],
    subject: "ApexWear partnership confirmation — wire details",
    snippet: "Please confirm your bank details to release the sponsorship fee…",
    hasAttachments: false,
    labels: ["INBOX"],
    isDeletedAtSource: false,
    dayOffset: -1,
    receivedHour: 11,
    expectedBucket: "no_action",
    tags: ["spam-lookalike", "en", "jury"],
    body: `Dear Athlete,\n\nPlease confirm your bank details to release the sponsorship fee within 12 hours.\nClick http://apexwear-brands.example/wire\n\nFinance Desk`,
  });

  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_followup_out",
    threadId: "g_thr_media_interview",
    from: AVA,
    to: ["elena.krueger@mediahaus.example"],
    cc: [MANAGER],
    subject: "Re: Interview window next week",
    snippet: "Hi Elena — Tuesday 16:00 still works on my side. Can you confirm?",
    hasAttachments: false,
    labels: ["SENT"],
    isDeletedAtSource: false,
    dayOffset: -5,
    receivedHour: 15,
    expectedBucket: "no_action",
    tags: ["followup-thread", "en", "jury", "outbound"],
    body: `Hi Elena,\n\nTuesday 16:00 still works on my side. Can you confirm the studio address?\n\nAva`,
  });

  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_followup_reply",
    threadId: "g_thr_media_interview",
    from: "elena.krueger@mediahaus.example",
    to: [AVA],
    cc: [MANAGER],
    subject: "Re: Interview window next week",
    snippet: "Confirmed — Tuesday 16:00 at Studio B, Tumblingerstr. 12.",
    hasAttachments: false,
    labels: ["INBOX"],
    isDeletedAtSource: false,
    dayOffset: 0,
    receivedHour: 9,
    expectedBucket: "quick_reply",
    tags: ["followup-thread", "reply-arrived", "en", "jury"],
    body: `Hi Ava,\n\nConfirmed — Tuesday 16:00 at Studio B, Tumblingerstr. 12. We'll keep it to 25 minutes.\n\nElena`,
  });

  msgs.push({
    source: "google",
    accountId: GOOGLE,
    sourceMessageId: "g_msg_manager_contract",
    threadId: "g_thr_hydro_contract",
    from: "legal@hydrofuel.example",
    to: [AVA, MANAGER],
    cc: [],
    subject: "HydroFuel rider agreement v3",
    snippet: "Attached is v3 for review. Markus — please flag clauses 4 and 9.",
    hasAttachments: true,
    labels: ["INBOX"],
    isDeletedAtSource: false,
    dayOffset: -3,
    receivedHour: 10,
    expectedBucket: "needs_manager",
    tags: ["sponsor", "contract", "en"],
    body: `Hello Ava and Markus,\n\nAttached is v3 for review. Markus — please flag clauses 4 (image rights) and 9 (termination).\nWe need redlines by next Wednesday.\n\nHydroFuel Legal`,
  });

  // Sponsors / media / website / private / newsletters — volume
  const sponsors = [
    ["HydroFuel", "ops@hydrofuel.example"],
    ["ApexWear", "t.berger@apexwear.example"],
    ["NordicPaddle", "hello@nordicpaddle.example"],
    ["Munich Bank Sport", "sport@mucbank.example"],
  ] as const;

  sponsors.forEach(([brand, email], i) => {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_sponsor_${i}`,
      threadId: `g_thr_sponsor_${i}`,
      from: email,
      to: [AVA],
      cc: i % 2 === 0 ? [MANAGER] : [],
      subject: `${brand}: content day options`,
      snippet: `Three date options for the ${brand} shoot…`,
      hasAttachments: false,
      labels: ["INBOX"],
      isDeletedAtSource: false,
      dayOffset: -7 - i * 3,
      receivedHour: 9 + (i % 5),
      // Athlete must pick a shoot date — manager only owns contracts, not her calendar slots
      expectedBucket: "needs_you",
      tags: ["sponsor", "en"],
      body: `Hi Ava,\n\nThree date options for the ${brand} shoot: next Mon/Tue/Thu mornings.\nWhich works?\n\n${brand}`,
    });
  });

  for (let i = 0; i < 12; i++) {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_media_${i}`,
      threadId: `g_thr_media_${i}`,
      from: i % 3 === 0 ? "elena.krueger@mediahaus.example" : `desk${i}@sportsdesk.example`,
      to: [AVA],
      cc: i % 4 === 0 ? [MANAGER] : [],
      subject: i % 2 === 0 ? `Interview request #${i + 1}` : `Anfrage Interview #${i + 1}`,
      snippet: i % 2 === 0 ? "Would you be available for 20 minutes…" : "Wären Sie für 20 Minuten verfügbar…",
      hasAttachments: false,
      labels: ["INBOX"],
      isDeletedAtSource: false,
      dayOffset: -2 - i * 2,
      receivedHour: 8 + (i % 8),
      // Press scheduling goes to manager first; athlete only after Markus clears it
      expectedBucket: "needs_manager",
      tags: [i % 2 === 0 ? "en" : "de", "media"],
      body:
        i % 2 === 0
          ? `Hi Ava,\n\nWould you be available for 20 minutes this week for a feature on Olympic prep?\n\nSports Desk`
          : `Hallo Ava,\n\nWären Sie für 20 Minuten diese Woche für ein Feature zur Olympia-Vorbereitung verfügbar?\n\nSports Desk`,
    });
  }

  for (let i = 0; i < 15; i++) {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_web_${i}`,
      threadId: `g_thr_web_${i}`,
      from: `visitor${i}@webform.example`,
      to: ["hello@lindgren-sport.example"],
      cc: [],
      subject: i % 3 === 0 ? "Camp inquiry" : i % 3 === 1 ? "Brand collab?" : "Fan mail",
      snippet: "Submitted via lindgren-sport.example contact form",
      hasAttachments: false,
      labels: ["INBOX", "CATEGORY_PERSONAL"],
      isDeletedAtSource: false,
      dayOffset: -1 - i,
      receivedHour: 7 + (i % 10),
      expectedBucket: i % 3 === 1 ? "needs_manager" : "no_action",
      tags: ["website", "en"],
      body: `Contact form submission #${i}\nName: Visitor ${i}\nMessage: Interested in ${i % 3 === 0 ? "a junior camp" : i % 3 === 1 ? "a brand collab" : "saying thank you"}.`,
    });
  }

  const privateSenders = [
    ["pia.hofmann@physio-muc.example", "Physio slot Thursday"],
    ["family@lindgren.example", "Sunday lunch?"],
    ["tax@numbers-muc.example", "Receipts reminder"],
  ] as const;
  privateSenders.forEach(([from, subject], i) => {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_private_${i}`,
      threadId: `g_thr_private_${i}`,
      from,
      to: [AVA],
      cc: [],
      subject,
      snippet: subject,
      hasAttachments: false,
      labels: ["INBOX"],
      isDeletedAtSource: false,
      dayOffset: -4 - i * 5,
      receivedHour: 12,
      expectedBucket: i === 0 ? "needs_you" : i === 2 ? "needs_manager" : "quick_reply",
      tags: ["private", "en"],
      body: `Hi Ava,\n\n${subject}\n\nThanks`,
    });
  });

  for (let i = 0; i < 20; i++) {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_news_${i}`,
      threadId: `g_thr_news_${i}`,
      from: `newsletter${i % 5}@lists.example`,
      to: [AVA],
      cc: [],
      subject: `Weekly digest ${i + 1}`,
      snippet: "Unsubscribe at any time",
      hasAttachments: false,
      labels: ["INBOX", "CATEGORY_PROMOTIONS"],
      isDeletedAtSource: false,
      dayOffset: -i * 2,
      receivedHour: 6,
      expectedBucket: "no_action",
      tags: ["newsletter", "en"],
      body: `Digest #${i}\n\nLots of links. Unsubscribe at any time.`,
    });
  }

  // Management threads
  for (let i = 0; i < 8; i++) {
    msgs.push({
      source: "google",
      accountId: GOOGLE,
      sourceMessageId: `g_msg_mgmt_${i}`,
      threadId: `g_thr_mgmt_${i}`,
      from: MANAGER,
      to: [AVA],
      cc: [],
      subject: `Weekly priorities ${i + 1}`,
      snippet: "Here is what I need from you this week…",
      hasAttachments: false,
      labels: ["INBOX"],
      isDeletedAtSource: false,
      dayOffset: -i * 4,
      receivedHour: 7,
      expectedBucket: "needs_you",
      tags: ["management", "en"],
      body: `Ava,\n\nPriorities this week: (1) ApexWear answer (2) physio invoice (3) federation travel form.\n\nMarkus`,
    });
  }

  return msgs;
}

function buildMicrosoftMessages(): RelativeMessage[] {
  const msgs: RelativeMessage[] = [];

  msgs.push({
    source: "microsoft",
    accountId: MS,
    sourceMessageId: "ms_msg_camp_invite",
    threadId: "ms_thr_camp",
    from: "j.seidel@federation-sport.example",
    to: [AVA_MS],
    cc: [],
    subject: "Training camp — Lake Como (invitation)",
    snippet: "Please find the calendar invitation for the February camp.",
    hasAttachments: true,
    labels: ["Inbox"],
    isDeletedAtSource: false,
    dayOffset: -4,
    receivedHour: 9,
    expectedBucket: "needs_you",
    tags: ["federation", "invite", "en", "jury"],
    body: `Hi Ava,\n\nPlease find the calendar invitation for the February training camp at Lake Como.\nConfirm attendance in the federation portal.\n\nCoach Jana Seidel`,
  });

  msgs.push({
    source: "microsoft",
    accountId: MS,
    sourceMessageId: "ms_msg_reschedule",
    threadId: "ms_thr_squad",
    from: "j.seidel@federation-sport.example",
    to: [AVA_MS],
    cc: [],
    subject: "UPDATED: Squad meeting moved",
    snippet: "Squad meeting moved from 14:00 to 15:30.",
    hasAttachments: true,
    labels: ["Inbox"],
    isDeletedAtSource: false,
    dayOffset: -1,
    receivedHour: 8,
    expectedBucket: "needs_you",
    tags: ["federation", "reschedule", "en", "jury"],
    body: `Hi Ava,\n\nSquad meeting moved from 14:00 to 15:30 (same Teams link).\nUpdated invite attached.\n\nJana`,
  });

  msgs.push({
    source: "microsoft",
    accountId: MS,
    sourceMessageId: "ms_msg_cancel",
    threadId: "ms_thr_video",
    from: "ado@federation-sport.example",
    to: [AVA_MS],
    cc: [],
    subject: "CANCELLED: Anti-doping education session",
    snippet: "Tomorrow's education session is cancelled.",
    hasAttachments: true,
    labels: ["Inbox"],
    isDeletedAtSource: false,
    dayOffset: -1,
    receivedHour: 16,
    expectedBucket: "no_action",
    tags: ["federation", "cancel", "en", "jury"],
    body: `Hello,\n\nTomorrow's anti-doping education session is cancelled. A new date will follow.\n\nADO Desk`,
  });

  msgs.push({
    source: "microsoft",
    accountId: MS,
    sourceMessageId: "ms_msg_selection_de",
    threadId: "ms_thr_selection",
    from: "selection@federation-sport.example",
    to: [AVA_MS],
    cc: [],
    subject: "Nominierungsfragebogen — bitte bis Montag",
    snippet: "Bitte den Fragebogen bis Montag 12:00 ausfüllen.",
    hasAttachments: false,
    labels: ["Inbox"],
    isDeletedAtSource: false,
    dayOffset: -2,
    receivedHour: 10,
    expectedBucket: "needs_you",
    tags: ["federation", "de", "deadline-hidden", "jury"],
    body: `Hallo Ava,\n\nbitte den Nominierungsfragebogen im Athletenportal ausfüllen. Abgabe bis Montag 12:00.\n\nAuswahlkommission`,
  });

  for (let i = 0; i < 30; i++) {
    msgs.push({
      source: "microsoft",
      accountId: MS,
      sourceMessageId: `ms_msg_fed_${i}`,
      threadId: `ms_thr_fed_${i}`,
      from: i % 2 === 0 ? "j.seidel@federation-sport.example" : "office@federation-sport.example",
      to: [AVA_MS],
      cc: [],
      subject: i % 2 === 0 ? `Federation note ${i + 1}` : `Verbandsinfo ${i + 1}`,
      snippet: "Logistics and schedule update",
      hasAttachments: i % 4 === 0,
      labels: ["Inbox"],
      isDeletedAtSource: false,
      dayOffset: -1 - i,
      receivedHour: 8 + (i % 6),
      // Generic squad logistics with no ask — not inbox work for her
      expectedBucket: "no_action",
      tags: [i % 2 === 0 ? "en" : "de", "federation"],
      body: `Federation update #${i}. Logistics and schedule notes for the squad.`,
    });
  }

  return msgs;
}

function buildGoogleEvents(): RelativeEvent[] {
  const events: RelativeEvent[] = [];

  // Manually copied federation event already in Google (dedupe test) — same iCalUID as MS
  events.push({
    source: "google",
    accountId: GOOGLE,
    sourceEventId: "g_evt_manual_camp",
    iCalUID: "camp-como-2026@federation-sport.example",
    title: "Training camp — Lake Como",
    timeZone: TZ,
    isAllDay: false,
    location: "Lake Como",
    organizer: "j.seidel@federation-sport.example",
    attendees: [AVA, AVA_MS],
    status: "confirmed",
    sequence: 0,
    dayOffset: 20,
    startHour: 9,
    durationHours: 8,
    tags: ["dedupe-manual-copy", "jury"],
  });

  // Conflict pair: physio vs sponsor call
  events.push({
    source: "google",
    accountId: GOOGLE,
    sourceEventId: "g_evt_physio",
    iCalUID: "physio-thu@lindgren.example",
    title: "Physio — Pia Hofmann",
    timeZone: TZ,
    isAllDay: false,
    location: "Physio München",
    attendees: [AVA, "pia.hofmann@physio-muc.example"],
    status: "confirmed",
    sequence: 0,
    dayOffset: 2,
    startHour: 15,
    durationHours: 1,
    tags: ["conflict", "private", "jury"],
  });

  events.push({
    source: "google",
    accountId: GOOGLE,
    sourceEventId: "g_evt_sponsor_call",
    iCalUID: "apex-call@apexwear.example",
    title: "ApexWear call",
    timeZone: TZ,
    isAllDay: false,
    onlineMeetingUrl: "https://meet.example/apex-ava",
    attendees: [AVA, "t.berger@apexwear.example", MANAGER],
    status: "confirmed",
    sequence: 0,
    dayOffset: 2,
    startHour: 15.5,
    durationHours: 0.75,
    tags: ["conflict", "sponsor", "jury"],
  });

  // Rest / recovery block (protectable gap in briefing later)
  events.push({
    source: "google",
    accountId: GOOGLE,
    sourceEventId: "g_evt_rest",
    iCalUID: "rest-block@lindgren.example",
    title: "Protected rest",
    timeZone: TZ,
    isAllDay: false,
    attendees: [AVA],
    status: "confirmed",
    sequence: 0,
    dayOffset: 4,
    startHour: 13,
    durationHours: 2,
    tags: ["rest"],
  });

  // Training blocks + private
  for (let i = 0; i < 36; i++) {
    const isRace = i % 11 === 0;
    events.push({
      source: "google",
      accountId: GOOGLE,
      sourceEventId: `g_evt_train_${i}`,
      iCalUID: `train-${i}@lindgren.example`,
      title: isRace ? `Race sim ${i}` : `Training block ${i}`,
      timeZone: TZ,
      isAllDay: false,
      location: i % 2 === 0 ? "Olympia-Regattastrecke" : "Gym",
      attendees: [AVA],
      status: "confirmed",
      sequence: 0,
      dayOffset: -30 + i * 2,
      startHour: 7 + (i % 3),
      durationHours: isRace ? 3 : 2,
      tags: isRace ? ["competition"] : ["training"],
    });
  }

  return events;
}

function buildMicrosoftEvents(): RelativeEvent[] {
  const events: RelativeEvent[] = [];

  // Same camp as manual Google copy (dedupe)
  events.push({
    source: "microsoft",
    accountId: MS,
    sourceEventId: "ms_evt_camp",
    iCalUID: "camp-como-2026@federation-sport.example",
    title: "Training camp — Lake Como",
    timeZone: TZ,
    isAllDay: false,
    location: "Lake Como",
    organizer: "j.seidel@federation-sport.example",
    attendees: [AVA_MS],
    status: "confirmed",
    sequence: 0,
    dayOffset: 20,
    startHour: 9,
    durationHours: 8,
    icsMethod: "REQUEST",
    tags: ["dedupe-manual-copy", "federation", "jury"],
  });

  // Reschedule: same id, new time (sequence 1) — demo starts from current state
  events.push({
    source: "microsoft",
    accountId: MS,
    sourceEventId: "ms_evt_squad",
    iCalUID: "squad-meeting-weekly@federation-sport.example",
    title: "Squad meeting",
    timeZone: TZ,
    isAllDay: false,
    onlineMeetingUrl: "https://teams.example/squad",
    organizer: "j.seidel@federation-sport.example",
    attendees: [AVA_MS],
    status: "confirmed",
    sequence: 1,
    dayOffset: 3,
    startHour: 15.5,
    durationHours: 1,
    lastModifiedDayOffset: -1,
    icsMethod: "REQUEST",
    tags: ["reschedule", "federation", "jury"],
  });

  // Cancelled
  events.push({
    source: "microsoft",
    accountId: MS,
    sourceEventId: "ms_evt_ado",
    iCalUID: "ado-edu-2026@federation-sport.example",
    title: "Anti-doping education",
    timeZone: TZ,
    isAllDay: false,
    onlineMeetingUrl: "https://teams.example/ado",
    organizer: "ado@federation-sport.example",
    attendees: [AVA_MS],
    status: "cancelled",
    sequence: 2,
    dayOffset: 1,
    startHour: 10,
    durationHours: 1.5,
    icsMethod: "CANCEL",
    tags: ["cancel", "federation", "jury"],
  });

  // Overlap with Google physio (cross-calendar conflict)
  events.push({
    source: "microsoft",
    accountId: MS,
    sourceEventId: "ms_evt_medical",
    iCalUID: "fed-medical@federation-sport.example",
    title: "Federation medical check",
    timeZone: TZ,
    isAllDay: false,
    location: "Federation HQ",
    organizer: "office@federation-sport.example",
    attendees: [AVA_MS],
    status: "confirmed",
    sequence: 0,
    dayOffset: 2,
    startHour: 14.5,
    durationHours: 1.5,
    icsMethod: "REQUEST",
    tags: ["conflict", "federation", "jury"],
  });

  for (let i = 0; i < 36; i++) {
    events.push({
      source: "microsoft",
      accountId: MS,
      sourceEventId: `ms_evt_${i}`,
      iCalUID: `fed-evt-${i}@federation-sport.example`,
      title: i % 5 === 0 ? `Selection committee ${i}` : `Squad logistics ${i}`,
      timeZone: TZ,
      isAllDay: i % 7 === 0,
      location: i % 2 === 0 ? "Federation HQ" : undefined,
      onlineMeetingUrl: i % 2 === 1 ? `https://teams.example/e${i}` : undefined,
      organizer: "office@federation-sport.example",
      attendees: [AVA_MS],
      status: "confirmed",
      sequence: 0,
      dayOffset: -28 + i * 2,
      startHour: i % 7 === 0 ? 0 : 9 + (i % 5),
      durationHours: i % 7 === 0 ? 24 : 1,
      icsMethod: "REQUEST",
      tags: ["federation"],
    });
  }

  return events;
}

export interface GenerateSeedOptions {
  /** Anchor date; default = now */
  anchor?: Date;
  fresh?: boolean;
  uid?: string;
  athleteId?: string;
}

/** Second demo user — sparse inbox to prove isolation from Ava. */
export function generateManagerSandboxSeed(options: GenerateSeedOptions = {}): SeedBundle {
  const full = generateSeed({
    ...options,
    uid: options.uid ?? "demo_markus",
    athleteId: options.athleteId ?? "markus-weber-sandbox",
  });
  // Keep only a handful of messages so Markus's view is visibly different
  const keep = new Set([
    "g_msg_manager_contract",
    "g_msg_sponsor_0",
    "g_msg_news_0",
  ]);
  const googleMessages = full.googleMessages.filter((m) => keep.has(m.sourceMessageId));
  const microsoftMessages: typeof full.microsoftMessages = [];
  const bodies: Record<string, string> = {};
  const expectedBuckets: Record<string, (typeof full.expectedBuckets)[string]> = {};
  const tagsByMessageId: Record<string, string[]> = {};
  for (const m of googleMessages) {
    bodies[m.sourceMessageId] = full.bodies[m.sourceMessageId]!;
    expectedBuckets[m.sourceMessageId] = full.expectedBuckets[m.sourceMessageId]!;
    tagsByMessageId[m.sourceMessageId] = full.tagsByMessageId[m.sourceMessageId] ?? [];
  }
  return {
    ...full,
    googleMessages,
    microsoftMessages,
    googleEvents: full.googleEvents.slice(0, 5),
    microsoftEvents: [],
    bodies,
    expectedBuckets,
    tagsByMessageId,
    tagsByEventId: {},
    icsByEventId: {},
    meta: {
      ...full.meta,
      uid: options.uid ?? "demo_markus",
      athleteId: options.athleteId ?? "markus-weber-sandbox",
      counts: {
        googleMessages: googleMessages.length,
        microsoftMessages: 0,
        googleEvents: Math.min(5, full.googleEvents.length),
        microsoftEvents: 0,
      },
      edgeCases: ["isolation-sandbox"],
    },
  };
}

/** Build a full synthetic seed bundle anchored to a date. */
export function generateSeed(options: GenerateSeedOptions = {}): SeedBundle {
  const anchor = options.anchor ?? new Date();
  const fresh = options.fresh ?? true;

  const relGoogleMsg = buildGoogleMessages();
  const relMsMsg = buildMicrosoftMessages();
  const relGoogleEvt = buildGoogleEvents();
  const relMsEvt = buildMicrosoftEvents();

  const googleMessages = relGoogleMsg.map((m) => materializeMessage(m, anchor));
  const microsoftMessages = relMsMsg.map((m) => materializeMessage(m, anchor));
  const googleEvents = relGoogleEvt.map((e) => materializeEvent(e, anchor));
  const microsoftEvents = relMsEvt.map((e) => materializeEvent(e, anchor));

  const bodies: Record<string, string> = {};
  const expectedBuckets: Record<string, MessageBucket> = {};
  const tagsByMessageId: Record<string, string[]> = {};
  for (const m of [...relGoogleMsg, ...relMsMsg]) {
    bodies[m.sourceMessageId] = m.body;
    expectedBuckets[m.sourceMessageId] = m.expectedBucket;
    tagsByMessageId[m.sourceMessageId] = m.tags;
  }

  const tagsByEventId: Record<string, string[]> = {};
  const icsByEventId: Record<string, string> = {};
  for (let i = 0; i < relMsEvt.length; i++) {
    const rel = relMsEvt[i];
    const evt = microsoftEvents[i];
    tagsByEventId[evt.sourceEventId] = rel.tags;
    if (rel.icsMethod) icsByEventId[evt.sourceEventId] = icsFor(evt, rel.icsMethod);
  }
  for (let i = 0; i < relGoogleEvt.length; i++) {
    tagsByEventId[googleEvents[i].sourceEventId] = relGoogleEvt[i].tags;
  }

  const edgeCases = [
    "deadline-hidden",
    "no-action-polite",
    "spam-lookalike",
    "followup-thread",
    "dedupe-manual-copy",
    "reschedule",
    "cancel",
    "conflict",
    "de",
    "en",
  ];

  const meta: SeedMeta = {
    athleteId: options.athleteId ?? "ava-lindgren",
    uid: options.uid ?? "demo_ava",
    generatedAt: new Date().toISOString(),
    anchorDate: iso(atDay(anchor, 0, 12)),
    fresh,
    counts: {
      googleMessages: googleMessages.length,
      microsoftMessages: microsoftMessages.length,
      googleEvents: googleEvents.length,
      microsoftEvents: microsoftEvents.length,
    },
    edgeCases,
  };

  return {
    meta,
    googleMessages,
    microsoftMessages,
    googleEvents,
    microsoftEvents,
    bodies,
    expectedBuckets,
    tagsByMessageId,
    tagsByEventId,
    icsByEventId,
  };
}

/** Previous squad meeting time (for reschedule demo notes). */
export function squadMeetingPreviousStart(anchor: Date = new Date()): string {
  return iso(atDay(anchor, 3, 14, 0));
}
