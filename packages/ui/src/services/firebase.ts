import { initializeApp, type FirebaseApp, type FirebaseOptions } from "firebase/app";
import {
  initializeAppCheck,
  type AppCheck,
  type ReCaptchaEnterpriseProvider,
} from "firebase/app-check";
import { getAuth, type Auth } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";
import { getRemoteConfig, type RemoteConfig } from "firebase/remote-config";

export type Platform = "web";

export interface Services {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  remoteConfig: RemoteConfig;
  appCheck?: AppCheck;
  platform: Platform;
}

export interface InitOptions {
  platform: Platform;
  firebaseConfig: FirebaseOptions;
  appCheckProvider?: ReCaptchaEnterpriseProvider;
  appCheckDebugToken?: string;
}

declare global {
  // Firebase App Check debug token (dev only).
  // eslint-disable-next-line no-var
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

export function initFirebase(opts: InitOptions): Services {
  const app = initializeApp(opts.firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const remoteConfig = getRemoteConfig(app);
  remoteConfig.settings.minimumFetchIntervalMillis = 60_000;

  let appCheck: AppCheck | undefined;
  if (opts.appCheckDebugToken) {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = opts.appCheckDebugToken;
  }
  if (opts.appCheckProvider) {
    appCheck = initializeAppCheck(app, {
      provider: opts.appCheckProvider,
      isTokenAutoRefreshEnabled: true,
    });
  }

  return { app, auth, db, remoteConfig, appCheck, platform: opts.platform };
}
