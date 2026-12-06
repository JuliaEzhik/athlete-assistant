import "@fontsource/permanent-marker/400.css";

export { AppShell } from "./components/AppShell.tsx";
export { AuthGate } from "./components/auth/AuthGate.tsx";
export { SignInView } from "./components/auth/SignInView.tsx";
export { MfaEnrollView } from "./components/auth/MfaEnrollView.tsx";
export { SessionLockOverlay } from "./components/auth/SessionLockOverlay.tsx";
export {
  TodayView,
  InboxView,
  AssistantView,
  CalendarView,
  WaitingView,
  SettingsView,
} from "./components/TabViews.tsx";
export { MessageCard } from "./components/MessageCard.tsx";
export { Toast } from "./components/Toast.tsx";
export { MeetingBriefPanel } from "./components/MeetingBriefPanel.tsx";
export { ActionCardView } from "./components/ActionCardView.tsx";
export { EventRow } from "./components/EventRow.tsx";
export { UnifiedCalendar } from "./components/calendar/UnifiedCalendar.tsx";
export { EventBottomSheet } from "./components/calendar/EventBottomSheet.tsx";
export { initFirebase, type InitOptions, type Platform, type Services } from "./services/firebase.ts";
export {
  LocalInboxStore,
  getLocalInboxStore,
  resetLocalInboxStore,
} from "./services/localStore.ts";
export type { AuthMode } from "./state/ChiefProvider.tsx";
export { ChiefProvider, useChief, type ChiefContext } from "./state/ChiefProvider.tsx";
export { MockDataProvider, useMockData, type MockDataApi } from "./state/MockDataProvider.tsx";
export { LiveDataProvider } from "./state/LiveDataProvider.tsx";
export { AskProvider, useAsk } from "./state/AskContext.tsx";
export { ChatProvider, useChat, type ChatSession, type ChatTurn } from "./state/ChatProvider.tsx";
export { IntentLlmProvider, useIntentLlm } from "./state/IntentLlmContext.tsx";
export { createFirebaseIntentLlm } from "./services/firebaseAiIntentLlm.ts";
export { AccountsProvider, useAccounts } from "./state/AccountsProvider.tsx";
export { OnboardingView } from "./components/accounts/OnboardingView.tsx";
export { AccountCard } from "./components/accounts/AccountCard.tsx";
export { AssistantChat } from "./components/AssistantChat.tsx";
export { IselleMascot, ISELLE_MASCOT_INPUTS, ISELLE_MASCOT_SRC } from "./components/IselleMascot.tsx";
export { TEMP_MOCK_SOURCE, getTempMockDataset } from "./mock/TEMP_mockSource.ts";
export {
  callStartOAuth,
  callSyncAccounts,
  callDisconnectAccount,
  callExecuteAction,
} from "./services/callables.ts";
