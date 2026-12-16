# Purple Night: Vencord Theme Design Direction

> Reading this as: desktop chat application theme for Discord / Equibop users, in a nocturnal violet skyline style, dial ENERGY 2 / RHYTHM 2 / MOTION 1.

Dial: ENERGY 2 / RHYTHM 2 / MOTION 1

## Source & Identity

- **Wallpaper**: [`assets/purple-night-skyline.jpg`](assets/purple-night-skyline.jpg) (3840x2160 dusk skyline bathed in deep obsidian indigo, twilight violet, and a warm magenta horizon).
- **Identity Motif**: Layered dark-plum architectural surfaces floating over a dimmed nocturnal horizon, with a single twilight-violet interactive accent (`#7332ad` / `#c997ff`) and crisp 1px violet-slate hairline borders (`#7c5aa8` on interactive controls, subtle `rgba(176, 140, 224, 0.16)` on structural dividers).
- **Liveliness Levers**:
  - **One focal point per view**: Active channel, active mention pill, and primary send/CTA button carry the twilight-violet accent; everything else recedes into obsidian plum.
  - **Hierarchical contrast**: Four stepped surface depths (`rail_lowest` 90% -> `sidebar_lower` 85% -> `chat_base` 82% -> `elevated_card` 92%) separate navigation from reading space and popouts.
  - **One deliberate accent**: Twilight violet (`#7332ad` fill, `#c997ff` text/icon accent, `#8f4cd0` hover) pulled directly from the upper sky of the wallpaper; horizon magenta (`#df54bf`) is reserved strictly for subtle mention/unread indicators or Nitro/boost accents rather than flooding the chrome.

## Palette & WCAG AA Contrast Matrix

Wallpaper dimming scrim: `rgba(11, 6, 20, 0.56)` combined with `filter: brightness(0.85) saturate(0.95)`, bringing the brightest horizon pixel (`#ee68c2`) down to `#5f2a54` before panel surfaces composite on top.

### Core Surfaces (Dark Plum Base)

| Token | Base RGBA | Worst-Case Composited Hex | Purpose (R-31) |
|---|---|---|---|
| `--pn-surface-lowest` | `rgba(12, 6, 22, 0.84)` | `#190c20` | Anchors the server rail and app frame as the deepest boundary. |
| `--pn-surface-lower` | `rgba(18, 10, 32, 0.76)` | `#24122c` | Distinguishes channel sidebar, member list, and top header from chat. |
| `--pn-surface-chat` | `rgba(21, 12, 37, 0.68)` | `#2b1533` | Balances readability over the dimmed skyline while letting the horizon glow subtly through. |
| `--pn-surface-elevated` | `rgba(28, 17, 48, 0.90)` | `#231434` | Keeps modals, popouts, menus, cards, and embeds legible over any background. |
| `--pn-surface-input` | `rgba(32, 19, 54, 0.82)` | `#2b173b` | Separates the message composer and form inputs as interactive targets. |

### Typography & Accent Tokens (Verified Against Worst-Case `#2b1533` / `#2b173b`)

| Token | Value | Worst-Case Ratio | WCAG AA Verdict | Purpose (R-31) |
|---|---|---|---|---|
| `--text-strong` | `#f5f0ff` | 14.58:1 | PASS (Normal 4.5 / Large 3.0) | Primary headings, usernames, and active channel titles. |
| `--text-default` | `#e2daf0` | 12.05:1 | PASS (Normal 4.5 / Large 3.0) | Body messages and standard UI labels with soft lavender warmth. |
| `--text-subtle` | `#c4b8db` | 8.71:1 | PASS (Normal 4.5 / Large 3.0) | Secondary descriptions, timestamps on hover, and helper copy. |
| `--text-muted` | `#b0a1cc` | 6.84:1 | PASS (Normal 4.5 / Large 3.0) | Muted timestamps, placeholders, and inactive icons without falling below AA. |
| `--channels-default` | `#c0b3d9` | 8.30:1 | PASS (Normal 4.5 / Large 3.0) | Unread-neutral channel names and icons in the sidebar. |
| `--text-brand` | `#c997ff` | 7.26:1 | PASS (Normal 4.5 / Large 3.0) | Brand text and active badges on dark plum surfaces. |
| `--text-link` | `#d4abff` | 8.59:1 | PASS (Normal 4.5 / Large 3.0) | Hyperlinks in messages so links read clearly without neon glare. |
| `--mention-foreground` | `#e3c7ff` | 10.77:1 | PASS (Normal 4.5 / Large 3.0) | `@mention` text inside tinted purple highlight pills. |
| `--pn-accent` (button fill) | `#7332ad` | 7.53:1 (with `#ffffff`) | PASS (Normal 4.5 / Large 3.0) | Primary interactive button and selected checkbox/switch fill. |
| `--pn-accent-hover` | `#843ec4` | 5.79:1 (with `#ffffff`) | PASS (Normal 4.5 / Large 3.0) | Hover feedback on primary purple controls. |
| `--pn-border-interactive` | `#7c5aa8` | 3.31:1 (on `#1f112c`) | PASS (Non-text 3.0) | Interactive borders and focus rings meeting WCAG 1.4.11. |

## Design Decisions (R-31)

- **Color**: Sampled directly from `assets/purple-night-skyline.jpg` (obsidian plum `#0d0717` shadows, `#7332ad` upper sky violet, `#df54bf` subtle horizon cue) instead of generic neon purple-black defaults.
- **Backdrop Dimming**: Combines a dark plum scrim (`rgba(11, 6, 20, 0.56)`) with subtle brightness and saturation control so the skyline adds atmosphere without lowering text contrast.
- **Glass & Blur**: Limited strictly to subtle translucency (`backdrop-filter: blur(8px)`) on elevated popouts/menus/modals (at most 1-2 layered overlay surfaces per R-10), keeping main text areas crisp and matte.
- **Motion**: `MOTION 1` (hover/active color transitions `120ms ease` only, respecting `prefers-reduced-motion: reduce`), keeping chat scrolling fast and calm.
- **Focus & Borders**: Visible `2px solid #c997ff` `:focus-visible` outline and `3.31:1+` interactive borders (`#7c5aa8`) so keyboard navigation stays clear across every panel.
