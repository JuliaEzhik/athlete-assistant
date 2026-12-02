import { userCol, userDoc } from "../paths.ts";

export {
  HACKATHON_DEMO_ACCOUNT,
  DEMO_USERS,
  SAMPLE_DEMO_PERSONAS,
  demoIdentityFromPersona,
  demoUidFromEmail,
  displayNameFromEmail,
  buildDemoIdentityFromEmail,
  buildDemoIdentityFromProfile,
  isHackathonDemoUid,
  isDemoUid,
  type DemoPersona,
  type DemoIdentity,
} from "./demoIdentity.ts";

export {
  assertPasswordPolicy,
  buildCredentialRecord,
  createSalt,
  hashPassword,
  verifyPassword,
  type DemoCredentialRecord,
} from "./demoCredentials.ts";

/** True when path is under users/{uid}/ and matches the caller. */
export function pathBelongsToUid(path: string, uid: string): boolean {
  const prefix = `users/${uid}`;
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Build paths a rules test would assert are denied across users. */
export function crossUserPaths(attackerUid: string, victimUid: string): string[] {
  return [
    userCol(victimUid, "messages"),
    userDoc(victimUid, "messages", "m1"),
    userCol(victimUid, "accounts"),
    userDoc(victimUid, "accounts", "acc1"),
    userDoc(victimUid, "settings", "default"),
    userCol(victimUid, "securityLog"),
    userDoc(victimUid, "securityLog", "evt1"),
    userCol(victimUid, "delegates"),
  ].filter((p) => !pathBelongsToUid(p, attackerUid));
}
