# Design: thunder → Chief

## What I observed in thunder (`weplayfront`)

First screens (home hero + main header):

- **Glass panels** on a soft multi-radial background (yellow / blue / pink blobs), not flat colour.
- **Typography:** Montserrat, originally very heavy display titles.
- **Accent:** gradient text yellow → pink → blue on the brand/title highlight.
- **Shapes:** large radii, soft panel shadows.
- **Colourful chaos imagery:** ink-in-water blot photos — organic clouds on white. Used as personality, not as chrome on working lists.

## Refined Chief system (premium / calm)

| Principle | Application |
|---|---|
| Keep atmosphere | Soft yellow / blue / pink radial canvas + blot imagery on empty states |
| One primary | `--primary` / Chief blue for buttons, selected tabs, links, calendar chrome |
| Brand accents | Muted yellow / pink / blue for buckets, chips, gradient brand wordmark |
| Typography | Montserrat 400 / 500 / 600; bold only for true emphasis |
| Surfaces | Soft white panels, hairline borders, light shadows — not heavy glass chrome |
| Spacing | More padding between sections, cards, and form fields |

Working screens (inbox, calendar, settings) stay calm: white rows, soft bucket tints, no blot overlays on list items. Chaos stays in hero / empty states.

Tokens live in `packages/ui/src/styles/tokens.css`.
