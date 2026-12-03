import type { OrchestratorResult } from "../agents/types.ts";

export interface AgentLogEntry {
  id: string;
  at: string;
  uid?: string;
  toolUsed?: string | null;
  viaAgent?: string;
  specialists?: string[];
  routeSource?: string;
  latencyTotalMs: number;
  steps: OrchestratorResult["routeTrace"];
  ok: boolean;
}

const MAX_LOGS = 40;
const logsByUid = new Map<string, AgentLogEntry[]>();
const globalLogs: AgentLogEntry[] = [];
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export function appendAgentLog(uid: string | undefined, result: OrchestratorResult): AgentLogEntry {
  const steps = result.routeTrace ?? [];
  const entry: AgentLogEntry = {
    id: `alog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    uid,
    toolUsed: result.toolUsed,
    viaAgent: result.viaAgent,
    specialists: result.specialists,
    routeSource: result.routeSource,
    latencyTotalMs: steps.reduce((n, s) => n + (s.latencyMs ?? 0), 0),
    steps,
    ok: steps.every((s) => s.ok !== false),
  };
  const key = uid ?? "_local";
  const list = logsByUid.get(key) ?? [];
  list.unshift(entry);
  logsByUid.set(key, list.slice(0, MAX_LOGS));
  globalLogs.unshift(entry);
  if (globalLogs.length > MAX_LOGS) globalLogs.length = MAX_LOGS;
  notify();
  return entry;
}

export function getAgentLogs(uid?: string): AgentLogEntry[] {
  if (uid) return [...(logsByUid.get(uid) ?? [])];
  return [...globalLogs];
}

export function clearAgentLogs(uid?: string): void {
  if (uid) logsByUid.set(uid, []);
  else {
    globalLogs.length = 0;
    logsByUid.clear();
  }
  notify();
}

export function onAgentLogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
