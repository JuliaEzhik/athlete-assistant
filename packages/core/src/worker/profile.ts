/** Injected into every worker run (spec §7.1). */

/** Display name for the in-app assistant persona. */
export const ASSISTANT_NAME = "Iselle";

export interface AthleteProfile {
  name: string;
  sport: string;
  goals: string[];
  languages: string[];
  managerEmail: string;
  managerName: string;
  federationDomains: string[];
  sponsorDomains: string[];
  mediaDomains: string[];
  tone: string;
  /** Assistant persona name (default Iselle). */
  assistantName?: string;
  /** Connected mailbox addresses (self — omit from “with …” guest lists). */
  emails?: string[];
}

export const DEFAULT_ATHLETE_PROFILE: AthleteProfile = {
  name: "Ava Lindgren",
  sport: "rowing",
  goals: ["Olympic qualification", "protect training/rest blocks", "sponsor delivery without chaos"],
  languages: ["en", "de"],
  managerEmail: "markus@weber-mgmt.example",
  managerName: "Markus Weber",
  federationDomains: ["federation", "federation-sport", "olympia", "anti-doping"],
  sponsorDomains: ["apexwear", "hydrofuel", "nordicpaddle", "mucbank", "nike", "sponsor"],
  mediaDomains: ["mediahaus", "sportsdesk", "press", "interview", "podcast"],
  tone: "direct, warm, short replies; manager handles contracts",
  assistantName: ASSISTANT_NAME,
};
