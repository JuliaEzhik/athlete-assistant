# Design: thunder → Chief

## What I observed in thunder (`weplayfront`)

First screens (home hero + main header):

- **Glass panels** on a soft multi-radial background (yellow / blue / pink blobs), not flat colour.
- **Typography:** Montserrat, very heavy display titles (`font-weight: 900`), tight tracking (`letter-spacing: -0.06em` to `-0.08em`).
- **Accent:** gradient text `#ffb703 → #ff3cac → #5176f9` on the brand/title highlight.
- **Shapes:** large radii (~22–38px), pill eyebrows, soft panel shadows (`0 28px 80px rgba(35,43,74,0.14)`).
- **Colourful chaos imagery:** ink-in-water blot photos (`pink_blot`, `blue_blot`, `purple_blot`) — organic magenta / lavender / peach clouds on white. Used as personality, not as chrome on working lists.

## How it is applied here

| Thunder | Chief |
|---|---|
| Montserrat hero | `--font-display` / `--font-body` = Montserrat |
| Yellow / pink / blue accents | `--yellow`, `--pink`, `--blue` tokens |
| Glass hero card | `.chief-panel` for empty / onboarding states |
| Ink blot photos | `/chaos/*.jpg` on Today / Inbox / Calendar empty states |
| Calm content areas | `.chief-calm-list` rows for functional placeholders |
| Phone-first later screens | Bottom tab bar, 360–430px shell, large tap targets |

Working screens (inbox, calendar) stay calmer: white rows, functional bucket colours, no blot overlays on list items. Chaos stays in hero / empty states.

Tokens live in `packages/ui/src/styles/tokens.css`.
