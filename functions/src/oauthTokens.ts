/**
 * OAuth authorize URL + code exchange + access-token refresh for Google & Microsoft.
 */
import {
  GOOGLE_SCOPES,
  MICROSOFT_SCOPES,
  type OAuthProvider,
  appOrigin,
  googleClientId,
  googleClientSecret,
  microsoftClientId,
  microsoftClientSecret,
  oauthRedirectUri,
} from "./config.ts";
import {
  readOAuthSecret,
  updateOAuthSecret,
  type StoredOAuthSecret,
} from "./secrets.ts";

/** Personal Microsoft accounts (Outlook.com / .de). Matches Azure userAudience = Consumers. */
const MS_OAUTH_BASE = "https://login.microsoftonline.com/consumers/oauth2/v2.0";

export function buildAuthorizeUrl(input: {
  provider: OAuthProvider;
  state: string;
  codeChallenge: string;
}): string {
  const redirect = oauthRedirectUri();
  if (input.provider === "google") {
    const q = new URLSearchParams({
      client_id: googleClientId(),
      redirect_uri: redirect,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
  }
  const q = new URLSearchParams({
    client_id: microsoftClientId(),
    redirect_uri: redirect,
    response_type: "code",
    response_mode: "query",
    scope: MICROSOFT_SCOPES.join(" "),
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${MS_OAUTH_BASE}/authorize?${q.toString()}`;
}

export type TokenExchangeResult = {
  refreshToken: string;
  accessToken: string;
  expiresIn: number;
  scope?: string;
  tokenType?: string;
  email?: string;
  idToken?: string;
};

async function fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = String(body.error_description ?? body.error ?? res.statusText);
    throw new Error(`OAuth token error (${res.status}): ${err}`);
  }
  return body;
}

function emailFromIdToken(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined;
  try {
    const payload = idToken.split(".")[1];
    if (!payload) return undefined;
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      email?: string;
      preferred_username?: string;
    };
    return json.email ?? json.preferred_username;
  } catch {
    return undefined;
  }
}

export async function exchangeAuthorizationCode(input: {
  provider: OAuthProvider;
  code: string;
  codeVerifier: string;
}): Promise<TokenExchangeResult> {
  const redirect = oauthRedirectUri();
  if (input.provider === "google") {
    const body = await fetchJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: input.code,
        client_id: googleClientId(),
        client_secret: googleClientSecret(),
        redirect_uri: redirect,
        grant_type: "authorization_code",
        code_verifier: input.codeVerifier,
      }).toString(),
    });
    const accessToken = String(body.access_token ?? "");
    const refreshToken = String(body.refresh_token ?? "");
    if (!accessToken || !refreshToken) {
      throw new Error("Google token response missing access_token or refresh_token");
    }
    const idToken = body.id_token ? String(body.id_token) : undefined;
    let email = emailFromIdToken(idToken);
    if (!email) {
      const profile = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (profile.ok) {
        const u = (await profile.json()) as { email?: string };
        email = u.email;
      }
    }
    return {
      accessToken,
      refreshToken,
      expiresIn: Number(body.expires_in ?? 3600),
      scope: body.scope ? String(body.scope) : undefined,
      tokenType: body.token_type ? String(body.token_type) : undefined,
      email,
      idToken,
    };
  }

  const body = await fetchJson(`${MS_OAUTH_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: input.code,
      client_id: microsoftClientId(),
      client_secret: microsoftClientSecret(),
      redirect_uri: redirect,
      grant_type: "authorization_code",
      code_verifier: input.codeVerifier,
      scope: MICROSOFT_SCOPES.join(" "),
    }).toString(),
  });
  const accessToken = String(body.access_token ?? "");
  const refreshToken = String(body.refresh_token ?? "");
  if (!accessToken || !refreshToken) {
    throw new Error("Microsoft token response missing access_token or refresh_token");
  }
  const idToken = body.id_token ? String(body.id_token) : undefined;
  let email = emailFromIdToken(idToken);
  if (!email) {
    const me = await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (me.ok) {
      const u = (await me.json()) as { mail?: string; userPrincipalName?: string };
      email = u.mail ?? u.userPrincipalName;
    }
  }
  return {
    accessToken,
    refreshToken,
    expiresIn: Number(body.expires_in ?? 3600),
    scope: body.scope ? String(body.scope) : undefined,
    tokenType: body.token_type ? String(body.token_type) : undefined,
    email,
    idToken,
  };
}

export async function refreshAccessToken(
  provider: OAuthProvider,
  refreshToken: string,
): Promise<{ accessToken: string; expiresIn: number; refreshToken?: string; scope?: string }> {
  if (provider === "google") {
    const body = await fetchJson("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: googleClientId(),
        client_secret: googleClientSecret(),
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });
    return {
      accessToken: String(body.access_token ?? ""),
      expiresIn: Number(body.expires_in ?? 3600),
      refreshToken: body.refresh_token ? String(body.refresh_token) : undefined,
      scope: body.scope ? String(body.scope) : undefined,
    };
  }
  const body = await fetchJson(`${MS_OAUTH_BASE}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: microsoftClientId(),
      client_secret: microsoftClientSecret(),
      refresh_token: refreshToken,
      grant_type: "refresh_token",
      scope: MICROSOFT_SCOPES.join(" "),
    }).toString(),
  });
  return {
    accessToken: String(body.access_token ?? ""),
    expiresIn: Number(body.expires_in ?? 3600),
    refreshToken: body.refresh_token ? String(body.refresh_token) : undefined,
    scope: body.scope ? String(body.scope) : undefined,
  };
}

export async function resolveAccessToken(secretRef: string): Promise<string> {
  const stored = await readOAuthSecret(secretRef);
  const skewMs = 60_000;
  if (
    stored.accessToken &&
    stored.accessTokenExpiresAt &&
    stored.accessTokenExpiresAt > Date.now() + skewMs
  ) {
    return stored.accessToken;
  }
  const refreshed = await refreshAccessToken(stored.provider, stored.refreshToken);
  if (!refreshed.accessToken) throw new Error("Failed to refresh access token");
  const next: StoredOAuthSecret = {
    ...stored,
    accessToken: refreshed.accessToken,
    accessTokenExpiresAt: Date.now() + refreshed.expiresIn * 1000,
    refreshToken: refreshed.refreshToken ?? stored.refreshToken,
    scope: refreshed.scope ?? stored.scope,
  };
  await updateOAuthSecret(secretRef, next);
  return refreshed.accessToken;
}

export async function revokeProviderToken(
  provider: OAuthProvider,
  refreshToken: string,
): Promise<void> {
  try {
    if (provider === "google") {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      });
      return;
    }
    // Microsoft: revoke via logout is limited; best-effort ignore
    await fetch("https://graph.microsoft.com/v1.0/me/revokeSignInSessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshToken}` },
    }).catch(() => undefined);
  } catch {
    /* best-effort */
  }
}

export { appOrigin };
