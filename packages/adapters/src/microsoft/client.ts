/**
 * Microsoft Graph REST client. Tokens from secretRef resolver — never Firestore.
 */

export class GraphApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = "GraphApiError";
  }
}

export type GraphTokenProvider = () => Promise<string>;

export interface GraphRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Absolute URL or path under https://graph.microsoft.com/v1.0 */
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface GraphApiClient {
  request<T>(req: GraphRequest): Promise<T>;
}

function buildUrl(path: string, query?: GraphRequest["query"]): string {
  const base = path.startsWith("http") ? path : `https://graph.microsoft.com/v1.0${path}`;
  if (!query) return base;
  const u = new URL(base);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    u.searchParams.set(k, String(v));
  }
  return u.toString();
}

export function createGraphApiClient(
  getAccessToken: GraphTokenProvider,
  fetchImpl: typeof fetch = fetch,
): GraphApiClient {
  return {
    async request<T>(req: GraphRequest): Promise<T> {
      const token = await getAccessToken();
      const res = await fetchImpl(buildUrl(req.path, req.query), {
        method: req.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Prefer: 'outlook.timezone="UTC"',
          ...(req.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...req.headers,
        },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new GraphApiError(`Graph API ${res.status} ${req.path}`, res.status, text);
      }
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
    },
  };
}
