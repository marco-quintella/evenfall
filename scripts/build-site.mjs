#!/usr/bin/env node
// Builds the Evenfall documentation site into _site/.
// No framework: page fragments under site/pages/ are wrapped in the Logbook shell,
// internal links and asset paths are rewritten for relative hosting (GitHub Pages
// project sites or file:// preview), and a small search index is emitted.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const PAGES_DIR = path.join(SITE, 'pages');
const OUT = path.join(ROOT, '_site');

const config = JSON.parse(readFileSync(path.join(SITE, 'site.config.json'), 'utf8'));
const pages = config.pages ?? [];
const pageIds = new Set(pages.map((p) => p.id));

function fail(message) {
  console.error(`build-site: ${message}`);
  process.exit(1);
}

if (!Array.isArray(pages) || pages.length === 0) fail('site.config.json has no pages');
for (const page of pages) {
  for (const key of ['id', 'label', 'group', 'source', 'description']) {
    if (!page[key]) fail(`page ${page.id ?? '<unknown>'} is missing ${key}`);
  }
  if (!existsSync(path.join(PAGES_DIR, page.source))) fail(`missing fragment site/pages/${page.source}`);
}
for (const group of config.groups ?? []) {
  for (const id of group.pages) {
    if (!pageIds.has(id)) fail(`group ${group.name} references unknown page ${id}`);
  }
}
for (const id of pageIds) {
  if (!(config.groups ?? []).some((g) => g.pages.includes(id))) fail(`page ${id} is not in any nav group`);
}

const pageById = new Map(pages.map((p) => [p.id, p]));

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function cleanText(html) {
  const spaced = html
    .replace(/<(?:br|\/p|\/li|\/tr|\/h[1-6]|\/div|\/pre|\/td|\/th)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(spaced).replace(/\s+/g, ' ').trim();
}

function truncateWords(text, limit) {
  if (text.length <= limit) return text;
  const slice = text.slice(0, limit);
  const space = slice.lastIndexOf(' ');
  return `${space > limit * 0.6 ? slice.slice(0, space) : slice}…`;
}

function hrefFor(targetId, prefix) {
  if (targetId === 'overview') return `${prefix}index.html`;
  return `${prefix}${targetId}/index.html`;
}

function rewriteFragment(fragment, pageId, prefix) {
  let html = fragment.replace(/href="#([a-z0-9-]+)"/g, (match, id) => (pageIds.has(id) ? `href="${hrefFor(id, prefix)}"` : match));
  html = html.replace(/\s+data-nav="[^"]*"/g, '');
  html = html.replace(/(src|href)="assets\/([^"]+)"/g, (_, attr, asset) => `${attr}="${prefix}assets/${asset}"`);
  html = html.replace(/<button class="code-copy" data-copy>/g, '<button type="button" class="code-copy" data-copy aria-label="Copy code">');
  return html;
}

function extractToc(fragment) {
  const toc = [];
  const seen = new Set();
  const re = /<h2\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g;
  for (const match of fragment.matchAll(re)) {
    const id = match[1];
    if (seen.has(id)) fail(`duplicate h2 id "${id}"`);
    seen.add(id);
    toc.push({ id, label: stripTags(match[2]) });
  }
  return toc;
}

function renderNav(activeId, prefix) {
  return (config.groups ?? []).map((group) => `
        <div>
          <p class="nav-group-label">${esc(group.name)}</p>
          ${group.pages.map((id) => {
            const active = id === activeId;
            return `<a href="${hrefFor(id, prefix)}"${active ? ' class="active" aria-current="page"' : ''}>${esc(pageById.get(id).label)}</a>`;
          }).join('\n          ')}
        </div>`).join('');
}

function renderToc(toc, prefix) {
  if (toc.length === 0) return '';
  return `
        <aside class="docs-toc" aria-label="On this page">
          <p class="toc-title">On this page</p>
          ${toc.map((entry) => `<a href="#${esc(entry.id)}">${esc(entry.label)}</a>`).join('\n          ')}
          <div class="toc-note">
            <strong>v${esc(config.version)} · self-hosted</strong>
            Three containers, one compose file. <a href="${hrefFor('quickstart', prefix)}">Start here →</a>
          </div>
        </aside>`;
}

function renderPage(page, prefix) {
  const raw = readFileSync(path.join(PAGES_DIR, page.source), 'utf8');
  const toc = extractToc(raw);
  const content = rewriteFragment(raw, page.id, prefix);
  const title = page.id === 'overview'
    ? `${config.name} docs · One watch over code and runtime`
    : `${page.label} · ${config.name} docs`;
  const repo = config.repo;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(page.description)}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(page.description)}" />
  <meta property="og:type" content="website" />
  <meta name="theme-color" content="#0a1020" />
  <link rel="icon" href="${prefix}assets/favicon.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="${prefix}assets/styles.css" />
  <script defer src="${prefix}assets/search-data.js"></script>
  <script defer src="${prefix}assets/app.js"></script>
</head>
<body data-base="${prefix}" data-page="${esc(page.id)}">
  <a class="skip-link" href="#content">Skip to content</a>
  <div class="docs-shell">
    <div class="docs-scrim" id="docs-scrim" aria-hidden="true"></div>
    <aside class="docs-sidebar" id="docs-sidebar" aria-label="Docs navigation">
      <div class="brand-row">
        <a class="brand" href="${hrefFor('overview', prefix)}"><img src="${prefix}assets/mark.svg" alt="" width="26" height="26" />evenfall</a>
        <span class="badge">v${esc(config.version)}</span>
        <button type="button" class="sidebar-close" id="sidebar-close" aria-label="Close navigation">×</button>
      </div>
      <div class="sidebar-search">
        <div class="search-box" role="search">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="docs-search" name="q" placeholder="Search docs…" aria-label="Search docs" autocomplete="off" aria-controls="search-results" aria-expanded="false" />
          <kbd>/</kbd>
        </div>
        <div class="search-results" id="search-results" role="region" aria-label="Search results" hidden></div>
      </div>
      <nav class="docs-nav" aria-label="Pages">
${renderNav(page.id, prefix)}
      </nav>
      <div class="sidebar-foot">
        <a href="${repo}" target="_blank" rel="noreferrer">Repository on GitHub ↗</a>
        <a href="${repo}/tree/main/docs/verification/evidence" target="_blank" rel="noreferrer">Verification evidence ↗</a>
        <span class="mono-small">v${esc(config.version)} · ${esc(config.license)}</span>
      </div>
    </aside>
    <main class="docs-main" id="content">
      <header class="topbar">
        <div class="crumbs">
          <button type="button" class="menu-btn" id="menu-toggle" aria-label="Open navigation" aria-controls="docs-sidebar" aria-expanded="false">☰</button>
          <span class="hide-mobile">${esc(page.group)}</span><span class="sep hide-mobile">/</span><strong>${esc(page.label)}</strong>
        </div>
        <div class="topbar-right">
          <a href="${repo}" target="_blank" rel="noreferrer">GitHub ↗</a>
          <span class="sep">/</span>
          <span class="mono">v${esc(config.version)}</span>
        </div>
      </header>
      <div class="docs-layout">
        <article class="article docs-content">
${content}
        </article>${renderToc(toc, prefix)}
      </div>
      <footer class="site-footer">
        <span>${esc(config.name)} ${esc(config.version)} · One watch over code and runtime.</span>
        <span><a href="${repo}/blob/main/LICENSE" target="_blank" rel="noreferrer">${esc(config.license)}</a> · <a href="${repo}/security/advisories/new" target="_blank" rel="noreferrer">Security</a> · <a href="${repo}" target="_blank" rel="noreferrer">GitHub ↗</a></span>
      </footer>
    </main>
  </div>
</body>
</html>
`;
  return { html, toc, content };
}

function buildSearchEntry(page, sectionId, sectionLabel, html) {
  const text = truncateWords(cleanText(html), 900);
  const url = page.id === 'overview'
    ? `index.html${sectionId ? `#${sectionId}` : ''}`
    : `${page.id}/index.html${sectionId ? `#${sectionId}` : ''}`;
  return {
    page: page.id,
    pageLabel: page.label,
    section: sectionId ?? null,
    sectionLabel: sectionLabel ?? page.label,
    url,
    text,
  };
}

function buildSearchIndex(page, content) {
  const entries = [];
  const re = /<h2\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g;
  const matches = [...content.matchAll(re)];
  const introEnd = matches[0]?.index ?? content.length;
  entries.push(buildSearchEntry(page, null, page.label, content.slice(0, introEnd)));
  matches.forEach((match, index) => {
    const start = match.index + match[0].length;
    const end = matches[index + 1]?.index ?? content.length;
    entries.push(buildSearchEntry(page, match[1], stripTags(match[2]), content.slice(start, end)));
  });
  return entries;
}

function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(path.join(OUT, 'assets'), { recursive: true });

  const copies = [
    ['site/styles.css', 'assets/styles.css'],
    ['assets/logo/evenfall-mark-dark.svg', 'assets/mark.svg'],
    ['assets/logo/favicon.svg', 'assets/favicon.svg'],
    ['docs/verification/evidence/drive-findings.png', 'assets/drive-findings.png'],
    ['docs/verification/evidence/drive-issue-correlated.png', 'assets/drive-issue-correlated.png'],
    ['docs/verification/evidence/drive-scan-done.png', 'assets/drive-scan-done.png'],
  ];
  for (const [from, to] of copies) {
    const source = path.join(ROOT, from);
    if (!existsSync(source)) fail(`missing asset ${from}`);
    copyFileSync(source, path.join(OUT, to));
  }
  writeFileSync(path.join(OUT, '.nojekyll'), '');

  const searchEntries = [];
  for (const page of pages) {
    const isHome = page.id === 'overview';
    const prefix = isHome ? '' : '../';
    const { html, toc, content } = renderPage(page, prefix);
    const outDir = isHome ? OUT : path.join(OUT, page.id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, 'index.html'), html);
    searchEntries.push(...buildSearchIndex(page, content));
    console.log(isHome ? '  index.html' : `  ${page.id}/index.html`);
  }

  writeFileSync(
    path.join(OUT, 'assets/search-data.js'),
    `window.EVENFALL_DOCS_SEARCH = ${JSON.stringify(searchEntries)};\n`,
  );
  writeFileSync(path.join(OUT, 'assets/app.js'), readFileSync(path.join(SITE, 'app.js'), 'utf8'));
  console.log(`docs built: ${pages.length} pages, ${copies.length + 2} assets, ${searchEntries.length} search entries -> _site/`);
}

main();
