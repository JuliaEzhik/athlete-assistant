import {
  meetingIntakeToActionCard,
  type ActionCard,
  type ActionDoc,
  type MeetingIntake,
} from "@chief/core";
import { useMemo, useState } from "react";

function formatSlot(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-GB", {
    timeZone: "Europe/Berlin",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

export function MeetingIntakeCard({
  intake,
  proposeFromCard,
  onProposed,
}: {
  intake: MeetingIntake;
  proposeFromCard: (card: ActionCard) => { id: string; doc: ActionDoc };
  onProposed: (stored: { id: string; doc: ActionDoc; card: ActionCard }) => void;
}) {
  const [title, setTitle] = useState(intake.draft.title);
  const [durationMinutes, setDurationMinutes] = useState(intake.draft.durationMinutes);
  const [slotStart, setSlotStart] = useState(intake.draft.start ?? "");
  const [attendees, setAttendees] = useState(intake.draft.attendees);
  const [location, setLocation] = useState(intake.draft.location);
  const [conferenceLink, setConferenceLink] = useState(intake.draft.conferenceLink);
  const [skipAttendees, setSkipAttendees] = useState(!intake.draft.attendees);
  const [skipLocation, setSkipLocation] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const slots = useMemo(
    () =>
      intake.proposal.suggestedSlots.map((s) => ({
        start: s.start,
        end: new Date(new Date(s.start).getTime() + durationMinutes * 60_000).toISOString(),
      })),
    [intake.proposal.suggestedSlots, durationMinutes],
  );
  const selectedEnd = slots.find((s) => s.start === slotStart)?.end;

  return (
    <div className="meeting-intake" aria-label="Schedule meeting">
      <p className="meeting-intake-lead">Fill what you know — Skip the optional bits.</p>

      <label className="meeting-field">
        <span>How long?</span>
        <select
          value={durationMinutes}
          onChange={(e) => setDurationMinutes(Number(e.target.value))}
        >
          {[15, 30, 45, 60, 90].map((m) => (
            <option key={m} value={m}>
              {m} min
            </option>
          ))}
        </select>
      </label>

      <fieldset className="meeting-field">
        <legend>Which free slot?</legend>
        {slots.length === 0 && <p className="empty-hint">No free slots in that window.</p>}
        <div className="meeting-slots">
          {slots.map((s) => (
            <button
              key={s.start}
              type="button"
              className={`meeting-slot${slotStart === s.start ? " is-selected" : ""}`}
              onClick={() => setSlotStart(s.start)}
            >
              {formatSlot(s.start)}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="meeting-field">
        <span>Meeting name</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Coffee with Markus"
        />
      </label>

      <div className="meeting-field meeting-field--optional">
        <div className="meeting-field-head">
          <span>Attendees</span>
          <button
            type="button"
            className="msg-move"
            onClick={() => {
              setSkipAttendees(true);
              setAttendees("");
            }}
          >
            Skip
          </button>
        </div>
        {!skipAttendees ? (
          <input
            value={attendees}
            onChange={(e) => {
              setSkipAttendees(false);
              setAttendees(e.target.value);
            }}
            placeholder="Me — or emails/names, comma-separated"
          />
        ) : (
          <button type="button" className="msg-move" onClick={() => setSkipAttendees(false)}>
            Add attendees
          </button>
        )}
      </div>

      <div className="meeting-field meeting-field--optional">
        <div className="meeting-field-head">
          <span>Location / link</span>
          <button
            type="button"
            className="msg-move"
            onClick={() => {
              setSkipLocation(true);
              setLocation("");
              setConferenceLink("");
            }}
          >
            Skip
          </button>
        </div>
        {!skipLocation ? (
          <div className="meeting-field-stack">
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Address or room"
            />
            <input
              value={conferenceLink}
              onChange={(e) => setConferenceLink(e.target.value)}
              placeholder="Meet / Teams / Zoom link"
            />
          </div>
        ) : (
          <button type="button" className="msg-move" onClick={() => setSkipLocation(false)}>
            Add location or link
          </button>
        )}
      </div>

      {error && <p className="meeting-intake-error">{error}</p>}

      <button
        type="button"
        className="action-btn action-btn--approve"
        onClick={() => {
          const t = title.trim();
          if (!t) {
            setError("What should we call this meeting?");
            return;
          }
          if (!durationMinutes || durationMinutes < 5) {
            setError("How long is the meeting?");
            return;
          }
          if (!slotStart || !selectedEnd) {
            setError("Pick a free slot to start.");
            return;
          }
          setError(null);
          const card = meetingIntakeToActionCard({
            title: t,
            durationMinutes,
            start: slotStart,
            end: selectedEnd,
            attendees: skipAttendees ? undefined : attendees,
            location: skipLocation ? undefined : location,
            conferenceLink: skipLocation ? undefined : conferenceLink,
          });
          const stored = proposeFromCard(card);
          const withId = { ...card, actionId: stored.id };
          onProposed({ id: stored.id, doc: stored.doc, card: withId });
        }}
      >
        Propose in Google
      </button>
    </div>
  );
}
