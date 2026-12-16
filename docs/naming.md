# Naming research

Checked on 2026-12-16 before the name was fixed.

## Method

For each candidate:

1. GitHub repository search on the name (`q=<name> in:name`) and on name plus description
   and README text.
2. `https://api.github.com/users/<name>` to see whether the GitHub account name is taken.
3. npm registry, PyPI and Docker Hub for package and image name collisions.
4. RDAP for `.com`, `.dev` and `.io`.
5. Web search for the name to catch companies that do not keep their code on GitHub.

A candidate was rejected when another company or project in software, and especially in
security or monitoring, already used the name, or when the name read as a derivative of a
well-known product.

## First pick was rejected

The first name chosen from this research was **Vigiluce**, a coinage from vigil and luce. It
had a clean namespace, but the user rejected it on sound. The lesson is recorded here so the
next naming pass does not repeat the shape: a four syllable Latin coinage with a soft `-uce`
ending reads like a supplement or a fantasy name, not a developer tool. This second pass
favoured two syllable English words and short coinages, and checked more than 100 names.

## Result: Evenfall

| Check | Result |
| --- | --- |
| GitHub repo name search | 28 repositories, none in security or error tracking. The largest has 2 stars: a website, a theme, an audiobook player, a Godot plugin, a session-memory tool |
| GitHub name in description or README | 42 repositories, none in the category. Top hits are a weather warning adapter, nginx configs and a site |
| GitHub user `evenfall` | taken (200). Use an org handle such as `evenfall-io` or `getevenfall` |
| npm `evenfall` | 404, free |
| PyPI `evenfall` | 404, free |
| Docker Hub user `evenfall` | 404, free |
| `evenfall.com` | registered, unrelated site |
| `evenfall.dev` | registered |
| `evenfall.io` | unregistered (RDAP 404) |
| Web search | a board game, a UK company, a bedding brand, an indie visual novel. No software product in security or observability |

None of the existing uses sits in the same category, and the strongest one is a board game.
The `.io` domain is free and the package registries are clean.

## Rejected candidates

### Security or monitoring collision

| Name | Why it was rejected |
| --- | --- |
| Vigilae | `vigilae.org` is an AML compliance software product |
| Vigiles | `vigileshq.com` is incident management and Timesys sells a security product called Vigiles |
| Vigilium | `vigilium.ai` sells vulnerability scanning |
| Vigilora | `vigilora.co` and `vigilora.shop` are security products |
| Vigyl | A local-first security scanner with the same name exists on GitHub, plus a Solana keeper network and a candle brand |
| Vigard | `vigard.pe` sells electronic security, a Czech IT firm has the name, and Vigard is a trademarked ballistic visor |
| Excubiae | `excubiae.com` sells DAST and SAST |
| Moenia | `moenia.com.br` and `moenia.ai` sell secure software and IT security in Brazil |
| Munimen | `munimen.ai` is a live product |
| Crenel | `getcrenel.com` sells Linux firewall management and `crenel.sh` is an edge exposure CLI |
| Vidette | A UK technology consultancy and GitHub tools use the name |
| Alarum | `alarum.me` is an event hub for errors and deploys, and Alarum Technologies is a public cyber company |
| Nightpost | A guard-attendance SaaS for security companies and a social posting product use the name |
| Watchward | `watchward.com` is parked as an AI security monitoring brand concept, and a watchwarden OSS project exists |
| Watchword | npm package taken, 58 repositories |
| Guarita | Authorised security-scan MCP tools already use the name |
| Wary, Hark, Heed, Glim, Wisp, Plumb, Sieve, Picket, Brazier, Trawl, Snare, Kiln, Flint, Scry, Gaze, Sight, Bode, Vesper, Omen, Augur, Lookout, Watchfire, Watchtower, Watchman, Overwatch, Tripwire, Canary, Lighthouse, Pharos | Dictionary words with hundreds to thousands of GitHub repositories, all taken on npm |
| Parapet, Palisade, Redoubt, Bartizan, Lintel, Corbel, Rookery, Sconce, Halyard, Bellwether | Dictionary words with 100 to 4000 GitHub repositories each |

### Weaker sound or no product story

| Name | Why it was rejected |
| --- | --- |
| Skerra | Clean namespace, but no meaning and reads close to "scary". A small fantasy volleyball app uses `skerra.app` |
| Bucina | Registries and `.dev` free, but three syllables, obscure Latin, and a Eurorack module uses the word |
| Lampejo | `lampejo.app` is a Brazilian education app |
| Farolete | A Brazilian product studio project and an old flashlight app |
| Balefire | Greensea ships a commercial ROV workspace called Balefire, plus a location app and a wealth firm |
| Vigilune | A Garmin watch app and `vigilune.com` is taken |
| Viglume | Clean namespace but reads as "vig gloom" in English |
| Lintel, Corbel | Crowded and taken on npm |

## Note on GitHub account names

Every short dictionary word checked had its GitHub account already claimed, including empty
accounts with no public repositories. Account name availability alone did not decide
anything. The deciding checks were repository-name collisions in this product category,
registry availability and web presence. Evenfall passed every check except its GitHub user
name, which is expected and handled with an org handle.
