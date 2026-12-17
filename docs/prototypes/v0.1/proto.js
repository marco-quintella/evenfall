/* Evenfall UI prototype runtime (throwaway). */
const SCREENS = [
  ['01-auth-setup.html', 'Auth · first-run setup'],
  ['02-auth-login.html', 'Auth · sign in'],
  ['03-projects.html', 'Projects list'],
  ['04-overview.html', 'Project overview'],
  ['05-findings.html', 'Findings list'],
  ['06-finding-detail.html', 'Finding detail'],
  ['07-errors.html', 'Errors list'],
  ['08-issue-detail.html', 'Issue detail'],
  ['09-scans.html', 'Scans list'],
  ['10-settings.html', 'Settings'],
];

function mark(size = 26) {
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">
    <path d="M3 13 A13 13 0 0 1 29 13 Z" fill="#38BDF8"/>
    <path d="M3 19 A13 13 0 0 0 29 19 Z" fill="#F97316"/>
  </svg>`;
}

const PROJECT = { name: 'demo-store', id: 'a7f3c2d1', counts: { findings: 12, issues: 1, scans: 3 } };

function tabs(active) {
  const items = [
    ['overview', 'Overview', ''],
    ['findings', 'Findings', PROJECT.counts.findings],
    ['errors', 'Errors', PROJECT.counts.issues],
    ['scans', 'Scans', ''],
  ];
  if (active === 'projects' || active === 'settings') {
    return `<span class="row" style="gap:2px"><a href="03-projects.html" class="btn ghost sm" style="${active === 'projects' ? 'color:var(--paper)' : ''}">Projects</a></span>`;
  }
  return items
    .map(([id, label, n]) => `<a href="#" class="${active === id ? 'active' : ''}">${label}${n ? ` <span class="muted mono small">${n}</span>` : ''}</a>`)
    .join('');
}

function shellA(active, content) {
  const projectMode = !['projects', 'settings'].includes(active);
  return `<div class="shell-topbar">
    <header class="topbar">
      <a class="brand" href="03-projects.html">${mark(24)}<span>evenfall</span></a>
      ${projectMode ? `<span class="proj-switch"><span class="dot"></span> ${PROJECT.name} <span class="muted">▾</span></span>
        <nav class="tabs">${tabs(active)}</nav>` : `<span class="row" style="gap:4px">
          <a href="03-projects.html" class="btn ghost sm" style="${active === 'projects' ? 'color:var(--paper)' : ''}">Projects</a>
          <a href="10-settings.html" class="btn ghost sm" style="${active === 'settings' ? 'color:var(--paper)' : ''}">Settings</a></span>`}
      <span class="spacer"></span>
      ${projectMode ? `<a href="10-settings.html" class="btn ghost sm">Settings</a>` : ''}
      <span class="who">admin@evenfall.local</span>
      <span class="horizon-line"></span>
    </header>
    <main class="wrap">${content}</main>
  </div>`;
}

function shellB(active, content) {
  const projectMode = !['projects', 'settings'].includes(active);
  const items = [
    ['overview', 'Overview', '', '04-overview.html'],
    ['findings', 'Findings', PROJECT.counts.findings, '05-findings.html'],
    ['errors', 'Errors', PROJECT.counts.issues, '07-errors.html'],
    ['scans', 'Scans', '', '09-scans.html'],
  ];
  return `<div class="shell-rail">
    <aside class="rail">
      <a class="brand" href="03-projects.html">${mark(24)}<span>evenfall</span></a>
      ${projectMode ? `<div class="proj-switch"><span>${PROJECT.name}</span><small>main · fb66f73</small></div>
      <nav>${items.map(([id, label, n]) => `<a href="#" class="${active === id ? 'active' : ''}"><span>${label}</span>${n ? `<span class="count">${n}</span>` : ''}</a>`).join('')}</nav>`
      : `<nav><a href="03-projects.html" class="${active === 'projects' ? 'active' : ''}">Projects</a><a href="10-settings.html" class="${active === 'settings' ? 'active' : ''}">Settings</a></nav>`}
      <div class="rail-foot">
        ${projectMode ? `<a href="03-projects.html">All projects</a><a href="10-settings.html">Settings</a>` : ''}
        <a href="#">admin@evenfall.local</a>
      </div>
    </aside>
    <div class="main"><main class="wrap">${content}</main></div>
  </div>`;
}

function protoBar(title) {
  const current = location.pathname.split('/').pop() || '01-auth-setup.html';
  return `<div class="proto-bar">
    <b>Prototype</b>
    <span>${title}</span>
    <select id="proto-nav" aria-label="Prototype screen">
      ${SCREENS.map(([file, name]) => `<option value="${file}" ${file === current ? 'selected' : ''}>${name}</option>`).join('')}
    </select>
    <span class="seg" id="proto-shell">
      <button data-shell="a" class="on">A · Top bar</button>
      <button data-shell="b">B · Rail</button>
    </span>
    <span class="proto-note">throwaway · Evenfall v0.1 UI prototype</span>
  </div>`;
}

function mount(opts) {
  const { title, active = '', content, chrome = 'app' } = opts;
  document.title = `Evenfall prototype · ${title}`;
  const root = document.getElementById('app-root');
  let html = '';
  if (chrome === 'app') {
    const saved = sessionStorage.getItem('ev-proto-shell') || 'a';
    document.body.dataset.shell = saved;
    html = (saved === 'b' ? shellB(active, content) : shellA(active, content));
  } else {
    html = content;
  }
  root.innerHTML = protoBar(title) + html;
  if (chrome !== 'app') {
    const seg = document.getElementById('proto-shell');
    if (seg) seg.style.display = 'none';
  }

  document.getElementById('proto-nav').addEventListener('change', (e) => (location.href = e.target.value));
  const redraw = (shell) => {
    sessionStorage.setItem('ev-proto-shell', shell);
    document.body.dataset.shell = shell;
    root.innerHTML = protoBar(title) + (shell === 'b' ? shellB(active, content) : shellA(active, content));
    wire();
  };
  function wire() {
    const seg = document.getElementById('proto-shell');
    if (!seg) return;
    const cur = document.body.dataset.shell || 'a';
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.shell === cur);
      b.onclick = () => redraw(b.dataset.shell);
    });
    document.getElementById('proto-nav').addEventListener('change', (e) => (location.href = e.target.value));
  }
  if (chrome === 'app') {
    const saved = sessionStorage.getItem('ev-proto-shell') || 'a';
    if (saved === 'b') redraw('b');
    else wire();
  }
}
