import {
  AccountsProvider,
  AppShell,
  AskProvider,
  AuthGate,
  ChatProvider,
  ChiefProvider,
  IntentLlmProvider,
  initFirebase,
  MockDataProvider,
} from "@chief/ui";
import "@chief/ui/styles.css";
import { ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { firebaseConfig, hasRealFirebaseConfig } from "./config.ts";

const debugToken = import.meta.env.DEV ? import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || undefined : undefined;
const recaptchaKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_KEY;

const services = initFirebase({
  platform: "web",
  firebaseConfig,
  appCheckProvider:
    hasRealFirebaseConfig && recaptchaKey && !debugToken
      ? new ReCaptchaEnterpriseProvider(recaptchaKey)
      : undefined,
  appCheckDebugToken: hasRealFirebaseConfig ? debugToken : undefined,
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ChiefProvider services={services} requireAuth={hasRealFirebaseConfig}>
      <AuthGate hasRealFirebase={hasRealFirebaseConfig}>
        <MockDataProvider>
          <AccountsProvider>
            <AskProvider>
              <IntentLlmProvider enabled={hasRealFirebaseConfig}>
                <ChatProvider>
                  <AppShell />
                </ChatProvider>
              </IntentLlmProvider>
            </AskProvider>
          </AccountsProvider>
        </MockDataProvider>
      </AuthGate>
    </ChiefProvider>
  </StrictMode>,
);
