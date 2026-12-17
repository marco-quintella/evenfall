# Evenfall identity

## Name

**Evenfall** is the English word for dusk, the fall of evening. Even, meaning evening, plus
fall. It names the hour when daylight ends and the night watch takes over.

That is the product. The work ships during the day, and the watch starts when the day ends.
Above the horizon sits the code about to ship, and the scan looks at it. Below the horizon
sits the runtime, and the errors are caught there. One horizon, both halves.

Say it: English `EE-vun-fawl`, Portuguese `É-vên-fól`. One word, lowercase in the logo,
capital E in prose. Never Even Fall.

## Tagline

- English: **One watch over code and runtime.**
- Portuguese: **Uma vigília para o código e para a produção.**

One-line pitch: *Find security issues before they ship. Catch the errors after they do. One
compose file, your server.*

## Voice

Evenfall writes like a night watchman filling in the log: calm, exact, nocturnal. It reports
what it saw and when, and it never scolds the reader.

Rules for all product copy and docs:

- Lead with the fact. "3 critical secrets in `src/config.ts`", not "Oh no, we found problems".
- Numbers over adjectives. Counts, files, commit SHAs, timestamps.
- Short declarative sentences. One idea per sentence.
- No exclamation marks. No "Oops", "Uh-oh", "Whoa".
- Name the next action. Every finding and every issue ends with the fix path or the command.
- The user is a developer with work to do. Blame the code, never the person.

Good: "New critical finding in `api/Dockerfile`. The image runs as root. Set a non-root `USER`."

Bad: "🚨 Severe security alert! Your Dockerfile is dangerously insecure!"

## Logo

The mark is **the horizon**: a disc split by the line the day falls behind.

- Upper half, Watch blue: the code and the scan, the light above the line.
- Lower half, Ember orange: the runtime and its fires, the heat below the line.
- The gap between them is the deploy line: six pixels, never closed.

Files live in `assets/logo/`:

| File | Use |
| --- | --- |
| `evenfall-mark-dark.svg` | Mark on dark backgrounds |
| `evenfall-mark-light.svg` | Mark on light backgrounds |
| `evenfall-logo-dark.svg` | Mark and wordmark on dark |
| `evenfall-logo-light.svg` | Mark and wordmark on light |
| `evenfall-wordmark-dark.svg`, `evenfall-wordmark-light.svg` | Wordmark alone |
| `evenfall-icon.png` | Square mark tile (512 px) for repos, avatars and listings |
| `evenfall-social.png` | 1280 x 640 social preview and repository card |
| `evenfall-banner.png` | README banner lockup with the tagline |
| `favicon.svg` | App icon, dark ink tile with the mark |

Rules:

- Clear space around the mark equals half its height.
- Minimum mark size is 16 px. The two half-discs and the gap between them must stay visible;
  never let the gap fall below 1 px.
- Never gradient, shadow, outline or rotate the mark. Never place the dark variant on a light
  surface.
- Never join the two halves into a full circle. The gap is the deploy line and the brand.
- The wordmark is lowercase, Inter SemiBold, tracking -0.02em. Never set it in mono.

## Palette

Night-first. The product is used at night, and the UI is dark by default.

| Token | Hex | Use |
| --- | --- | --- |
| Night | `#0A1020` | App background |
| Dusk | `#121C33` | Panels, cards, inputs |
| Line | `#1F2C48` | Borders, dividers |
| Paper | `#F7F9FC` | Primary text on dark, light surface |
| Mist | `#E8EEF8` | Secondary text on dark |
| Muted | `#8FA1BD` | Meta text, timestamps |
| Watch | `#38BDF8` | Brand accent, security surfaces, links, focus ring |
| Ember | `#F97316` | Runtime surfaces, primary action highlight |

Severity colours are semantic and sit apart from the brand accents:

| Severity | Hex |
| --- | --- |
| Critical | `#E5484D` |
| High | `#FB923C` |
| Medium | `#F5C542` |
| Low | `#60A5FA` |
| Info | `#8FA1BD` |

Contrast rules: body text on Night is Paper or Mist. Run `#8FA1BD` only at 13 px or larger.
Watch and Ember are never used for body copy, only for accents, icons, chips and links.

## Typography

- UI and display: **Inter**, weights 400, 500, 600. Headings use tracking -0.02em.
- Code, SHAs, fingerprints, event IDs, paths: **JetBrains Mono**, 400 and 500.
- Finding and issue IDs read `EV-<number>`, for example `EV-142`. Event IDs are the raw
  32-hex Sentry event ID in mono.

## CSS tokens

```css
:root {
  --ev-night: #0A1020;
  --ev-dusk: #121C33;
  --ev-line: #1F2C48;
  --ev-paper: #F7F9FC;
  --ev-mist: #E8EEF8;
  --ev-muted: #8FA1BD;
  --ev-watch: #38BDF8;
  --ev-ember: #F97316;
  --ev-critical: #E5484D;
  --ev-high: #FB923C;
  --ev-medium: #F5C542;
  --ev-low: #60A5FA;
  --ev-info: #8FA1BD;
  --ev-font-sans: "Inter", system-ui, sans-serif;
  --ev-font-mono: "JetBrains Mono", ui-monospace, monospace;
  --ev-radius: 10px;
}
```

## Product surfaces

- Onboarding: the mark at 40 px, the tagline, one button. Nothing else.
- Overview: two columns, one per half. Watch blue for findings, Ember for errors. The counts
  are the first thing the eye lands on.
- Empty states: mark in muted line colour, one line of copy, one action.
- Alerts: subject lines follow `[Evenfall] <project> <what happened>`. Examples:
  `[Evenfall] store-api new critical finding in api/Dockerfile`,
  `[Evenfall] store-api new error issue TypeError in checkout.ts`.
