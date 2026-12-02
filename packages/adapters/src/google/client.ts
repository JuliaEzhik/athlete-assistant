/**
 * Thin Google REST client. Tokens come from a secretRef resolver — never from Firestore.
 * Injected in tests so we don't hit the network.
 */

export class GoogleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export type GoogleTokenProvider = () => Promise<string>;

export interface GoogleRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

export interface GoogleApiClient {
  request<T>(req: GoogleRequest): Promise<T>;
}

function buildUrl(path: string, query?: GoogleRequest["query"]): string {
  const base = path.startsWith("http") ? path : `https://www.googleapis.com${path}`;
  if (!query) return base;
  const u = new URL(base);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    u.searchParams.set(k, String(v));
  }
  return u.toString();
}

export function createGoogleApiClient(
  getAccessToken: GoogleTokenProvider,
  fetchImpl: typeof fetch = fetch,
): GoogleApiClient {
  return {
    async request<T>(req: GoogleRequest): Promise<T> {
      const token = await getAccessToken();
      const res = await fetchImpl(buildUrl(req.path, req.query), {
        method: req.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new GoogleApiError(`Google API ${res.status} ${req.path}`, res.status, text);
      }
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
    },
  };
}
