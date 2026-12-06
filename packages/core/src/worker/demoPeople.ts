/** Demo contacts for find_contact / turn context (users/{uid}/people shape). */

import type { PersonDoc } from "../model.ts";
import { DEFAULT_ATHLETE_PROFILE } from "./profile.ts";

export const DEMO_PEOPLE: PersonDoc[] = [
  {
    names: ["Anna", "Anna Schmidt"],
    emails: ["anna@clinic.example"],
    role: "physio",
    org: "Clinic Nord",
    formality: "du",
    facts: [
      {
        text: "Prefers afternoon slots after training",
        sourceMessageIds: [],
        confidence: 0.8,
        createdAt: "2026-11-01T10:00:00.000Z",
      },
    ],
    lastContactAt: "2026-12-01T14:00:00.000Z",
  },
  {
    names: [DEFAULT_ATHLETE_PROFILE.managerName, "Markus", "Markus Weber"],
    emails: [DEFAULT_ATHLETE_PROFILE.managerEmail],
    role: "manager",
    org: "Weber Mgmt",
    formality: "sie",
    facts: [],
    lastContactAt: "2026-12-02T09:00:00.000Z",
  },
  {
    names: ["Tom Berger", "Tom", "T. Berger", "Berger", "ApexWear"],
    emails: ["t.berger@apexwear.example"],
    role: "sponsor contact",
    org: "ApexWear",
    formality: "sie",
    facts: [],
    lastContactAt: "2026-12-02T16:00:00.000Z",
  },
  {
    names: ["Nike", "Nike Camp"],
    emails: ["camp@nike.example"],
    role: "sponsor",
    org: "Nike",
    formality: "sie",
    facts: [],
  },
  {
    names: ["Pia", "Pia Hofmann"],
    emails: ["pia.hofmann@physio-muc.example"],
    role: "physio",
    org: "Physio MUC",
    formality: "du",
    facts: [],
    lastContactAt: "2026-12-01T11:00:00.000Z",
  },
];

/** Match people by name / email / org substring. */
export function findPeople(
  people: PersonDoc[],
  query: string,
  limit = 5,
): PersonDoc[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored = people
    .map((p) => {
      const blob = [...p.names, ...p.emails, p.org ?? "", p.role ?? ""].join(" ").toLowerCase();
      let score = 0;
      if (p.names.some((n) => n.toLowerCase() === q)) score += 10;
      else if (p.names.some((n) => n.toLowerCase().includes(q) || q.includes(n.toLowerCase())))
        score += 6;
      if (p.emails.some((e) => e.toLowerCase().includes(q))) score += 5;
      if (p.org?.toLowerCase().includes(q)) score += 3;
      if (blob.includes(q)) score += 1;
      return { p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.p);
}
