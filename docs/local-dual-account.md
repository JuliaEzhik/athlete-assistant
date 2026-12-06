# Local real Gmail + Outlook (no Blaze)

Uses the **Functions emulator** + real OAuth. Refresh tokens go to Firestore `users/{uid}/_private/{accountId}` (`OAUTH_DEV_STORE=1`) — Secret Manager / Blaze not required.

## Test mailboxes
| Provider  | Email |
|-----------|--------|
| Gmail     | `iselle.test.julia@gmail.com` |
| Outlook   | `juliazhuravleva.iselle@outlook.de` |

Sign into the PWA with a **Firebase** user (email/Google), then Connect those two mailboxes.

## 1. Create OAuth clients (free)

### Google
1. [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials → Create **OAuth client ID** → **Web application**.
2. Authorized redirect URI (exact):
   `http://localhost:5001/iselle-5339/europe-west3/oauthCallback`
3. Enable Gmail API + Google Calendar API.
4. OAuth consent screen → Testing → add test user **`iselle.test.julia@gmail.com`**.
5. Copy Client ID + Client secret into `functions/.env`.

### Microsoft
1. [Entra portal](https://entra.microsoft.com/) → App registrations → New registration.
2. Redirect URI (Web):
   `http://localhost:5001/iselle-5339/europe-west3/oauthCallback`
3. API permissions: `Mail.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `User.Read`, `offline_access` (Delegated) → Grant if needed.
4. Certificates & secrets → new client secret.
5. Copy Application (client) ID + secret into `functions/.env`.
6. Sign in at least once with **`juliazhuravleva.iselle@outlook.de`**.

## 2. Env files

```bash
cp functions/.env.example functions/.env
# fill GOOGLE_* and MICROSOFT_* client id/secret
```

Root `.env` (keep your existing `VITE_FIREBASE_*`) and add:
```bash
VITE_USE_FUNCTIONS_EMULATOR=1
VITE_FIREBASE_PROJECT_ID=iselle-5339
```

## 3. Run

```bash
# terminal 1 — Functions emulator (loads functions/.env)
npm run emu:functions

# terminal 2 — web app
npm run dev
```

Open http://localhost:5173 → Firebase sign-in → Settings / onboarding → **Connect Google** (use `iselle.test.julia@gmail.com`) → **Connect Microsoft** (`juliazhuravleva.iselle@outlook.de`) → **Sync now**.

Badge should show **Live**. Inbox/calendar should be those accounts, not Ava demo.

## Troubleshooting
| Symptom | Fix |
|---------|-----|
| `GOOGLE_OAUTH_CLIENT_ID not configured` | `functions/.env` missing or emulator not started from `functions/` / repo with that file |
| redirect_uri_mismatch | URI in Google/Entra must match `OAUTH_REDIRECT_URI` exactly (use `http://localhost:…`, not `127.0.0.1` — Microsoft rejects `127.0.0.1`) |
| Connect falls back to fake emails | Ensure `VITE_USE_FUNCTIONS_EMULATOR=1` and restart Vite |
| Callable network error | Emulator on port 5001; check `npm run emu:functions` is running |
