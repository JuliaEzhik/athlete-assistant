import { ExodeUICanvas } from "exodeui";

/** Same-origin Bolt asset (Exode CDN CORS is locked to their app). */
export const ISELLE_MASCOT_SRC = "/mascots/3d/files/bolt.bexode";

/** Iselle look — Bolt the Robot with Athlete Assistant colours. */
export const ISELLE_MASCOT_INPUTS = {
  hat: 0,
  earType: 8,
  glasses: 0,
  neck: 8,
  outfit: 3,
  item: 1,
  material: 1,
  main: "#DCE4EE",
  second: "#FFFFFF",
  accent: "#eb8465",
  cloth: "#26324A",
  headSize: 100,
  chubby: 100,
  fluff: 100,
  spots: false,
  stripes: false,
  cheeks: false,
} as const;

/** Official Exode 3D mascot for Iselle (mirrors Soarli’s assistant mascot placement). */
export function IselleMascot({
  size = 200,
  className = "iselle-mascot",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <div className={className} style={{ width: size, height: size }} aria-hidden="true">
      <ExodeUICanvas
        src={ISELLE_MASCOT_SRC}
        inputs={{ ...ISELLE_MASCOT_INPUTS }}
        autoPlay
        fit="Contain"
        alignment="Center"
        onTrigger={(name) => {
          if (import.meta.env.DEV) console.log("[iselle-mascot]", name);
        }}
      />
    </div>
  );
}
