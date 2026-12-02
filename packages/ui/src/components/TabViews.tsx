import {
  MESSAGE_BUCKETS,
  overdueFollowupDraft,
  planReminders,
  teacherStatusLabel,
  type MessageBucket,
} from "@chief/core";
import { useCallback, useMemo, useState } from "react";
import { useAccounts } from "../state/AccountsProvider.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { getLocalInboxStore } from "../services/localStore.ts";
import { AccountCard } from "./accounts/AccountCard.tsx";
import { ActionCardView } from "./ActionCardView.tsx";
import { AssistantChat } from "./AssistantChat.tsx";
import { UnifiedCalendar } from "./calendar/UnifiedCalendar.tsx";
import { EventRow } from "./EventRow.tsx";
import { MessageCard } from "./MessageCard.tsx";
import { Toast } from "./Toast.tsx";

const BUCKET_LABEL: Record<MessageBucket, string> = {
  needs_you: "Needs you",
  needs_manager: "Needs manager",
  quick_reply: "Quick reply",
  no_action: "No action",
};

export function TodayView() {
  const data = useMockData();
  const { briefing } = data;
  const topItems = briefing.topEmails
    .map((t) => data.inbox.find((i) => i.message.sourceMessageId === t.messageId))
    .filter(Boolean);

  return (
    <section className="screen" aria-label="Today">
      <header className="screen-head">
        <span className="chief-eyebrow">Daily briefing</span>
        <h1 className="screen-title">Today</h1>
        <p className="screen-sub">{briefing.scheduleSummary}</p>
      </header>

      {(briefing.conflicts.length > 0 || data.conflicts.length > 0) && (
        <div className="banner-conflict" role="status">
          {briefing.conflicts[0]?.note ??
            `${data.conflicts.length} calendar conflict${data.conflicts.length === 1 ? "" : "s"}`}{" "}
          — not auto-resolved
        </div>
      )}

      {briefing.deadlines.length > 0 && (
        <>
          <h2 className="section-label">Deadlines</h2>
          <ul className="brief-list brief-list--tight">
            {briefing.deadlines.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        </>
      )}

      {briefing.restGaps.length > 0 && (
        <>
          <h2 className="section-label">Protect these gaps</h2>
          <ul className="brief-list brief-list--tight">
            {briefing.restGaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </>
      )}

      <h2 className="section-label">Coming up</h2>
      <div className="stack">
        {data.todayEvents.slice(0, 6).map((e) => (
          <EventRow key={`${e.source}-${e.sourceEventId}`} event={e} conflicts={data.conflicts} />
        ))}
      </div>

      <h2 className="section-label">Top emails</h2>
      <div className="stack">
        {(topItems.length ? topItems : data.topInbox).map((item) => (
          <MessageCard key={item!.message.sourceMessageId} item={item!} />
        ))}
      </div>
    </section>
  );
}

export function InboxView() {
  const data = useMockData();
  const chief = useChief();
  const [bucket, setBucket] = useState<MessageBucket>("needs_you");
  const [toast, setToast] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);

  const items = useMemo(
    () => data.inbox.filter((i) => i.bucket === bucket),
    [data.inbox, bucket],
  );

  const counts = useMemo(() => {
    const c = Object.fromEntries(MESSAGE_BUCKETS.map((b) => [b, 0])) as Record<MessageBucket, number>;
    for (const i of data.inbox) c[i.bucket]++;
    return c;
  }, [data.inbox]);

  return (
    <section className="screen" aria-label="Inbox">
      <header className="screen-head">
        <span className="chief-eyebrow">Inbox triage</span>
        <h1 className="screen-title">Inbox</h1>
        <p className="screen-sub">Tap a bucket. Move a card to teach the agent.</p>
      </header>

      <div className="bucket-tabs" role="tablist" aria-label="Buckets">
        {MESSAGE_BUCKETS.map((b) => (
          <button
            key={b}
            type="button"
            role="tab"
            aria-selected={bucket === b}
            className={`bucket-tab${bucket === b ? " is-active" : ""}`}
            data-bucket={b}
            onClick={() => setBucket(b)}
          >
            {BUCKET_LABEL[b]}
            <em>{counts[b]}</em>
          </button>
        ))}
      </div>

      <div className="stack">
        {items.length === 0 && <p className="empty-hint">Nothing in this bucket.</p>}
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

  return (
    <section className="screen screen-calendar" aria-label="Calendar">
      <header className="screen-head screen-head-compact">
        <span className="chief-eyebrow">Unified calendar</span>
        <h1 className="screen-title">Calendar</h1>
      </header>
      {data.conflicts.length > 0 && (
        <div className="banner-conflict" role="status">
          {data.conflicts.length} conflict{data.conflicts.length === 1 ? "" : "s"} across Google +
          Microsoft — not auto-resolved
        </div>
      )}
      <UnifiedCalendar
        events={data.unifiedEvents}
        eventsById={data.eventsById}
        messages={[...data.seed.googleMessages, ...data.seed.microsoftMessages]}
        bodies={data.seed.bodies}
      />
    </section>
  );
}

export function AssistantView({
  contextRef,
  seedPrompt,
  onClearContext,
}: {
  contextRef?: string;
  seedPrompt?: string;
  onClearContext?: () => void;
} = {}) {
  return (
    <section className="screen screen-assistant" aria-label="Iselle">
      <header className="screen-head screen-head-compact">
        <span className="chief-eyebrow">Ask Iselle</span>
        <h1 className="screen-title">Iselle</h1>
        <p className="screen-sub">Sources on every answer. Actions need your Approve.</p>
      </header>
      <AssistantChat
        contextRef={contextRef}
        seedPrompt={seedPrompt}
        onClearContext={onClearContext}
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
  const rules = data.memory.rules.slice(0, 5);
  return (
    <div className="settings-row settings-row--stack">
      <strong>What I&apos;ve learned</strong>
      <span>{label}</span>
      {rules.length === 0 ? (
        <span className="empty-hint">Move an inbox card to teach Iselle a rule.</span>
      ) : (
        <ul className="learned-rules">
          {rules.map((r) => (
            <li key={r.id}>{r.text}</li>
          ))}
        </ul>
      )}
      <button type="button" className="msg-move" onClick={() => data.runTeacherPass(true)}>
        Run teacher check
      </button>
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
              onReconnect={() => accountsApi.reconnect(a.id)}
              onPause={() => accountsApi.setPaused(a.id, !a.paused)}
              onDisconnect={() => {
                if (!window.confirm(`Disconnect ${a.email}? This deletes that account's stored data.`)) return;
                const r = accountsApi.disconnect(a.id);
                if (r) setReceipt(r.summary);
              }}
            />
          ))}
          <button type="button" className="auth-btn" onClick={() => accountsApi.addAnother("google")}>
            Add Google account
          </button>
          <button type="button" className="auth-btn" onClick={() => accountsApi.addAnother("microsoft")}>
            Add Microsoft account
          </button>
          <button type="button" className="auth-btn" onClick={() => onOpenOnboarding?.()}>
            Open onboarding wizard
          </button>
          {receipt && <p className="empty-hint">{receipt}</p>}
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
              : (chief.user?.displayName ?? "Athlete")}
          </strong>{" "}
          · <code>{chief.uid}</code> ({chief.authMode})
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
