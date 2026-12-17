# Contributing

Thanks for helping Evenfall. Open an issue before larger changes so the shape can be agreed first.

## Development setup

You need Node 24 or newer, git, Postgres 17 and the three scanners (Gitleaks, Trivy, Semgrep).

```sh
# Postgres on the port the tests and source run default to
docker run --name evenfall-pg -e POSTGRES_USER=evenfall -e POSTGRES_PASSWORD=evenfall \
  -e POSTGRES_DB=evenfall -p 55432:5432 -d postgres:17-alpine

npm install
bash scripts/install-tools.sh    # gitleaks and trivy into .tools/, semgrep via uv or pip
```

The first Trivy run downloads its vulnerability database into `.tools/trivy-cache`.

## Checks before a pull request

```sh
npm run typecheck
npm test                  # unit and integration; needs Postgres, git and the three scanners
npm run docs:build        # builds the documentation site into _site/
npm run formal            # TLA+ (TLC), Lean 4 proofs, Postgres conformance bridge; downloads JRE/Lean into .tools on first run
npm run test:e2e          # real HTTP server, worker, scanners, Chromium and the built docs site; set CHROMIUM_PATH if Chromium is not in a default ms-playwright cache
```

Webhooks to loopback or private addresses are blocked by default. Tests and local experiments can set `EVENFALL_WEBHOOK_ALLOW_PRIVATE=1`. `local://` repositories must sit under the repo root, or under `EVENFALL_LOCAL_REPOS_ROOT`.

## Pull requests

Keep the PR body to the headings `Why`, `What changed`, `Scope`, `Tradeoffs`, `Blast Radius`, `Verification` and put long logs or screenshots under `docs/verification/evidence/` or in a comment. Open it ready for review.

If you change a file covered by a formal verification skill under `.cursor/skills/verify-*`, run its check and update `sync_commit` in a follow-up commit.

If you change `site/` or `scripts/build-site.mjs`, run `npm run docs:build` and check the pages in `_site/index.html`. The documentation site lives in `site/pages/*.html` fragments; the build wraps them in one shell and writes `_site/` for GitHub Pages.

## License

Contributions are licensed under AGPL-3.0-only, the same license as the project (`LICENSE`). Put `SPDX-License-Identifier: AGPL-3.0-only` at the top of new source files you add.
