import { APP_TABS, type TabId } from "@chief/core";
import { useState } from "react";
import { useAsk } from "../state/AskContext.tsx";
import { useChief } from "../state/ChiefProvider.tsx";
import { TEMP_MOCK_SOURCE } from "../mock/TEMP_mockSource.ts";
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
  const { screen, setScreen, contextRef, seedPrompt, openAsk, clearAsk } = useAsk();
  const [forceOnboarding, setForceOnboarding] = useState(false);

  const showOnboarding = forceOnboarding || !chief.settings.onboardingComplete;

  if (showOnboarding) {
    return (
      <div className="chief-app">
        <OnboardingView
          onDone={() => {
            setForceOnboarding(false);
            setScreen("today");
          }}
        />
      </div>
    );
  }

  const activeTab: TabId | null = screen === "settings" ? null : screen;

  return (
    <div className="chief-app">
      <header className="chief-top">
        <div className="chief-brand">
          <strong>Chief</strong>
          <span>AI chief of staff</span>
        </div>
        <div className="chief-top-actions">
          {TEMP_MOCK_SOURCE && (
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
            <span aria-hidden="true">A</span>
          </button>
        </div>
      </header>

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
            onClearContext={clearAsk}
          />
        </div>
        {screen === "calendar" && <CalendarView />}
        {screen === "waiting" && <WaitingView />}
        {screen === "settings" && (
          <SettingsView onOpenOnboarding={() => setForceOnboarding(true)} />
        )}
      </main>

      {screen !== "assistant" && screen !== "settings" && (
        <button type="button" className="chief-ask-fab" aria-label="Ask Iselle" onClick={() => openAsk()}>
          Ask
        </button>
      )}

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
