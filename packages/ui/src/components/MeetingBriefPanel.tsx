import type { MeetingBriefDoc } from "@chief/core";

export function MeetingBriefPanel({
  brief,
  eventTitle,
  onClose,
  onGoalChange,
}: {
  brief: MeetingBriefDoc;
  eventTitle: string;
  onClose: () => void;
  onGoalChange?: (goal: string) => void;
}) {
  return (
    <div className="evt-sheet-root" role="presentation">
      <button type="button" className="evt-sheet-backdrop" aria-label="Close" onClick={onClose} />
      <div className="evt-sheet evt-sheet--brief" role="dialog" aria-modal="true" aria-label="Meeting brief">
        <div className="evt-sheet-handle" aria-hidden="true" />
        <header className="evt-sheet-head">
          <h2>Meeting brief</h2>
          <button type="button" className="evt-sheet-close" onClick={onClose}>
            Close
          </button>
        </header>
        <p className="evt-sheet-when">{eventTitle}</p>

        <h3 className="brief-label">Who</h3>
        <ul className="brief-list">
          {brief.who.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>

        <h3 className="brief-label">Open points</h3>
        <ul className="brief-list">
          {brief.openPoints.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>

        <h3 className="brief-label">Her goal</h3>
        {onGoalChange ? (
          <textarea
            className="brief-goal"
            rows={3}
            value={brief.goal}
            onChange={(e) => onGoalChange(e.target.value)}
          />
        ) : (
          <p className="evt-sheet-note">{brief.goal}</p>
        )}

        <h3 className="brief-label">Sources</h3>
        <ul className="brief-sources">
          {brief.sources.map((s) => (
            <li key={`${s.label}-${s.messageId ?? s.url ?? ""}`}>
              {s.messageId ? (
                <a href={`#msg-${s.messageId}`}>{s.label}</a>
              ) : (
                <span>{s.label}</span>
              )}
            </li>
          ))}
        </ul>
        <p className="brief-meta">
          Confidence {Math.round(brief.confidence * 100)}% ·{" "}
          <span className="model-badge" data-model="local">
            LOCAL
          </span>
        </p>
      </div>
    </div>
  );
}
