# Demo fixtures

Synthetic data for fictional athlete **Ava Lindgren** (Olympic canoe sprint). No real athlete or partner data.

## Generate

```bash
npm run seed              # anchor all relative dates to today
npm run seed -- --fresh   # same (fresh is the default)
```

Writes `demo/fixtures/generated/`:

| File | Contents |
|---|---|
| `meta.json` | Counts, anchor date, edge-case list |
| `google.messages.json` / `microsoft.messages.json` | Normalized messages (~60–100 / ~30–50) |
| `google.events.json` / `microsoft.events.json` | Normalized events (~40 each) |
| `expectedBuckets.json` | Jury-style triage labels for accuracy measurement |
| `bodies.json` + `bodies/*.txt` | Full bodies for on-demand fetch demos |
| `ics/*.ics` | Microsoft invitation payloads |
| `tags.*.json` | Edge-case tags per id |

## Live demo injectors

```bash
npm run simulate:invite       # new MS invitation appears
npm run simulate:reschedule   # squad meeting same id, new time
npm run simulate:reply        # reply on tracked media thread
```

Each writes a `simulate-*.last.json` receipt under `generated/`.

## Edge cases included

- **deadline-hidden** — ApexWear email buries “Friday 17:00 CET”
- **no-action-polite** — German thank-you, no reply needed
- **spam-lookalike** — fake ApexWear wire-details phishing
- **followup-thread** — outbound ask + later reply (Waiting demo)
- **dedupe-manual-copy** — Lake Como camp already on Google with same `iCalUID` as Microsoft
- **reschedule / cancel** — squad meeting sequence bump; ADO session cancelled
- **conflict** — physio vs ApexWear call; federation medical overlaps
- **de / en** — mixed German and English mail

## How data was generated

Relative templates in `packages/core/src/seed/generate.ts` (`dayOffset` from an anchor). `npm run seed` materializes ISO timestamps and `.ics` files. Pushing into real Google / outlook.com test accounts happens later via adapters (milestones 5–6).
