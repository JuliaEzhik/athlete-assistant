/**
 * Demo identity helpers.
 *
 * Product: multi-tenant under users/{uid}/… — each athlete connects their own mail.
 * Pitch: one canned demo athlete (Ava). Anyone else can still sign in with email
 * (Firebase Auth, or offline email + password → stable isolated demo uid).
 */

import { DEMO_UIDS } from "../model.ts";

export interface DemoPersona {
  uid: string;
  label: string;
  email: string;
  firstName: string;
  lastName: string;
  seed?: "athlete" | "manager_sandbox";
}

/** Pitch-only demo athlete. */
export const HACKATHON_DEMO_ACCOUNT: DemoPersona = {
  uid: DEMO_UIDS.ava,
  label: "Ava Lindgren",
  email: "ava@lindgren-sport.example",
  firstName: "Ava",
  lastName: "Lindgren",
  seed: "athlete",
};

/** @deprecated Prefer HACKATHON_DEMO_ACCOUNT. */
export const DEMO_USERS: DemoPersona[] = [HACKATHON_DEMO_ACCOUNT];

/** @deprecated Alias of DEMO_USERS. */
export const SAMPLE_DEMO_PERSONAS = DEMO_USERS;

export interface DemoIdentity {
  uid: string;
  displayName: string;
  firstName: string;
  lastName: string;
  email: string;
  createdAt: string;
}

export function demoIdentityFromPersona(persona: DemoPersona = HACKATHON_DEMO_ACCOUNT): DemoIdentity {
  return {
    uid: persona.uid,
    displayName: persona.label,
    firstName: persona.firstName,
    lastName: persona.lastName,
    email: persona.email,
    createdAt: new Date(0).toISOString(),
  };
}

/** Stable demo uid from email so the same address always gets the same isolated tree. */
export function demoUidFromEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  const local =
    normalized
      .split("@")[0]
      ?.replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 20) || "athlete";
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return `demo_mail_${local}_${hash.toString(36)}`;
}

export function displayNameFromEmail(email: string): string {
  const local = email.trim().split("@")[0] ?? "Athlete";
  const cleaned = local.replace(/[._+-]+/g, " ").trim();
  if (!cleaned) return "Athlete";
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

function splitDisplayName(displayName: string): { firstName: string; lastName: string } {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "Athlete", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

export function buildDemoIdentityFromEmail(
  email: string,
  displayName?: string,
): DemoIdentity {
  const normalized = email.trim().toLowerCase();
  const uid = demoUidFromEmail(normalized);
  const name = displayName?.trim() || displayNameFromEmail(normalized);
  const { firstName, lastName } = splitDisplayName(name);
  return {
    uid,
    displayName: name,
    firstName,
    lastName,
    email: normalized,
    createdAt: new Date().toISOString(),
  };
}

export function buildDemoIdentityFromProfile(input: {
  firstName: string;
  lastName: string;
  email: string;
}): DemoIdentity {
  const first = input.firstName.trim();
  const last = input.lastName.trim();
  const displayName = [first, last].filter(Boolean).join(" ") || displayNameFromEmail(input.email);
  const base = buildDemoIdentityFromEmail(input.email, displayName);
  return {
    ...base,
    firstName: first || base.firstName,
    lastName: last,
    displayName,
  };
}

export function isHackathonDemoUid(uid: string): boolean {
  return uid === HACKATHON_DEMO_ACCOUNT.uid;
}

export function isDemoUid(uid: string): boolean {
  return uid.startsWith("demo_");
}
