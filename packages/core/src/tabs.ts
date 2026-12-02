/** Bottom tabs (Settings lives behind the profile icon, not here). */
export type TabId = "today" | "inbox" | "assistant" | "calendar" | "waiting";

/** Any full-screen the shell can show, including Settings. */
export type ScreenId = TabId | "settings";

export const APP_TABS: { id: TabId; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "inbox", label: "Inbox" },
  { id: "assistant", label: "Iselle" },
  { id: "calendar", label: "Calendar" },
  { id: "waiting", label: "Waiting" },
];
