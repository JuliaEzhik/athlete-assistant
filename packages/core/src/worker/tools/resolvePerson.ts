/**
 * Shared people resolver: DEMO_PEOPLE + aliases → mail senders → event attendees.
 * Matches first / last / initial+last (T. Berger ↔ Tom Berger ↔ Tom) and possessives.
 */

import type { PersonDoc } from "../../model.ts";
import { HACKATHON_DEMO_ACCOUNT } from "../../security/demoIdentity.ts";
import type { AssistantContext } from "../assistantTypes.ts";
import { DEMO_PEOPLE } from "../demoPeople.ts";
import { DEFAULT_ATHLETE_PROFILE } from "../profile.ts";

/** Athlete's own addresses — never invite/mail "to self" as a with/to candidate. */
function selfEmails(ctx: AssistantContext): Set<string> {
  const out = new Set<string>();
  out.add(HACKATHON_DEMO_ACCOUNT.email.toLowerCase());
  out.add("ava@lindgren-sport.example");
  out.add("ava@example.com");
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;
  for (const e of [profile.managerEmail]) {
    /* manager is not self */
  }
  for (const m of ctx.messages ?? []) {
    for (const addr of m.to ?? []) {
      if (/ava@|lindgren-sport/i.test(addr)) out.add(addr.toLowerCase().replace(/^.*</, "").replace(/>.*$/, "").trim());
    }
  }
  return out;
}

function isSelfEmail(email: string, self: Set<string>): boolean {
  const e = email.toLowerCase();
  if (self.has(e)) return true;
  if (/@ava\b|athlete@|self@/i.test(e)) return true;
  if (/^ava@/i.test(e)) return true;
  return false;
}

export type ResolvedPerson = {
  email: string;
  name: string;
  displayName: string;
};

export type ResolvePersonResult =
  | ResolvedPerson
  | { candidates: ResolvedPerson[] }
  | null;

type NameParts = {
  first?: string;
  last?: string;
  initial?: string;
  raw: string;
};

function firstName(full: string): string {
  const part = full.trim().split(/\s+/)[0] ?? full;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function displayNameFromLocal(email: string, fallback: string): string {
  const local = (email.split("@")[0] ?? fallback).replace(/[._]+/g, " ").trim();
  const parts = local.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(" ");
  }
  const one = parts[0] ?? fallback;
  if (one.length <= 1) return firstName(fallback);
  return firstName(one);
}

/** Strip EN/DE possessives: Pia's → Pia, Pias → Pia, Markus' → Markus. */
export function stripPossessive(raw: string): string {
  const t = raw.trim();
  // Apostrophe possessives first
  if (/[''′]s$/i.test(t) || /[''′]$/i.test(t)) {
    return t.replace(/[''′]s$/i, "").replace(/[''′]$/i, "").trim();
  }
  // Keep real names ending in -us/-os/-is (Markus, Klaus, Doris) and longer -as (Thomas)
  if (/us$|os$|is$/i.test(t)) return t;
  if (/as$/i.test(t) && t.length > 4) return t;
  // Bare trailing s for vowel-final given names (Pias → Pia, Annas → Anna)
  const bare = t.match(/^([A-Za-zÄÖÜäöü][a-zäöüß]{2,})s$/i);
  if (bare && /[aeioäöüy]$/i.test(bare[1]!)) {
    return bare[1]!;
  }
  return t;
}

function parseNameParts(raw: string): NameParts {
  const cleaned = stripPossessive(raw)
    .replace(/\s+/g, " ")
    .trim();
  const lower = cleaned.toLowerCase();
  // Initial + last: "T. Berger" / "T Berger" / "J.Seidel"
  const initLast = cleaned.match(
    /^([A-Za-zÄÖÜäöü])\.?\s+([A-Za-zÄÖÜäöü][\wäöüß\-]+)$/,
  );
  if (initLast) {
    return {
      initial: initLast[1]!.toLowerCase(),
      last: initLast[2]!.toLowerCase(),
      raw: lower,
    };
  }
  const bits = cleaned.split(/\s+/).filter(Boolean);
  if (bits.length >= 2) {
    return {
      first: bits[0]!.toLowerCase(),
      last: bits[bits.length - 1]!.toLowerCase(),
      initial: bits[0]!.charAt(0).toLowerCase(),
      raw: lower,
    };
  }
  if (bits.length === 1) {
    const tok = bits[0]!.toLowerCase();
    // Single initial "T." 
    if (/^[a-zäöü]\.?$/i.test(tok)) {
      return { initial: tok.replace(/\./g, ""), raw: lower };
    }
    return { first: tok, raw: lower };
  }
  return { raw: lower };
}

function personLabel(p: PersonDoc): string {
  // Prefer a non-initial full name when available
  const full = p.names.find((n) => !/^[A-ZÄÖÜ]\.\s/.test(n) && /\s/.test(n));
  const first = p.names.find((n) => !/^[A-ZÄÖÜ]\.\s/.test(n) && !/\s/.test(n) && n.length > 2);
  return full ?? first ?? p.names[0] ?? p.emails[0] ?? "Unknown";
}

function toResolved(email: string, name: string): ResolvedPerson {
  const display = firstName(name);
  return { email, name, displayName: display };
}

function emailLocalMatches(email: string, query: string): boolean {
  const lower = query.toLowerCase().trim();
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const parts = local.split(/[._+-]+/).filter(Boolean);
  const spaced = parts.join(" ");
  if (!lower) return false;
  // Exact local / part match — never substring ("pia" must not hit "family")
  if (local === lower || spaced === lower) return true;
  if (parts.some((p) => p === lower)) return true;
  const tokens = lower.split(/\s+/).filter((tok) => tok.length > 1);
  return tokens.length > 0 && tokens.every((tok) => parts.includes(tok) || local === tok);
}

/** Score how well a PersonDoc matches the query parts. */
function scorePerson(p: PersonDoc, q: NameParts): number {
  let best = 0;
  for (const n of p.names) {
    const np = parseNameParts(n);
    let s = 0;
    if (q.raw && np.raw === q.raw) s += 20;
    if (q.last && np.last && q.last === np.last) {
      s += 10;
      if (q.first && np.first && q.first === np.first) s += 10;
      else if (q.first && np.initial && q.first.charAt(0) === np.initial) s += 8;
      else if (q.initial && np.first && np.first.charAt(0) === q.initial) s += 8;
      else if (q.initial && np.initial && q.initial === np.initial) s += 8;
      else if (q.first && !np.first && np.initial && q.first.charAt(0) === np.initial) s += 7;
      else if (!q.first && !q.initial && q.last) s += 2; // last-name-only
    }
    // Bare first name vs contact first or initial form
    if (q.first && !q.last) {
      if (np.first && q.first === np.first) s += 12;
      else if (np.initial && !np.first && q.first.charAt(0) === np.initial && np.last) {
        // "Tom" ↔ "T. Berger"
        s += 6;
      } else if (np.raw.includes(q.first)) s += 4;
    }
    if (q.initial && q.last && np.last === q.last) {
      if (np.initial === q.initial) s += 14;
      if (np.first && np.first.charAt(0) === q.initial) s += 14;
    }
    best = Math.max(best, s);
  }
  for (const e of p.emails) {
    if (emailLocalMatches(e, q.raw)) best = Math.max(best, 8);
    // t.berger ↔ Tom Berger / Tom
    const local = (e.split("@")[0] ?? "").toLowerCase();
    const localParts = local.split(/[._-]/).filter(Boolean);
    if (q.last && localParts.some((p) => p === q.last)) {
      best = Math.max(best, 7);
      if (q.first && localParts[0]?.charAt(0) === q.first.charAt(0)) {
        best = Math.max(best, 9);
      }
      if (q.initial && localParts[0]?.charAt(0) === q.initial) {
        best = Math.max(best, 9);
      }
    }
    if (q.first && !q.last && localParts[0]?.charAt(0) === q.first.charAt(0) && localParts.length >= 2) {
      best = Math.max(best, 5);
    }
  }
  if (p.org && q.raw && p.org.toLowerCase().includes(q.raw)) best = Math.max(best, 3);
  return best;
}

function pushUnique(
  out: ResolvedPerson[],
  seen: Set<string>,
  email: string | undefined,
  name: string,
): void {
  if (!email) return;
  const key = email.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  out.push(toResolved(email, name));
}

/**
 * Resolve a person name against contacts, mail senders, and event attendees.
 * - 1 hit → `{ email, name, displayName }`
 * - 2+ hits → `{ candidates }`
 * - 0 → `null`
 */
export function resolvePerson(
  name: string,
  ctx: AssistantContext,
): ResolvePersonResult {
  const raw = name?.trim();
  if (!raw) return null;

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
    return toResolved(raw, displayNameFromLocal(raw, raw));
  }

  const cleaned = stripPossessive(raw);
  const lower = cleaned.toLowerCase();
  const q = parseNameParts(cleaned);
  const profile = ctx.profile ?? DEFAULT_ATHLETE_PROFILE;

  if (
    /\b(my )?manager\b|\bmein(?:en|em|e)?\s+(manager|chef)\b|\bmarkus\b/i.test(lower) ||
    lower === "manager" ||
    lower === "chef"
  ) {
    return toResolved(profile.managerEmail, profile.managerName);
  }

  // Never treat the athlete as the person named in "with X" / "to X"
  if (/^(me|myself|ich|mir|mich|ava|lindgren)$/i.test(lower)) {
    return null;
  }

  const self = selfEmails(ctx);
  const people: PersonDoc[] = ctx.people?.length ? ctx.people : DEMO_PEOPLE;
  const scored = people
    .map((p) => ({ p, score: scorePerson(p, q) }))
    .filter((x) => x.score >= 5)
    .sort((a, b) => b.score - a.score);

  const hits: ResolvedPerson[] = [];
  const seen = new Set<string>();
  for (const { p } of scored) {
    const email = p.emails[0];
    if (email && isSelfEmail(email, self)) continue;
    // Prefer exact first-name hits over soft initial matches when query is a first name
    pushUnique(hits, seen, email, personLabel(p));
  }

  // Mail senders (from display + local + signature first names in snippet/subject)
  for (const m of ctx.messages ?? []) {
    const from = m.from ?? "";
    const email = from.match(/[\w.+-]+@[\w.-]+/)?.[0];
    if (!email || seen.has(email.toLowerCase()) || isSelfEmail(email, self)) continue;
    const display = from.match(/^"?([^"<]+)"?\s*</)?.[1]?.trim();
    const blob = `${display ?? ""} ${from} ${m.subject ?? ""}`.toLowerCase();
    const local = (email.split("@")[0] ?? "").toLowerCase();
    let match = false;
    if (display && scorePerson({ names: [display], emails: [email], facts: [] }, q) >= 5) {
      match = true;
    } else if (emailLocalMatches(email, lower)) {
      match = true;
    } else if (display && display.toLowerCase() === lower) {
      match = true;
    } else if (
      q.first &&
      q.first.length >= 3 &&
      (display?.toLowerCase().split(/\s+/)[0] === q.first ||
        new RegExp(`(?:^|[^a-zäöü])${q.first}(?:[^a-zäöü]|$)`, "i").test(blob))
    ) {
      match = true;
    } else if (q.last && local.split(/[._-]/).some((p) => p === q.last)) {
      match = true;
      if (q.first || q.initial) {
        const init = (q.first ?? q.initial ?? "").charAt(0);
        if (local.charAt(0) !== init && !local.startsWith(`${init}.`) && !local.startsWith(`${init}_`)) {
          // last name hit but initial mismatch — still allow Seidel-only queries
          if (q.first || (q.initial && q.last)) {
            /* keep match for last-name-only; for full query require initial */
            if (q.first || q.initial) {
              const localInit = local.split(/[._-]/)[0] ?? "";
              if (localInit.length === 1 && localInit === init) match = true;
              else if (localInit.charAt(0) === init) match = true;
              else if (!q.last) match = false;
              else match = localInit.length === 1 ? localInit === init : local.includes(q.last);
            }
          }
        }
      }
    } else if (q.first && !q.last) {
      // "Jana" from signature / display; "Tom" vs t.berger
      if (display && display.toLowerCase().includes(q.first)) match = true;
      else if (local.split(/[._-]/)[0]?.charAt(0) === q.first.charAt(0) && local.includes(".")) {
        match = true;
      }
    }
    if (match) {
      const label =
        display && display.length > 1
          ? display
          : displayNameFromLocal(email, cleaned);
      pushUnique(hits, seen, email, label);
    }
  }

  // Event attendees
  for (const e of ctx.events ?? []) {
    for (const a of e.attendees ?? []) {
      const email = a.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? (/@/.test(a) ? a : undefined);
      if (!email || isSelfEmail(email, self)) continue;
      if (seen.has(email.toLowerCase())) continue;
      if (emailLocalMatches(email, lower) || a.toLowerCase().includes(lower)) {
        const titleName = (e.title ?? "")
          .split(/[—–\-|]/)
          .map((p) => p.trim())
          .find((p) => p.toLowerCase().includes(lower));
        pushUnique(hits, seen, email, titleName || displayNameFromLocal(email, cleaned));
        continue;
      }
      // Initial+last against attendee local
      if (q.last && email.toLowerCase().includes(q.last)) {
        const localInit = (email.split("@")[0] ?? "").split(/[._-]/)[0] ?? "";
        const init = q.initial ?? q.first?.charAt(0);
        if (!init || localInit.charAt(0) === init || localInit === init) {
          pushUnique(hits, seen, email, displayNameFromLocal(email, cleaned));
        }
      }
    }
    if ((e.title ?? "").toLowerCase().includes(lower)) {
      const emailHit =
        (e.attendees ?? []).find((a) => {
          const em = a.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? "";
          return em && !isSelfEmail(em, self) && emailLocalMatches(a, lower);
        }) ??
        (e.attendees ?? []).find((a) => {
          const em = a.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? "";
          return em && !isSelfEmail(em, self);
        });
      if (emailHit) {
        const email = emailHit.match(/[\w.+-]+@[\w.-]+/)?.[0] ?? emailHit;
        if (isSelfEmail(email, self)) continue;
        const titleName = (e.title ?? "")
          .split(/[—–\-|]/)
          .map((p) => p.trim())
          .find((p) => p.toLowerCase().includes(lower));
        pushUnique(hits, seen, email, titleName || displayNameFromLocal(email, cleaned));
      }
    }
  }

  // Drop any self that slipped through
  const filtered = hits.filter((h) => !isSelfEmail(h.email, self));
  if (filtered.length === 0) return null;
  if (filtered.length === 1) return filtered[0]!;
  return { candidates: filtered };
}

/** Single best hit, or null when 0 or ambiguous. */
export function resolvePersonUnique(
  name: string,
  ctx: AssistantContext,
): ResolvedPerson | null {
  const r = resolvePerson(name, ctx);
  if (!r || "candidates" in r) return null;
  return r;
}

/** Best hit preferring the top candidate when ambiguous (compose-style). */
export function resolvePersonBest(
  name: string,
  ctx: AssistantContext,
): ResolvedPerson | null {
  const r = resolvePerson(name, ctx);
  if (!r) return null;
  if ("candidates" in r) return r.candidates[0] ?? null;
  return r;
}
