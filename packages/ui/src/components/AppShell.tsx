import { APP_TABS, type TabId } from "@chief/core";
import { useEffect, useState } from "react";
import { useAccounts } from "../state/AccountsProvider.tsx";
import { useAsk } from "../state/AskContext.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { useMockData } from "../state/MockDataProvider.tsx";
import { OnboardingView } from "./accounts/OnboardingView.tsx";
import {
  AssistantView,
  CalendarView,
  InboxView,
  SettingsView,
  TodayView,
  WaitingView,
} from "./TabViews.tsx";

const TAB_ICONS: Record<TabId, string> = {
  today: "◎",
  inbox: "▣",
  assistant: "✦",
  calendar: "▦",
  waiting: "◔",
};

export function AppShell() {
  const chief = useChief();
  const accountsApi = useAccounts();
  const data = useMockData();
  const { screen, setScreen, contextRef, seedPrompt, askEmail, clearAsk } = useAsk();
  const [forceOnboarding, setForceOnboarding] = useState(false);

  // If mail is already connected, never force the connect wizard again.
  useEffect(() => {
    if (!accountsApi.accountsReady) return;
    if (accountsApi.accounts.length > 0 && !chief.settings.onboardingComplete) {
      chief.setOnboardingComplete(true);
    }
  }, [
    accountsApi.accountsReady,
    accountsApi.accounts.length,
    chief.settings.onboardingComplete,
    chief.setOnboardingComplete,
  ]);

  const showOnboarding =
    forceOnboarding ||
    (accountsApi.accountsReady &&
      !chief.settings.onboardingComplete &&
      accountsApi.accounts.length === 0);

  if (!accountsApi.accountsReady && !forceOnboarding) {
    return <div className="chief-loading">Loading…</div>;
  }

  if (showOnboarding) {
    return (
      <div className="chief-app">
        <OnboardingView
          onDone={() => {
            chief.setOnboardingComplete(true);
            setForceOnboarding(false);
            setScreen("today");
          }}
        />
      </div>
    );
  }

  const activeTab: TabId | null = screen === "settings" ? null : screen;
  const signedInFirstName =
    chief.demoProfile?.firstName?.trim() ||
    chief.user?.displayName?.trim().split(/\s+/)[0] ||
    chief.user?.email?.trim().split("@")[0] ||
    "Athlete";

  return (
    <div className={`chief-app${screen === "assistant" ? " is-assistant-screen" : ""}`}>
      <header className="chief-top">
        <div className="chief-brand">
          <strong>Chief</strong>
          <span>AI chief of staff</span>
        </div>
        <div className="chief-top-actions">
          {data.live ? (
            <span className="demo-badge" title="Live Google / Microsoft data">
              Live
            </span>
          ) : (
            <span className="demo-badge" title="Temporary seed data">
              Demo data
            </span>
          )}
          <button
            type="button"
            className={`chief-profile${screen === "settings" ? " is-active" : ""}`}
            aria-label="Open settings"
            aria-pressed={screen === "settings"}
            title="Settings"
            onClick={() => setScreen("settings")}
          >
            <span aria-hidden="true">{signedInFirstName.charAt(0).toUpperCase()}</span>
          </button>
        </div>
      </header>
      {accountsApi.lastSyncError && (
        <div className="auth-banner" role="alert">
          <span>Connect/sync: {accountsApi.lastSyncError}</span>
        </div>
      )}

      <main className="chief-main">
        {screen === "today" && <TodayView />}
        {screen === "inbox" && <InboxView />}
        {/* Keep Iselle mounted so chat + draft survive tab switches */}
        <div
          className={screen === "assistant" ? "chief-keep is-visible" : "chief-keep"}
          aria-hidden={screen !== "assistant"}
        >
          <AssistantView
            contextRef={contextRef}
            seedPrompt={seedPrompt}
            askEmail={askEmail}
            onClearContext={clearAsk}
          />
        </div>
        {screen === "calendar" && <CalendarView />}
        {screen === "waiting" && <WaitingView />}
        {screen === "settings" && (
          <SettingsView onOpenOnboarding={() => setForceOnboarding(true)} />
        )}
      </main>

      <nav className="chief-tabs" role="tablist" aria-label="Main">
        {APP_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            data-tone={t.id}
            className={`chief-tab${activeTab === t.id ? " is-active" : ""}`}
            onClick={() => setScreen(t.id)}
          >
            <span className="chief-tab-icon" aria-hidden="true">
              {TAB_ICONS[t.id]}
            </span>
            <span className="chief-tab-label">{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
