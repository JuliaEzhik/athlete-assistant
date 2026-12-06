import {
  getAgentLogs,
  MESSAGE_BUCKETS,
  onAgentLogs,
  overdueFollowupDraft,
  planReminders,
  teacherStatusLabel,
  type CalendarConflict,
  type MessageBucket,
} from "@chief/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccounts } from "../state/AccountsProvider.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { getLocalInboxStore } from "../services/localStore.ts";
import { AccountCard } from "./accounts/AccountCard.tsx";
import { ActionCardView } from "./ActionCardView.tsx";
import { AssistantChat } from "./AssistantChat.tsx";
import { applyConflictReschedule } from "../lib/applyConflictReschedule.ts";
import { UnifiedCalendar } from "./calendar/UnifiedCalendar.tsx";
import { DateRangeCalendar } from "./DateRangeCalendar.tsx";
import { DeadlineDeleteSheet } from "./DeadlineDeleteSheet.tsx";
import { DeadlineRescheduleSheet, type DeadlineItem } from "./DeadlineRescheduleSheet.tsx";
import {
  EventRow,
  conflictPairKey,
  type ConflictRescheduleSave,
} from "./EventRow.tsx";
import { IselleMascot } from "./IselleMascot.tsx";
import { MessageCard } from "./MessageCard.tsx";
import { MeetingEditSheet } from "./MeetingEditSheet.tsx";
import {
  eventOverlapsPeriod,
  MeetingTimeline,
  type MeetingPeriod,
} from "./MeetingTimeline.tsx";
import { SwipeableDeadlineRow } from "./SwipeableDeadlineRow.tsx";
import { SwipeableMeetingRow } from "./SwipeableMeetingRow.tsx";
import { Toast } from "./Toast.tsx";

const BUCKET_LABEL: Record<MessageBucket, string> = {
  needs_you: "Needs you",
  needs_manager: "Needs manager",
  quick_reply: "Quick reply",
  no_action: "No action",
};

function clipPhrase(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > Math.min(12, max / 2) ? cut.slice(0, space) : cut).trim()}…`;
}

function parseDeadlineLine(line: string): { when: string; title: string } {
  const sep = line.indexOf(" · ");
  if (sep > 0) {
    return {
      when: clipPhrase(line.slice(0, sep), 28),
      title: clipPhrase(line.slice(sep + 3), 72),
    };
  }
  const deadlineMatch = line.match(/(?:deadline:?\s*)?(by\s+[^.,;]+|bis\s+[^.,;]+|until\s+[^.,;]+)/i);
  if (deadlineMatch) {
    const when = clipPhrase(deadlineMatch[1]!, 28);
    // Prefer text before the deadline cue (often a subject-like lead); else after.
    const before = line.slice(0, deadlineMatch.index ?? 0).replace(/[:\-–—]\s*$/, "").trim();
    const after = line
      .slice((deadlineMatch.index ?? 0) + deadlineMatch[0].length)
      .replace(/^[\s.:\-–—]+/, "")
      .trim();
    const title = clipPhrase(before || after || line, 72);
    return { when, title };
  }
  return { when: "Due soon", title: clipPhrase(line, 72) };
}

const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  montag: 1,
  tuesday: 2,
  tue: 2,
  dienstag: 2,
  wednesday: 3,
  wed: 3,
  mittwoch: 3,
  thursday: 4,
  thu: 4,
  donnerstag: 4,
  friday: 5,
  fri: 5,
  freitag: 5,
  saturday: 6,
  sat: 6,
  samstag: 6,
};

/** Best-effort due time from reminder ISO or “by Friday”-style labels. */
function estimateDeadlineSortAt(
  whenLabel: string,
  reminderIso: string | undefined,
  anchor: Date,
): number {
  if (reminderIso) {
    const t = Date.parse(reminderIso);
    if (!Number.isNaN(t)) return t;
  }
  const text = whenLabel.toLowerCase().replace(/^remind\s+/i, "").trim();
  const noon = new Date(anchor);
  noon.setHours(12, 0, 0, 0);

  if (/^(soon|due soon)$/i.test(text)) return noon.getTime() + 2 * 86400_000;
  if (/\btoday\b|\bheute\b/.test(text)) {
    const d = new Date(noon);
    d.setHours(18, 0, 0, 0);
    return d.getTime();
  }
  if (/\btomorrow\b|\bmorgen\b/.test(text)) {
    const d = new Date(noon);
    d.setDate(d.getDate() + 1);
    d.setHours(18, 0, 0, 0);
    return d.getTime();
  }

  for (const [name, weekday] of Object.entries(WEEKDAY_INDEX)) {
    if (new RegExp(`\\b${name}\\b`, "i").test(text)) {
      const d = new Date(noon);
      d.setHours(18, 0, 0, 0);
      const add = (weekday - d.getDay() + 7) % 7;
      d.setDate(d.getDate() + add);
      return d.getTime();
    }
  }

  const loose = Date.parse(text);
  if (!Number.isNaN(loose)) return loose;
  return noon.getTime() + 14 * 86400_000;
}

type DeadlineStoreKind = "dismissed" | "reminders" | "reminderAts" | "pinned";

function deadlineStoreKey(uid: string, kind: DeadlineStoreKind): string {
  return `chief.deadlines.${kind}.${uid}`;
}

function loadDeadlineMap(uid: string, kind: DeadlineStoreKind): Record<string, string> {
  try {
    const raw = localStorage.getItem(deadlineStoreKey(uid, kind));
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

function saveDeadlineMap(uid: string, kind: DeadlineStoreKind, value: Record<string, string>) {
  try {
    localStorage.setItem(deadlineStoreKey(uid, kind), JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function resolvedConflictsKey(uid: string): string {
  return `chief.conflicts.resolved.${uid}`;
}

function loadResolvedConflicts(uid: string): string[] {
  try {
    const raw = localStorage.getItem(resolvedConflictsKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as string[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveResolvedConflicts(uid: string, keys: string[]) {
  try {
    localStorage.setItem(resolvedConflictsKey(uid), JSON.stringify(keys));
  } catch {
    /* ignore */
  }
}

function isConflictResolved(c: CalendarConflict, resolved: Set<string>): boolean {
  return resolved.has(conflictPairKey(c.eventIdA, c.eventIdB));
}

export function TodayView() {
  const data = useMockData();
  const chief = useChief();
  const uid = chief.uid ?? data.uid;
  const { briefing } = data;
  const [toast, setToast] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);
  const [dismissed, setDismissed] = useState<Record<string, string>>(() => loadDeadlineMap(uid, "dismissed"));
  const [reminders, setReminders] = useState<Record<string, string>>(() => loadDeadlineMap(uid, "reminders"));
  const [reminderAts, setReminderAts] = useState<Record<string, string>>(() =>
    loadDeadlineMap(uid, "reminderAts"),
  );
  const [pinnedDeadlines, setPinnedDeadlines] = useState<Record<string, string>>(() =>
    loadDeadlineMap(uid, "pinned"),
  );
  const [rescheduleItem, setRescheduleItem] = useState<DeadlineItem | null>(null);
  const [deleteItem, setDeleteItem] = useState<DeadlineItem | null>(null);
  const [resolvedConflictKeys, setResolvedConflictKeys] = useState<string[]>(() => loadResolvedConflicts(uid));
  const [justResolvedIds, setJustResolvedIds] = useState<Set<string>>(() => new Set());
  const [todayPane, setTodayPane] = useState<"deadlines" | "meetings" | "emails">("deadlines");
  const [deadlineOrder, setDeadlineOrder] = useState<"earliest" | "latest">("earliest");
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [editingMeetingId, setEditingMeetingId] = useState<string | null>(null);
  const [meetingPeriod, setMeetingPeriod] = useState<MeetingPeriod>("all");

  useEffect(() => {
    setDismissed(loadDeadlineMap(uid, "dismissed"));
    setReminders(loadDeadlineMap(uid, "reminders"));
    setReminderAts(loadDeadlineMap(uid, "reminderAts"));
    setPinnedDeadlines(loadDeadlineMap(uid, "pinned"));
    setResolvedConflictKeys(loadResolvedConflicts(uid));
    setJustResolvedIds(new Set());
  }, [uid]);

  const resolvedSet = useMemo(() => new Set(resolvedConflictKeys), [resolvedConflictKeys]);
  const activeConflicts = useMemo(
    () => data.conflicts.filter((c) => !isConflictResolved(c, resolvedSet)),
    [data.conflicts, resolvedSet],
  );
  const activeBriefingConflicts = useMemo(
    () =>
      briefing.conflicts.filter(
        (b) => !b.eventIds.some((_, i) => i > 0 && resolvedSet.has(conflictPairKey(b.eventIds[0]!, b.eventIds[i]!))),
      ),
    [briefing.conflicts, resolvedSet],
  );

  const markConflictFlash = useCallback((conflict: CalendarConflict) => {
    const key = conflictPairKey(conflict.eventIdA, conflict.eventIdB);
    setResolvedConflictKeys((prev) => {
      if (prev.includes(key)) return prev;
      const next = [...prev, key];
      saveResolvedConflicts(uid, next);
      return next;
    });
    const flashIds = [conflict.eventIdA, conflict.eventIdB];
    setJustResolvedIds((prev) => {
      const next = new Set(prev);
      for (const id of flashIds) next.add(id);
      return next;
    });
    window.setTimeout(() => {
      setJustResolvedIds((prev) => {
        const next = new Set(prev);
        for (const id of flashIds) next.delete(id);
        return next;
      });
    }, 2800);
  }, [uid]);

  const saveConflictReschedule = useCallback(
    async (save: ConflictRescheduleSave) => {
      const result = await applyConflictReschedule(
        {
          eventsById: data.eventsById,
          events: data.events,
          rescheduleEvent: data.rescheduleEvent,
          approvalGate: data.approvalGate,
        },
        save,
      );
      if (result.ok) markConflictFlash(save.conflict);
      setToast(result.message);
    },
    [data, markConflictFlash],
  );

  const topItems = briefing.topEmails
    .map((t) => data.inbox.find((i) => i.message.sourceMessageId === t.messageId))
    .filter(Boolean);
  const briefingAnchor = useMemo(
    () => (briefing.date ? new Date(`${briefing.date}T12:00:00`) : new Date()),
    [briefing.date],
  );

  const deadlines = useMemo(() => {
    const seen = new Set<string>();
    const items: (DeadlineItem & { pinnedAt?: string })[] = [];
    for (const raw of briefing.deadlines) {
      const parsed = parseDeadlineLine(raw);
      const dedupe = `${parsed.when}|${parsed.title}`.toLowerCase();
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const key = raw;
      if (dismissed[key]) continue;
      const reminderLabel = reminders[key];
      const when = reminderLabel ? `Remind ${reminderLabel}` : parsed.when;
      items.push({
        key,
        when,
        title: parsed.title,
        sortAt: estimateDeadlineSortAt(when, reminderAts[key], briefingAnchor),
        pinnedAt: pinnedDeadlines[key],
      });
    }
    const pinned = items
      .filter((d) => d.pinnedAt)
      .sort((a, b) => (a.pinnedAt! < b.pinnedAt! ? 1 : -1));
    const rest = items
      .filter((d) => !d.pinnedAt)
      .sort((a, b) =>
        deadlineOrder === "earliest" ? a.sortAt - b.sortAt : b.sortAt - a.sortAt,
      );
    return [...pinned, ...rest];
  }, [
    briefing.deadlines,
    briefingAnchor,
    deadlineOrder,
    dismissed,
    pinnedDeadlines,
    reminderAts,
    reminders,
  ]);

  const togglePinDeadline = useCallback(
    (key: string) => {
      setPinnedDeadlines((prev) => {
        const next = { ...prev };
        if (next[key]) {
          delete next[key];
          setToast("Unpinned");
        } else {
          next[key] = new Date().toISOString();
          setToast("Pinned to top");
        }
        saveDeadlineMap(uid, "pinned", next);
        return next;
      });
    },
    [uid],
  );

  const deleteDeadline = useCallback(
    (key: string) => {
      setDismissed((prev) => {
        const next = { ...prev, [key]: new Date().toISOString() };
        saveDeadlineMap(uid, "dismissed", next);
        return next;
      });
      setPinnedDeadlines((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        saveDeadlineMap(uid, "pinned", next);
        return next;
      });
      setReminderAts((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        saveDeadlineMap(uid, "reminderAts", next);
        return next;
      });
      setReminders((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        saveDeadlineMap(uid, "reminders", next);
        return next;
      });
      setToast("Deadline removed");
    },
    [uid],
  );

  const confirmReschedule = useCallback(
    (key: string, whenIso: string, label: string) => {
      setReminders((prev) => {
        const next = { ...prev, [key]: label };
        saveDeadlineMap(uid, "reminders", next);
        return next;
      });
      setReminderAts((prev) => {
        const next = { ...prev, [key]: whenIso };
        saveDeadlineMap(uid, "reminderAts", next);
        return next;
      });
      setRescheduleItem(null);
      setToast(`Reminder set · ${label}`);
    },
    [uid],
  );

  const briefingDateLabel = useMemo(() => {
    const raw = briefing.date ? new Date(`${briefing.date}T12:00:00`) : new Date();
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(raw);
  }, [briefing.date]);

  const overlapNote = activeBriefingConflicts[0]?.note;

  const meetingPool = useMemo(
    () =>
      data.todayEvents
        .filter((e) => e.status !== "cancelled")
        .slice()
        .sort((a, b) => a.start.localeCompare(b.start)),
    [data.todayEvents],
  );
  /** Hard overlaps that start on the briefing day — not the whole seed history. */
  const todayMeetingConflicts = useMemo(() => {
    const anchor = briefing.date ? new Date(`${briefing.date}T12:00:00`) : new Date();
    const dayStart = new Date(anchor);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(anchor);
    dayEnd.setHours(24, 0, 0, 0);
    const ids = new Set(meetingPool.map((e) => e.sourceEventId));
    return activeConflicts.filter((c) => {
      const t = new Date(c.overlapStart).getTime();
      if (t < dayStart.getTime() || t >= dayEnd.getTime()) return false;
      return ids.has(c.eventIdA) || ids.has(c.eventIdB);
    });
  }, [activeConflicts, briefing.date, meetingPool]);
  const filteredMeetings = useMemo(() => {
    // Overlap filter keeps seam-spanning meetings in both adjacent day-parts
    // (11:30–12:30 → morning+afternoon, 17:30–18:30 → afternoon+evening).
    return meetingPool.filter((e) => eventOverlapsPeriod(e, meetingPeriod));
  }, [meetingPeriod, meetingPool]);
  const meetingCount = meetingPool.length;
  const emailItems = topItems.length ? topItems : data.topInbox;
  const emailCount = emailItems.length;

  return (
    <section className="screen" aria-label="Today">
      <header className="today-brief-card" aria-labelledby="today-brief-title">
        <div className="today-brief-card__copy">
          <time className="today-brief-card__date" dateTime={briefing.date}>
            {briefingDateLabel}
          </time>
          <h1 id="today-brief-title" className="today-brief-card__title">
            Daily briefing.
          </h1>
          <p className="today-brief-card__sub">{briefing.scheduleSummary}</p>
        </div>
        <div className="today-brief-card__art" aria-hidden="true">
          <img src="/chaos/purple_blot.jpg" alt="" />
        </div>
      </header>

      <div className="today-seg" role="tablist" aria-label="Briefing sections">
        <button
          type="button"
          role="tab"
          id="today-tab-deadlines"
          aria-selected={todayPane === "deadlines"}
          aria-controls="today-panel-deadlines"
          data-tone="deadlines"
          className={`today-seg__btn${todayPane === "deadlines" ? " is-active" : ""}`}
          onClick={() => setTodayPane("deadlines")}
        >
          Deadlines
          <span className="today-seg__count">{deadlines.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="today-tab-meetings"
          aria-selected={todayPane === "meetings"}
          aria-controls="today-panel-meetings"
          data-tone="meetings"
          className={`today-seg__btn${todayPane === "meetings" ? " is-active" : ""}`}
          onClick={() => setTodayPane("meetings")}
        >
          Meetings
          <span className="today-seg__count">{meetingCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="today-tab-emails"
          aria-selected={todayPane === "emails"}
          aria-controls="today-panel-emails"
          data-tone="emails"
          className={`today-seg__btn${todayPane === "emails" ? " is-active" : ""}`}
          onClick={() => setTodayPane("emails")}
        >
          Top emails
          <span className="today-seg__count">{emailCount}</span>
        </button>
      </div>

      {todayPane === "deadlines" && (
        <div
          className="today-pane"
          role="tabpanel"
          id="today-panel-deadlines"
          aria-labelledby="today-tab-deadlines"
        >
          {deadlines.length > 0 ? (
            <>
              <div className="deadline-toolbar">
                <button
                  type="button"
                  className="deadline-sort"
                  aria-label={
                    deadlineOrder === "earliest"
                      ? "Sorted earliest first. Switch to latest first."
                      : "Sorted latest first. Switch to earliest first."
                  }
                  onClick={() =>
                    setDeadlineOrder((prev) => (prev === "earliest" ? "latest" : "earliest"))
                  }
                >
                  <span className="deadline-sort__label">
                    {deadlineOrder === "earliest" ? "Earliest first" : "Latest first"}
                  </span>
                  <span className="deadline-sort__icon" aria-hidden="true">
                    {deadlineOrder === "earliest" ? "↑" : "↓"}
                  </span>
                </button>
              </div>
              <div className="deadline-stack" role="list">
                {deadlines.map((d, index) => {
                  const isPinned = Boolean(pinnedDeadlines[d.key]);
                  const firstUnpinned = deadlines.findIndex((x) => !pinnedDeadlines[x.key]);
                  return (
                    <SwipeableDeadlineRow
                      key={d.key}
                      pinned={isPinned}
                      playHint={index === (firstUnpinned >= 0 ? firstUnpinned : 0)}
                      onPin={() => togglePinDeadline(d.key)}
                      onDelete={() => {
                        window.setTimeout(() => setDeleteItem(d), 0);
                      }}
                      onReschedule={() => {
                        window.setTimeout(() => setRescheduleItem(d), 0);
                      }}
                    >
                      <article
                        className={`deadline-card${isPinned ? " is-pinned" : ""}`}
                        role="listitem"
                      >
                        <div className="deadline-card__accent" aria-hidden="true" />
                        <div className="deadline-card__body">
                          <div className="deadline-card__meta">
                            <span className="deadline-card__when">{d.when}</span>
                            {isPinned && (
                              <span className="deadline-card__pin" aria-label="Pinned">
                                Pinned
                              </span>
                            )}
                          </div>
                          <strong className="deadline-card__title">{d.title}</strong>
                        </div>
                      </article>
                    </SwipeableDeadlineRow>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="today-clear-air" role="status">
              <div className="today-clear-air__fog" aria-hidden="true">
                <span className="today-clear-air__blot today-clear-air__blot--purple" />
                <span className="today-clear-air__blot today-clear-air__blot--pink" />
                <span className="today-clear-air__blot today-clear-air__blot--blue" />
              </div>
              <p className="today-clear-air__copy">No deadlines pressing today — clear air.</p>
            </div>
          )}
        </div>
      )}

      {todayPane === "meetings" && (
        <div
          className="today-pane"
          role="tabpanel"
          id="today-panel-meetings"
          aria-labelledby="today-tab-meetings"
        >
          {todayMeetingConflicts.length > 0 ? (
            <div className="banner-conflict" role="status">
              {todayMeetingConflicts.length === 1
                ? "One overlap today — tap a meeting to focus it."
                : `${todayMeetingConflicts.length} overlaps today — tap a meeting to focus it.`}
              {overlapNote ? ` (${overlapNote})` : ""}
            </div>
          ) : (
            <div className="banner-aligned" role="status">
              Your schedule is aligned — nothing overlapping. Nice work.
            </div>
          )}

          {meetingCount > 0 ? (
            <>
              <div className="meeting-filter" role="group" aria-label="Filter by time of day">
                <span className="meeting-filter__label">Filter</span>
                <div className="meeting-filter__track" role="tablist" aria-label="Time of day">
                  {(
                    [
                      { id: "all", label: "All day" },
                      { id: "morning", label: "Morning" },
                      { id: "afternoon", label: "Afternoon" },
                      { id: "evening", label: "Evening" },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      role="tab"
                      aria-selected={meetingPeriod === p.id}
                      className={`meeting-filter__chip${meetingPeriod === p.id ? " is-active" : ""}`}
                      onClick={() => {
                        setMeetingPeriod(p.id);
                        setSelectedMeetingId(null);
                        setEditingMeetingId(null);
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredMeetings.length > 0 ? (
                <MeetingTimeline
                  events={filteredMeetings}
                  conflicts={todayMeetingConflicts}
                  period={meetingPeriod}
                  selectedId={selectedMeetingId}
                  onSelect={(id) => {
                    setSelectedMeetingId(id);
                    if (!id) setEditingMeetingId(null);
                  }}
                  renderCard={(e, selected) => {
                    const pair = todayMeetingConflicts.find(
                      (c) => c.eventIdA === e.sourceEventId || c.eventIdB === e.sourceEventId,
                    );
                    const canEdit = Boolean(
                      selected && pair && !justResolvedIds.has(e.sourceEventId),
                    );
                    return (
                      <SwipeableMeetingRow
                        canEdit={canEdit}
                        playHint={canEdit}
                        onEdit={() => {
                          setSelectedMeetingId(e.sourceEventId);
                          setEditingMeetingId(e.sourceEventId);
                        }}
                      >
                        <EventRow
                          event={e}
                          conflicts={todayMeetingConflicts}
                          eventsById={data.eventsById}
                          justResolved={justResolvedIds.has(e.sourceEventId)}
                          expanded={selected}
                          period={meetingPeriod}
                        />
                      </SwipeableMeetingRow>
                    );
                  }}
                />
              ) : (
                <p className="today-pane__empty">
                  {meetingPeriod === "morning"
                    ? "Nothing before noon."
                    : meetingPeriod === "afternoon"
                      ? "Nothing between 12:00 and 18:00."
                      : meetingPeriod === "evening"
                        ? "Nothing after 18:00."
                        : "No meetings in this window."}
                </p>
              )}
            </>
          ) : (
            <p className="today-pane__empty">No meetings on the board for today.</p>
          )}

          {(() => {
            const editEvent = editingMeetingId
              ? data.todayEvents.find((e) => e.sourceEventId === editingMeetingId) ?? null
              : null;
            const editConflict = editEvent
              ? todayMeetingConflicts.find(
                  (c) =>
                    c.eventIdA === editEvent.sourceEventId ||
                    c.eventIdB === editEvent.sourceEventId,
                ) ?? null
              : null;
            const otherId = editConflict
              ? editConflict.eventIdA === editEvent?.sourceEventId
                ? editConflict.eventIdB
                : editConflict.eventIdA
              : null;
            const other = otherId ? data.eventsById[otherId] : undefined;
            return (
              <MeetingEditSheet
                event={editEvent}
                conflict={editConflict}
                other={other}
                onClose={() => setEditingMeetingId(null)}
                onSave={async (save) => {
                  await saveConflictReschedule(save);
                  setEditingMeetingId(null);
                }}
              />
            );
          })()}
        </div>
      )}

      {todayPane === "emails" && (
        <div
          className="today-pane"
          role="tabpanel"
          id="today-panel-emails"
          aria-labelledby="today-tab-emails"
        >
          {emailCount > 0 ? (
            <div className="stack">
              {emailItems.map((item) => (
                <MessageCard key={item!.message.sourceMessageId} item={item!} />
              ))}
            </div>
          ) : (
            <p className="today-pane__empty">Inbox looks quiet on the priority lane.</p>
          )}
        </div>
      )}

      <DeadlineDeleteSheet
        item={deleteItem}
        onClose={() => setDeleteItem(null)}
        onRemove={() => {
          if (!deleteItem) return;
          deleteDeadline(deleteItem.key);
          setDeleteItem(null);
        }}
        onRemindLater={() => {
          if (!deleteItem) return;
          const next = deleteItem;
          setDeleteItem(null);
          window.setTimeout(() => setRescheduleItem(next), 0);
        }}
      />
      <DeadlineRescheduleSheet
        item={rescheduleItem}
        onClose={() => setRescheduleItem(null)}
        onConfirm={(iso, label) => {
          if (!rescheduleItem) return;
          confirmReschedule(rescheduleItem.key, iso, label);
        }}
      />
      <Toast message={toast} onDone={clearToast} />
    </section>
  );
}

type InboxPeriodPreset = "today" | "days7" | "days30" | "lastMonth" | "custom";

function formatInboxRange(from: string, to: string): { short: string; full: string } {
  const shortFmt = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
  });
  const fullFmt = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const a = new Date(`${from}T12:00:00`);
  const b = new Date(`${to}T12:00:00`);
  return {
    short: `${shortFmt.format(a)} – ${fullFmt.format(b)}`,
    full: `${fullFmt.format(a)} – ${fullFmt.format(b)}`,
  };
}

function senderSearchText(from: string): string {
  const local = from.split("@")[0] ?? from;
  return `${from} ${local.replace(/[._]/g, " ")}`.toLowerCase();
}

function toDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfLocalDay(d: Date): Date {
  const next = new Date(d);
  next.setHours(0, 0, 0, 0);
  return next;
}

function endOfLocalDay(d: Date): Date {
  const next = new Date(d);
  next.setHours(23, 59, 59, 999);
  return next;
}

function rangeForPreset(preset: Exclude<InboxPeriodPreset, "custom">, now = new Date()): {
  from: string;
  to: string;
} {
  const to = startOfLocalDay(now);
  const from = startOfLocalDay(now);
  if (preset === "today") {
    return { from: toDateInputValue(from), to: toDateInputValue(to) };
  }
  if (preset === "days7") {
    from.setDate(from.getDate() - 6);
    return { from: toDateInputValue(from), to: toDateInputValue(to) };
  }
  if (preset === "days30") {
    from.setDate(from.getDate() - 29);
    return { from: toDateInputValue(from), to: toDateInputValue(to) };
  }
  // Last calendar month
  const firstThisMonth = startOfLocalDay(now);
  firstThisMonth.setDate(1);
  const lastPrev = new Date(firstThisMonth);
  lastPrev.setDate(0);
  const firstPrev = startOfLocalDay(lastPrev);
  firstPrev.setDate(1);
  return { from: toDateInputValue(firstPrev), to: toDateInputValue(lastPrev) };
}

export function InboxView() {
  const data = useMockData();
  const chief = useChief();
  const [bucket, setBucket] = useState<MessageBucket>("needs_you");
  const initialRange = rangeForPreset("days7");
  const [periodPreset, setPeriodPreset] = useState<InboxPeriodPreset>("days7");
  const [rangeFrom, setRangeFrom] = useState(initialRange.from);
  const [rangeTo, setRangeTo] = useState(initialRange.to);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [includeGoogle, setIncludeGoogle] = useState(true);
  const [includeMicrosoft, setIncludeMicrosoft] = useState(true);
  const [dateOrder, setDateOrder] = useState<"earliest" | "latest">("latest");
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);

  const applyPreset = (preset: Exclude<InboxPeriodPreset, "custom">) => {
    const next = rangeForPreset(preset);
    setPeriodPreset(preset);
    setRangeFrom(next.from);
    setRangeTo(next.to);
    setCalendarOpen(false);
  };

  const rangeLabel = formatInboxRange(rangeFrom, rangeTo);

  const filteredPool = useMemo(() => {
    const q = query.trim().toLowerCase();
    const fromMs = startOfLocalDay(new Date(`${rangeFrom}T00:00:00`)).getTime();
    const toMs = endOfLocalDay(new Date(`${rangeTo}T00:00:00`)).getTime();
    const allowGoogle = includeGoogle || !includeMicrosoft;
    const allowMicrosoft = includeMicrosoft || !includeGoogle;
    const next = data.inbox.filter((i) => {
      const src = i.message.source;
      if (src === "google" && !allowGoogle) return false;
      if (src === "microsoft" && !allowMicrosoft) return false;
      const received = new Date(i.message.receivedAt).getTime();
      if (Number.isFinite(fromMs) && received < fromMs) return false;
      if (Number.isFinite(toMs) && received > toMs) return false;
      if (!q) return true;
      const hay = [i.message.subject, senderSearchText(i.message.from), i.summary]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    next.sort((a, b) => {
      const aAt = new Date(a.message.receivedAt).getTime();
      const bAt = new Date(b.message.receivedAt).getTime();
      return dateOrder === "earliest" ? aAt - bAt : bAt - aAt;
    });
    return next;
  }, [data.inbox, dateOrder, includeGoogle, includeMicrosoft, query, rangeFrom, rangeTo]);

  const items = useMemo(
    () => filteredPool.filter((i) => i.bucket === bucket),
    [bucket, filteredPool],
  );

  const counts = useMemo(() => {
    const c = Object.fromEntries(MESSAGE_BUCKETS.map((b) => [b, 0])) as Record<MessageBucket, number>;
    for (const i of filteredPool) c[i.bucket]++;
    return c;
  }, [filteredPool]);

  // Live sync often lands mail in no_action first — don't leave Needs you selected empty.
  useEffect(() => {
    if (counts[bucket] > 0) return;
    const next = MESSAGE_BUCKETS.find((b) => counts[b] > 0);
    if (next) setBucket(next);
  }, [bucket, counts]);

  const totalMail = filteredPool.length;
  const inboxSub =
    counts.needs_you + counts.needs_manager > 0
      ? `${counts.needs_you + counts.needs_manager} need attention — tap a bucket, move a card to teach.`
      : totalMail > 0
        ? `${totalMail} emails synced — open No action (or another bucket) to review.`
        : "Tap a bucket. Move a card to teach the agent.";

  return (
    <section className="screen" aria-label="Inbox">
      <header className="today-brief-card today-brief-card--inbox" aria-labelledby="inbox-brief-title">
        <div className="today-brief-card__copy">
          <span className="today-brief-card__date">Inbox triage</span>
          <h1 id="inbox-brief-title" className="today-brief-card__title">
            Inbox.
          </h1>
          <p className="today-brief-card__sub">{inboxSub}</p>
        </div>
        <div className="today-brief-card__art" aria-hidden="true">
          <img src="/chaos/pink_blot.jpg" alt="" />
        </div>
      </header>

      <div className="today-seg today-seg--buckets" role="tablist" aria-label="Buckets">
        {MESSAGE_BUCKETS.map((b) => (
          <button
            key={b}
            type="button"
            role="tab"
            aria-selected={bucket === b}
            data-tone={b}
            className={`today-seg__btn${bucket === b ? " is-active" : ""}`}
            onClick={() => setBucket(b)}
          >
            {BUCKET_LABEL[b]}
            <span className="today-seg__count">{counts[b]}</span>
          </button>
        ))}
      </div>

      <div className="inbox-filter" aria-label="Inbox filters">
        <div className="inbox-filter__row">
          <span className="meeting-filter__label">Period</span>
          <div className="meeting-filter__track" role="tablist" aria-label="Time period">
            {(
              [
                { id: "today", label: "Today" },
                { id: "days7", label: "7 days" },
                { id: "days30", label: "Last 30 days" },
                { id: "lastMonth", label: "Last month" },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={!calendarOpen && periodPreset === p.id}
                className={`meeting-filter__chip${!calendarOpen && periodPreset === p.id ? " is-active" : ""}`}
                onClick={() => applyPreset(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`inbox-filter__range-btn${calendarOpen || periodPreset === "custom" ? " is-active" : ""}`}
          aria-expanded={calendarOpen}
          onClick={() => setCalendarOpen((open) => !open)}
        >
          <span className="meeting-filter__label">Dates</span>
          <strong>{rangeLabel.short}</strong>
          <span className="inbox-filter__range-btn__hint">
            {calendarOpen ? "Pick a range, then confirm" : "Tap dates to choose range"}
          </span>
        </button>

        {calendarOpen && (
          <DateRangeCalendar
            from={rangeFrom}
            to={rangeTo}
            onCancel={() => setCalendarOpen(false)}
            onConfirm={({ from, to }) => {
              setRangeFrom(from);
              setRangeTo(to);
              setPeriodPreset("custom");
              setCalendarOpen(false);
            }}
          />
        )}

        <div className="inbox-filter__split">
          <div className="inbox-filter__row inbox-filter__row--sort">
            <span className="meeting-filter__label">Order</span>
            <button
              type="button"
              className="deadline-sort"
              aria-label={
                dateOrder === "earliest"
                  ? "Sorted earliest first. Switch to latest first."
                  : "Sorted latest first. Switch to earliest first."
              }
              onClick={() => setDateOrder((prev) => (prev === "earliest" ? "latest" : "earliest"))}
            >
              <span className="deadline-sort__label">
                {dateOrder === "earliest" ? "Earliest first" : "Latest first"}
              </span>
              <span className="deadline-sort__icon" aria-hidden="true">
                {dateOrder === "earliest" ? "↑" : "↓"}
              </span>
            </button>
          </div>

          <div className="inbox-filter__row">
            <span className="meeting-filter__label">Source</span>
            <div className="inbox-filter__checks" role="group" aria-label="Email source">
              <label className="inbox-filter__check" data-source="google">
                <input
                  type="checkbox"
                  checked={includeGoogle}
                  onChange={(e) => setIncludeGoogle(e.target.checked)}
                />
                <span className="inbox-filter__tick" aria-hidden="true" />
                <span>Google</span>
              </label>
              <label className="inbox-filter__check" data-source="microsoft">
                <input
                  type="checkbox"
                  checked={includeMicrosoft}
                  onChange={(e) => setIncludeMicrosoft(e.target.checked)}
                />
                <span className="inbox-filter__tick" aria-hidden="true" />
                <span>Microsoft</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <label className="inbox-search">
        <span className="meeting-filter__label">Search</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="From or topic…"
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <div className="stack">
        {items.length === 0 && (
          <p className="empty-hint">
            {filteredPool.length === 0
              ? "No emails match these filters. Try widening the date range or Sync now in Settings."
              : `Nothing in “${BUCKET_LABEL[bucket]}”. Other buckets have ${filteredPool.length} email(s) — tap a tab above.`}
          </p>
        )}
        {items.slice(0, 20).map((item) => (
          <MessageCard
            key={item.message.sourceMessageId}
            item={item}
            onMove={(to) => {
              const lesson = data.moveBucket(item.message.sourceMessageId, to);
              if (lesson) {
                if (chief.settings.rememberDecisions) {
                  const rule = getLocalInboxStore(data.uid).getSnapshot().lastLearnedRule;
                  setToast(rule ? `Learned ✓ ${rule}` : "Learned ✓");
                } else {
                  setToast("Moved (learning off)");
                }
                setBucket(to);
              }
            }}
          />
        ))}
      </div>
      <Toast message={toast} onDone={clearToast} />
    </section>
  );
}

export function CalendarView() {
  const data = useMockData();
  const chief = useChief();
  const uid = chief.uid ?? data.uid;
  const [toast, setToast] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);
  const [resolvedConflictKeys, setResolvedConflictKeys] = useState(() => loadResolvedConflicts(uid));
  const [justResolvedIds, setJustResolvedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setResolvedConflictKeys(loadResolvedConflicts(uid));
    setJustResolvedIds(new Set());
  }, [uid]);

  const activeConflicts = useMemo(() => {
    const resolved = new Set(resolvedConflictKeys);
    return data.conflicts.filter((c) => !isConflictResolved(c, resolved));
  }, [data.conflicts, resolvedConflictKeys]);

  /** Open overlaps from today forward — calendar board shouldn't inherit seed history. */
  const upcomingConflicts = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return activeConflicts.filter((c) => new Date(c.overlapEnd).getTime() >= start.getTime());
  }, [activeConflicts]);

  const markConflictFlash = useCallback(
    (conflict: CalendarConflict) => {
      const key = conflictPairKey(conflict.eventIdA, conflict.eventIdB);
      setResolvedConflictKeys((prev) => {
        if (prev.includes(key)) return prev;
        const next = [...prev, key];
        saveResolvedConflicts(uid, next);
        return next;
      });
      const flashIds = [conflict.eventIdA, conflict.eventIdB];
      setJustResolvedIds((prev) => {
        const next = new Set(prev);
        for (const id of flashIds) next.add(id);
        return next;
      });
      window.setTimeout(() => {
        setJustResolvedIds((prev) => {
          const next = new Set(prev);
          for (const id of flashIds) next.delete(id);
          return next;
        });
      }, 2800);
    },
    [uid],
  );

  const saveConflictReschedule = useCallback(
    async (save: ConflictRescheduleSave) => {
      const result = await applyConflictReschedule(
        {
          eventsById: data.eventsById,
          events: data.events,
          rescheduleEvent: data.rescheduleEvent,
          approvalGate: data.approvalGate,
        },
        save,
      );
      if (result.ok) markConflictFlash(save.conflict);
      setToast(result.message);
    },
    [data, markConflictFlash],
  );

  const unifiedEvents = useMemo(() => {
    if (upcomingConflicts.length === data.conflicts.length) return data.unifiedEvents;
    return data.unifiedEvents.map((e) => {
      const hits = upcomingConflicts.filter(
        (c) =>
          c.eventIdA === e.sourceEventId ||
          c.eventIdB === e.sourceEventId ||
          e.linkedSourceEventIds.includes(c.eventIdA) ||
          e.linkedSourceEventIds.includes(c.eventIdB),
      );
      if (hits.length === 0) {
        return e.conflict ? { ...e, conflict: false, conflictWithIds: [] as string[] } : e;
      }
      const others = new Set<string>();
      for (const h of hits) {
        if (h.eventIdA !== e.sourceEventId && !e.linkedSourceEventIds.includes(h.eventIdA)) {
          others.add(h.eventIdA);
        }
        if (h.eventIdB !== e.sourceEventId && !e.linkedSourceEventIds.includes(h.eventIdB)) {
          others.add(h.eventIdB);
        }
      }
      return { ...e, conflict: true, conflictWithIds: [...others] };
    });
  }, [data.unifiedEvents, data.conflicts.length, upcomingConflicts]);

  return (
    <section className="screen screen-calendar" aria-label="Calendar">
      <header className="today-brief-card today-brief-card--calendar" aria-labelledby="calendar-brief-title">
        <div className="today-brief-card__copy">
          <span className="today-brief-card__date">Unified schedule</span>
          <h1 id="calendar-brief-title" className="today-brief-card__title">
            Calendar.
          </h1>
          <p className="today-brief-card__sub">
            {upcomingConflicts.length > 0
              ? "Orange days mark overlaps — open one, swipe a meeting to fix."
              : "Google and Microsoft on one quiet board."}
          </p>
        </div>
        <div className="today-brief-card__art" aria-hidden="true">
          <img src="/chaos/blue_blot.jpg" alt="" />
        </div>
      </header>
      <UnifiedCalendar
        events={unifiedEvents}
        normalizedEvents={data.events}
        conflicts={upcomingConflicts}
        eventsById={data.eventsById}
        justResolvedIds={justResolvedIds}
        onReschedule={saveConflictReschedule}
      />
      <Toast message={toast} onDone={clearToast} />
    </section>
  );
}

export function AssistantView({
  contextRef,
  seedPrompt,
  askEmail,
  onClearContext,
}: {
  contextRef?: string;
  seedPrompt?: string;
  askEmail?: {
    messageId: string;
    subject: string;
    from: string;
    to?: string;
    summary?: string;
    bodyPreview?: string;
  };
  onClearContext?: () => void;
} = {}) {
  const [composing, setComposing] = useState(false);
  const [focusMode, setFocusMode] = useState(false);

  useEffect(() => {
    const app = document.querySelector(".chief-app");
    app?.classList.toggle("is-iselle-focus", focusMode);
    document.body.classList.toggle("iselle-focus-open", focusMode);
    return () => {
      app?.classList.remove("is-iselle-focus");
      document.body.classList.remove("iselle-focus-open");
    };
  }, [focusMode]);

  useEffect(() => {
    if (!focusMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocusMode(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusMode]);

  return (
    <section
      className={`screen screen-assistant${composing ? " is-composing" : ""}${focusMode ? " is-focus" : ""}`}
      aria-label="Iselle"
    >
      {!focusMode && (
        <header className="screen-head screen-head-compact iselle-head">
          <div className="iselle-head__copy">
            <h1 className="iselle-hello">Hi — I&apos;m Iselle</h1>
            {!composing && <p className="iselle-sign">I am here to help you</p>}
          </div>
          <IselleMascot size={composing ? 56 : 88} className="iselle-head__mascot" />
        </header>
      )}
      <AssistantChat
        contextRef={contextRef}
        seedPrompt={seedPrompt}
        askEmail={askEmail}
        onClearContext={onClearContext}
        onComposeFocusChange={setComposing}
        focusMode={focusMode}
        onFocusModeChange={setFocusMode}
      />
    </section>
  );
}

export function WaitingView() {
  const data = useMockData();
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);

  return (
    <section className="screen" aria-label="Waiting">
      <header className="screen-head">
        <span className="chief-eyebrow">Waiting for reply</span>
        <h1 className="screen-title">Waiting</h1>
        <p className="screen-sub">Tracked threads. Overdue turns orange — nudge still needs Approve.</p>
      </header>

      <div className="stack">
        {data.waiting.map((w) => {
          const days = Math.floor((Date.now() - new Date(w.sentAt).getTime()) / 86400_000);
          const overdue = w.status === "waiting" && days >= 3;
          const original =
            data.seed.googleMessages.find((m) => m.sourceMessageId === w.messageId) ??
            data.seed.microsoftMessages.find((m) => m.sourceMessageId === w.messageId);
          return (
            <article
              key={w.messageId}
              className={`wait-card${overdue ? " is-overdue" : ""}${w.status === "answered" ? " is-answered" : ""}`}
            >
              <div className="wait-top">
                <strong>{w.person}</strong>
                <span className="wait-status">
                  {w.status === "answered" ? "Answered" : overdue ? "Overdue" : "Waiting"}
                </span>
              </div>
              <p className="wait-subject">{w.subject}</p>
              <p className="wait-meta">
                Sent {days} day{days === 1 ? "" : "s"} ago
              </p>
              {w.answerSummary && <p className="wait-answer">{w.answerSummary}</p>}
              {overdue && original && draftFor !== w.messageId && (
                <button
                  type="button"
                  className="msg-draft-btn"
                  onClick={() => setDraftFor(w.messageId)}
                >
                  Draft follow-up
                </button>
              )}
              {overdue && original && draftFor === w.messageId && (
                <WaitingFollowupDraft
                  messageId={w.messageId}
                  onDone={(msg) => {
                    setDraftFor(null);
                    setToast(msg);
                  }}
                />
              )}
            </article>
          );
        })}
      </div>
      <Toast message={toast} onDone={clearToast} />
    </section>
  );
}

function WaitingFollowupDraft({
  messageId,
  onDone,
}: {
  messageId: string;
  onDone: (toast: string) => void;
}) {
  const data = useMockData();
  const message =
    data.seed.googleMessages.find((m) => m.sourceMessageId === messageId) ??
    data.seed.microsoftMessages.find((m) => m.sourceMessageId === messageId);

  const stored = useMemo(() => {
    if (!message) return null;
    const draft = overdueFollowupDraft(
      {
        messageId,
        threadId: message.threadId,
        subject: message.subject,
        sentAt: message.receivedAt,
        nextCheckAt: new Date().toISOString(),
        status: "waiting",
        followupsSent: 0,
        maxFollowups: 2,
      },
      message,
      { body: data.seed.bodies[messageId] },
    );
    return {
      draft,
      ...data.approvalGate.proposeSendDraft(draft, {
        to: message.to[0] ?? message.from,
        subject: `Re: ${message.subject}`,
        id: `followup_${messageId}`,
      }),
    };
  }, [data.approvalGate, data.seed.bodies, message, messageId]);

  const [action, setAction] = useState(stored?.doc);

  if (!message || !stored || !action) return null;

  return (
    <ActionCardView
      card={{
        actionId: stored.id,
        type: "send_email",
        title: "Follow-up draft",
        summary: stored.draft.body.slice(0, 120),
        payload: action.payload,
        status: "proposed",
        sources: stored.draft.sources,
      }}
      action={action}
      onClose={() => {
        if (action.status === "proposed" || action.status === "approved") {
          data.approvalGate.transition(stored.id, "rejected", "Closed draft");
        }
        onDone("Draft closed");
      }}
      onApprove={async () => {
        data.approvalGate.transition(stored.id, "approved");
        const { action: next } = await data.approvalGate.execute(stored.id);
        setAction(next);
        onDone("Follow-up sent (simulated)");
      }}
      onReject={() => {
        setAction(data.approvalGate.transition(stored.id, "rejected"));
        onDone("Follow-up rejected");
      }}
      onEdit={(payload) => {
        setAction(data.approvalGate.updatePayload(stored.id, payload));
      }}
    />
  );
}

function TeacherLearningRow() {
  const data = useMockData();
  const label = data.teacherState
    ? teacherStatusLabel(data.teacherState)
    : `Learning: active (${data.corrections.filter((c) => !c.processedByTeacher).length} lessons queued)`;
  const bucketRules = data.memory.rules.slice(0, 8);
  const agentRules = Object.entries(data.agentMemory).flatMap(([agent, doc]) =>
    (doc?.rules ?? []).map((r) => ({ agent, rule: r })),
  );
  return (
    <div className="settings-row settings-row--stack">
      <strong>What I&apos;ve learned</strong>
      <span>{label}</span>
      {bucketRules.length === 0 && agentRules.length === 0 ? (
        <span className="empty-hint">
          Move an inbox card or reject/edit an Iselle action to teach a rule.
        </span>
      ) : (
        <ul className="learned-rules">
          {agentRules.map(({ agent, rule }) => (
            <li key={rule.id}>
              <span>
                Iselle learned ({agent}): {rule.text}
              </span>
              <button
                type="button"
                className="learned-rules-delete"
                onClick={() =>
                  data.deleteLearnedRule({
                    kind: "agent",
                    agent: agent as "scheduler" | "mail" | "briefing" | "iselle",
                    ruleId: rule.id,
                  })
                }
              >
                Delete
              </button>
            </li>
          ))}
          {bucketRules.map((r) => (
            <li key={r.id}>
              <span>{r.text}</span>
              <button
                type="button"
                className="learned-rules-delete"
                onClick={() => data.deleteLearnedRule({ kind: "memory", ruleId: r.id })}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="msg-move" onClick={() => data.runTeacherPass(true)}>
        Run teacher check
      </button>
    </div>
  );
}

function RoutingTraceSettingsRow() {
  const chief = useChief();
  const [logs, setLogs] = useState(() => getAgentLogs(chief.uid ?? undefined));
  useEffect(() => {
    return onAgentLogs(() => setLogs(getAgentLogs(chief.uid ?? undefined)));
  }, [chief.uid]);
  const latest = logs[0];
  return (
    <div className="settings-row settings-row--stack">
      <label className="settings-row" style={{ padding: 0, border: "none" }}>
        <strong>Show routing trace</strong>
        <input
          type="checkbox"
          checked={!!chief.settings.showRoutingTrace}
          onChange={(e) => chief.updateSettings({ showRoutingTrace: e.target.checked })}
        />
      </label>
      {chief.settings.showRoutingTrace && (
        <div className="routing-trace" aria-live="polite">
          <strong>Last Iselle route</strong>
          {latest
            ? [
                `${latest.viaAgent ?? "iselle"} · ${latest.toolUsed ?? "—"} · ${latest.routeSource ?? "—"}`,
                ...(latest.steps ?? []).map(
                  (s) =>
                    `→ ${s.agent}${s.tool ? `:${s.tool}` : ""} ${s.ok ? "ok" : "fail"} ${s.latencyMs}ms${
                      s.note ? ` (${s.note})` : ""
                    }`,
                ),
              ].join("\n")
            : "No agent logs yet — send an Iselle message."}
        </div>
      )}
    </div>
  );
}

function RemindersPreviewRow() {
  const data = useMockData();
  const chief = useChief();
  const planned = useMemo(
    () =>
      planReminders({
        events: data.events,
        settings: chief.settings.reminders,
        todos: [{ id: "todo_photos", title: "Send photos" }],
      }),
    [data.events, chief.settings.reminders],
  );
  return (
    <div className="settings-row">
      <strong>Upcoming reminders</strong>
      <span>{planned.length}</span>
    </div>
  );
}

export function SettingsView({ onOpenOnboarding }: { onOpenOnboarding?: () => void } = {}) {
  const data = useMockData();
  const chief = useChief();
  const accountsApi = useAccounts();
  const [receipt, setReceipt] = useState<string | null>(null);
  const [section, setSection] = useState<"main" | "account" | "accounts" | "activity">("main");
  const [firstName, setFirstName] = useState(chief.demoProfile?.firstName ?? "");
  const [lastName, setLastName] = useState(chief.demoProfile?.lastName ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [accountMsg, setAccountMsg] = useState<string | null>(null);
  const [accountErr, setAccountErr] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);

  if (section === "account") {
    const profile = chief.demoProfile;
    const isPitchDemo = chief.uid === "demo_ava";
    return (
      <section className="screen" aria-label="My account">
        <header className="screen-head">
          <button type="button" className="auth-btn auth-btn--ghost" onClick={() => setSection("main")}>
            ← Settings
          </button>
          <h1 className="screen-title">My account</h1>
          <p className="screen-sub">Your name and password for this Chief account.</p>
        </header>
        <div className="stack">
          <div className="settings-row settings-row--stack">
            <strong>Email</strong>
            <span>{profile?.email || chief.user?.email || "—"}</span>
          </div>
          <label className="auth-field">
            First name
            <input
              type="text"
              autoComplete="given-name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              disabled={isPitchDemo}
            />
          </label>
          <label className="auth-field">
            Surname
            <input
              type="text"
              autoComplete="family-name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              disabled={isPitchDemo}
            />
          </label>
          {!isPitchDemo && (
            <button
              type="button"
              className="auth-btn"
              disabled={accountBusy}
              onClick={() => {
                setAccountErr(null);
                setAccountMsg(null);
                try {
                  chief.updateAccountProfile({ firstName, lastName });
                  setAccountMsg("Name saved.");
                } catch (e) {
                  setAccountErr(e instanceof Error ? e.message : "Could not save name");
                }
              }}
            >
              Save name
            </button>
          )}
          {isPitchDemo && (
            <p className="empty-hint">Pitch demo uses Ava Lindgren — create your own account to edit name/password.</p>
          )}
          {!isPitchDemo && (
            <>
              <p className="auth-demo-label">Reset password</p>
              <label className="auth-field">
                Current password
                <input
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </label>
              <label className="auth-field">
                New password
                <input
                  type="password"
                  autoComplete="new-password"
                  value={nextPassword}
                  onChange={(e) => setNextPassword(e.target.value)}
                  placeholder="At least 6 characters"
                />
              </label>
              <button
                type="button"
                className="auth-btn auth-btn--primary"
                disabled={accountBusy}
                onClick={() => {
                  setAccountBusy(true);
                  setAccountErr(null);
                  setAccountMsg(null);
                  void chief
                    .changePassword(currentPassword, nextPassword)
                    .then(() => {
                      setAccountMsg("Password updated.");
                      setCurrentPassword("");
                      setNextPassword("");
                    })
                    .catch((e: unknown) => {
                      setAccountErr(e instanceof Error ? e.message : "Could not change password");
                    })
                    .finally(() => setAccountBusy(false));
                }}
              >
                Update password
              </button>
            </>
          )}
          {accountErr && (
            <p className="auth-error" role="alert">
              {accountErr}
            </p>
          )}
          {accountMsg && (
            <p className="auth-info" role="status">
              {accountMsg}
            </p>
          )}
        </div>
      </section>
    );
  }

  if (section === "accounts") {
    return (
      <section className="screen" aria-label="Connected accounts">
        <header className="screen-head">
          <button type="button" className="auth-btn auth-btn--ghost" onClick={() => setSection("main")}>
            ← Settings
          </button>
          <h1 className="screen-title">Connected accounts</h1>
          <p className="screen-sub">Tokens live in Secret Manager. Disconnect revokes and deletes.</p>
        </header>
        <div className="stack">
          {accountsApi.accounts.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              onReconnect={() => void accountsApi.reconnect(a.id)}
              onPause={() => void accountsApi.setPaused(a.id, !a.paused)}
              onDisconnect={() => {
                if (!window.confirm(`Disconnect ${a.email}? This deletes that account's stored data.`)) return;
                void accountsApi.disconnect(a.id).then((r) => {
                  if (r) setReceipt(r.summary);
                });
              }}
            />
          ))}
          <button type="button" className="auth-btn" onClick={() => void accountsApi.addAnother("google")}>
            Add Google account
          </button>
          <button type="button" className="auth-btn" onClick={() => void accountsApi.addAnother("microsoft")}>
            Add Microsoft account
          </button>
          {accountsApi.hasLiveAccounts && (
            <button
              type="button"
              className="auth-btn auth-btn--primary"
              disabled={accountsApi.syncing}
              onClick={() => void accountsApi.syncNow()}
            >
              {accountsApi.syncing ? "Syncing…" : "Sync now"}
            </button>
          )}
          <button type="button" className="auth-btn" onClick={() => onOpenOnboarding?.()}>
            Open onboarding wizard
          </button>
          {(receipt || accountsApi.lastSyncError) && (
            <p className="empty-hint">{receipt ?? accountsApi.lastSyncError}</p>
          )}
        </div>
      </section>
    );
  }

  if (section === "activity") {
    return (
      <section className="screen" aria-label="Activity">
        <header className="screen-head">
          <button type="button" className="auth-btn auth-btn--ghost" onClick={() => setSection("main")}>
            ← Settings
          </button>
          <h1 className="screen-title">Activity</h1>
          <p className="screen-sub">Sign-ins, devices, account changes, deletions.</p>
        </header>
        <div className="stack">
          {chief.securityLog.length === 0 && <p className="empty-hint">No events yet.</p>}
          {chief.securityLog.map((e, i) => (
            <div key={`${e.at}-${i}`} className="settings-row settings-row--stack">
              <strong>{e.type.replace(/_/g, " ")}</strong>
              <span>{e.summary}</span>
              <span className="account-meta">{new Date(e.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="screen" aria-label="Settings">
      <header className="screen-head">
        <span className="chief-eyebrow">Privacy & accounts</span>
        <h1 className="screen-title">Settings</h1>
        <p className="screen-sub">
          Signed in as{" "}
          <strong>
            {chief.demoProfile
              ? `${chief.demoProfile.firstName} ${chief.demoProfile.lastName}`.trim()
              : (chief.user?.displayName ?? chief.user?.email ?? "Athlete")}
          </strong>
        </p>
      </header>

      <div className="stack">
        <button
          type="button"
          className="settings-row settings-row--btn"
          onClick={() => {
            setFirstName(chief.demoProfile?.firstName ?? "");
            setLastName(chief.demoProfile?.lastName ?? "");
            setAccountErr(null);
            setAccountMsg(null);
            setSection("account");
          }}
        >
          <strong>My account</strong>
          <span>
            {chief.demoProfile
              ? `${chief.demoProfile.firstName} ${chief.demoProfile.lastName}`.trim()
              : "Profile"}
          </span>
        </button>
        <button type="button" className="settings-row settings-row--btn" onClick={() => setSection("accounts")}>
          <strong>Connected accounts</strong>
          <span>{accountsApi.accounts.length}</span>
        </button>
        <button type="button" className="settings-row settings-row--btn" onClick={() => setSection("activity")}>
          <strong>Activity</strong>
          <span>{chief.securityLog.length}</span>
        </button>
        <div className="settings-row">
          <strong>Session lock</strong>
          <span>{chief.settings.sessionLockMinutes} min</span>
        </div>
        <label className="settings-row">
          <strong>Retention</strong>
          <select
            value={chief.settings.retentionMonths}
            onChange={(e) =>
              chief.updateSettings({
                retentionMonths: Number(e.target.value) as 3 | 6 | 12,
              })
            }
          >
            <option value={3}>3 months</option>
            <option value={6}>6 months</option>
            <option value={12}>12 months</option>
          </select>
        </label>
        <label className="settings-row">
          <strong>Remember my decisions</strong>
          <input
            type="checkbox"
            checked={chief.settings.rememberDecisions}
            onChange={(e) => chief.updateSettings({ rememberDecisions: e.target.checked })}
          />
        </label>
        <label className="settings-row">
          <strong>If deleted at source</strong>
          <select
            value={chief.settings.deletedAtSourcePolicy}
            onChange={(e) =>
              chief.updateSettings({
                deletedAtSourcePolicy: e.target.value as "keep_marked" | "delete_summary" | "ask",
              })
            }
          >
            <option value="keep_marked">Keep marked</option>
            <option value="delete_summary">Delete summary</option>
            <option value="ask">Ask each time</option>
          </select>
        </label>
        <label className="settings-row">
          <strong>Reminders</strong>
          <input
            type="checkbox"
            checked={chief.settings.reminders.masterEnabled}
            onChange={(e) =>
              chief.updateSettings({
                reminders: { ...chief.settings.reminders, masterEnabled: e.target.checked },
              })
            }
          />
        </label>
        <label className="settings-row">
          <strong>DND in meetings</strong>
          <input
            type="checkbox"
            checked={chief.settings.reminders.doNotDisturbDuringMeetings}
            onChange={(e) =>
              chief.updateSettings({
                reminders: {
                  ...chief.settings.reminders,
                  doNotDisturbDuringMeetings: e.target.checked,
                },
              })
            }
          />
        </label>
        <div className="settings-row">
          <strong>Meeting remind</strong>
          <span>
            onsite {chief.settings.reminders.onsiteMeetingMinutesBefore}m · online{" "}
            {chief.settings.reminders.onlineMeetingMinutesBefore}m
          </span>
        </div>
        <div className="settings-row">
          <strong>Todo times</strong>
          <span>{chief.settings.reminders.todoTimes.join(", ")}</span>
        </div>
        <label className="settings-row">
          <strong>Follow-up wait</strong>
          <select
            value={chief.settings.followups.daysToWait}
            onChange={(e) =>
              chief.updateSettings({
                followups: {
                  ...chief.settings.followups,
                  daysToWait: Number(e.target.value),
                },
              })
            }
          >
            <option value={2}>2 days</option>
            <option value={3}>3 days</option>
            <option value={5}>5 days</option>
            <option value={7}>7 days</option>
          </select>
        </label>
        <label className="settings-row">
          <strong>Max follow-ups</strong>
          <select
            value={chief.settings.followups.maxFollowups}
            onChange={(e) =>
              chief.updateSettings({
                followups: {
                  ...chief.settings.followups,
                  maxFollowups: Number(e.target.value),
                },
              })
            }
          >
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={3}>3</option>
          </select>
        </label>
        <TeacherLearningRow />
        <RoutingTraceSettingsRow />
        <div className="settings-row settings-row--stack">
          <strong>Lessons</strong>
          <span>{data.lessons.length} saved</span>
        </div>
        {data.lessons.length > 0 && (
          <ul className="settings-lesson-list">
            {data.lessons.slice(0, 12).map((lesson) => (
              <li key={lesson.id} className="settings-lesson-item">
                <div>
                  <strong>{lesson.utterance.slice(0, 72) || lesson.note || lesson.id}</strong>
                  {lesson.note ? <span className="screen-sub">{lesson.note.slice(0, 100)}</span> : null}
                </div>
                <button
                  type="button"
                  className="action-btn action-btn--reject"
                  onClick={() => data.deleteLesson(lesson.id)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <RemindersPreviewRow />
        <div className="settings-row">
          <strong>Briefing channel</strong>
          <span>{chief.settings.briefingChannel}</span>
        </div>
        <div className="settings-row">
          <strong>Seed uid</strong>
          <span>{data.seed.meta.uid}</span>
        </div>
        <div className="settings-row">
          <strong>Messages in mock</strong>
          <span>{data.inbox.length}</span>
        </div>
        <button type="button" className="auth-btn" onClick={() => chief.lockNow()}>
          Lock now
        </button>
        <button type="button" className="auth-btn" onClick={() => void chief.signOutAllDevices()}>
          Sign out of all devices
        </button>
        <button
          type="button"
          className="auth-btn auth-btn--danger"
          onClick={() => {
            if (
              window.confirm(
                "Delete all Chief data for this account on this device? You will be signed out.",
              )
            ) {
              void chief.deleteAllData();
            }
          }}
        >
          Delete all data
        </button>
        <button type="button" className="auth-btn auth-btn--ghost" onClick={() => void chief.signOut()}>
          Sign out
        </button>
      </div>
    </section>
  );
}
