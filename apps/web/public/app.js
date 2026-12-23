const $app = document.getElementById('app');
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (value) => (value ? new Date(value).toLocaleString() : '—');
const shortSha = (sha) => (sha ? String(sha).slice(0, 7) : '—');
const roleOf = () => state.user?.role ?? 'viewer';
const effectiveRoleOf = (projectId = state.activeProjectId) => {
  const project = projectId ? state.projects.find((p) => p.id === projectId) : null;
  return project?.effectiveRole ?? roleOf();
};
const canOperate = (projectId = state.activeProjectId) => ['owner', 'maintainer'].includes(effectiveRoleOf(projectId));
const isOwner = () => roleOf() === 'owner';
const roleBadge = () => `<span class="role-badge" data-testid="role-badge">${esc(roleOf())}</span>`;

const state = {
  user: null,
  projects: [],
  activeProjectId: null,
  pollTimer: null,
  routeSeq: 0,
};

function markSvg(size = 22) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M16 30 A16 16 0 0 1 48 30 Z" fill="#38BDF8"/>
    <path d="M16 36 A16 16 0 0 0 48 36 Z" fill="#F97316"/>
  </svg>`;
}

function brandLink() {
  return `<a class="brand" href="#/" data-testid="brand">${markSvg(22)}<span>evenfall</span></a>`;
}

function chip(severity) {
  return `<span class="chip ${esc(severity)}" data-testid="severity-${esc(severity)}">${esc(severity)}</span>`;
}

function toast(message, isError = false) {
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  const node = document.createElement('div');
  node.className = `toast${isError ? ' err' : ''}`;
  node.setAttribute('role', isError ? 'alert' : 'status');
  node.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  node.appendChild(document.createTextNode(String(message)));
  document.body.appendChild(node);
  setTimeout(() => node.remove(), isError ? 8000 : 4000);
}

async function api(path, { method = 'GET', body } = {}) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    state.user = null;
    location.hash = '#/login';
    throw new Error('unauthorized');
  }
  if (!res.ok) throw new Error((data && data.error) || `request failed (${res.status})`);
  return data;
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function parseRoute() {
  const hash = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const parts = hash
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  return { parts, path: '/' + parts.join('/') };
}

async function refreshProjects() {
  const data = await api('/api/projects');
  state.projects = data.projects;
  return state.projects;
}

function topbar(active, projectId = null) {
  const projectOptions = state.projects
    .map((p) => `<option value="${esc(p.id)}" ${p.id === projectId ? 'selected' : ''}>${esc(p.name)}</option>`)
    .join('');
  const projectNav = projectId
    ? `<div class="nav">
         <a href="#/projects/${esc(projectId)}" class="${active === 'overview' ? 'active' : ''}" data-testid="nav-overview">Overview</a>
         <a href="#/projects/${esc(projectId)}/findings" class="${active === 'findings' ? 'active' : ''}" data-testid="nav-findings">Findings</a>
         <a href="#/projects/${esc(projectId)}/images" class="${active === 'images' ? 'active' : ''}" data-testid="nav-images">Images</a>
         <a href="#/projects/${esc(projectId)}/gate" class="${active === 'gate' ? 'active' : ''}" data-testid="nav-gate">Gate</a>
         <a href="#/projects/${esc(projectId)}/errors" class="${active === 'errors' ? 'active' : ''}" data-testid="nav-errors">Errors</a>
         <a href="#/projects/${esc(projectId)}/scans" class="${active === 'scans' ? 'active' : ''}" data-testid="nav-scans">Scans</a>
         <a href="#/projects/${esc(projectId)}/access" class="${active === 'access' ? 'active' : ''}" data-testid="nav-access">Access</a>
       </div>`
    : `<div class="nav"><a href="#/" class="${active === 'projects' ? 'active' : ''}" data-testid="nav-projects">Projects</a></div>`;
  return `<header class="topbar">
    ${brandLink()}
    ${projectNav}
    <div class="spacer"></div>
    <select id="project-switcher" aria-label="Switch project" style="max-width: 190px; padding: 6px 9px;">
      <option value="">Projects…</option>${projectOptions}
    </select>
    <a href="#/team" class="${active === 'team' ? 'active' : ''}" data-testid="nav-team" style="padding: 6px 10px; border-radius: 8px; color: var(--muted);">Team</a>
    <a href="#/integrations" class="${active === 'integrations' ? 'active' : ''}" data-testid="nav-integrations" style="padding: 6px 10px; border-radius: 8px; color: var(--muted);">Integrations</a>
    ${isOwner() ? `<a href="#/settings" class="${active === 'settings' ? 'active' : ''}" data-testid="nav-settings" style="padding: 6px 10px; border-radius: 8px; color: var(--muted);">Settings</a>` : ''}
    <span class="who">${esc(state.user?.email ?? '')} ${roleBadge()}</span>
    <button class="btn small" id="logout-btn" data-testid="logout">Log out</button>
  </header>`;
}

function bindShell() {
  const switcher = document.getElementById('project-switcher');
  if (switcher) {
    switcher.onchange = () => {
      if (switcher.value) location.hash = `#/projects/${encodeURIComponent(switcher.value)}`;
    };
  }
  const logout = document.getElementById('logout-btn');
  if (logout) {
    logout.onclick = async () => {
      await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
      state.user = null;
      location.hash = '#/login';
    };
  }
}

// ---------------------------------------------------------------------------
// Auth views
// ---------------------------------------------------------------------------

function renderAuth(mode) {
  stopPolling();
  const isSetup = mode === 'setup';
  $app.innerHTML = `<div class="auth-wrap">
    <div class="auth-card">
      <div class="brand">${markSvg(28)}<span>evenfall</span></div>
      <p class="tagline">One watch over code and runtime.</p>
      <h1>${isSetup ? 'Set up your instance' : 'Sign in'}</h1>
      <form id="auth-form" data-testid="${isSetup ? 'setup-form' : 'login-form'}">
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="username" required />
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="${isSetup ? 'new-password' : 'current-password'}" minlength="${isSetup ? 8 : 1}" required />
        <div class="error-text" id="auth-error"></div>
        <button class="btn primary" type="submit" data-testid="auth-submit" style="width: 100%; justify-content: center;">${isSetup ? 'Create admin account' : 'Sign in'}</button>
      </form>
      ${isSetup ? '<p class="small-muted" style="margin-top: 14px;">First run. This account owns the instance.</p>' : ''}
    </div>
  </div>`;
  const form = document.getElementById('auth-form');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const email = form.email.value.trim();
    const password = form.password.value;
    const errorBox = document.getElementById('auth-error');
    errorBox.textContent = '';
    try {
      const data = await api(isSetup ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body: { email, password } });
      state.user = data.user;
      await refreshProjects();
      const hashBefore = location.hash;
      location.hash = '#/';
      if (isSetup || hashBefore === '#/' || hashBefore === '') await renderRoute();
    } catch (err) {
      errorBox.textContent = err.message;
    }
  };
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

function projectCard(project) {
  return `<a class="card" href="#/projects/${esc(project.id)}" data-testid="project-card" style="display:block; color:inherit; text-decoration:none;">
    <div class="spread">
      <div>
        <h2 style="margin-bottom: 4px;">${esc(project.name)}</h2>
        <div class="small-muted mono-small">${esc(project.slug)} · ${esc(project.branch)}</div>
      </div>
      <span class="muted tiny">#${esc(project.publicId)}</span>
    </div>
    <div class="stats-row">
      <span><b style="color: var(--watch)">${esc(project.openFindings)}</b> open findings</span>
      <span><b style="color: var(--ember)">${esc(project.openIssues)}</b> open issues</span>
    </div>
  </a>`;
}

async function renderProjects(seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  $app.innerHTML = `${topbar('projects')}
  <main class="wrap" data-testid="projects-page">
    <div class="page-head">
      <div><p class="eyebrow">Projects</p><h1>What is under watch</h1></div>
      <button class="btn primary" id="toggle-new" data-testid="toggle-new-project">New project</button>
    </div>
    <div id="projects-grid" class="grid two">
      ${state.projects.length ? state.projects.map(projectCard).join('') : `<div class="card empty" style="grid-column: 1 / -1;">
        ${markSvg(46)}<div>No project yet. Add a repository and Evenfall will start watching it.</div>
      </div>`}
    </div>
    <form class="card" id="new-project-form" data-testid="new-project-form" style="margin-top: 18px; display: none;">
      <h2>New project</h2>
      <div class="inline-form">
        <div><label for="project-name">Name</label><input id="project-name" name="name" type="text" placeholder="store-api" required /></div>
        <div><label for="project-branch">Branch</label><input id="project-branch" name="branch" type="text" value="main" /></div>
        <div class="full"><label for="project-repo-url">Repository URL</label><input id="project-repo-url" name="repoUrl" type="text" placeholder="https://github.com/acme/store-api.git" required /></div>
        <div><label for="project-token">Access token (optional)</label><input id="project-token" name="repoToken" type="password" autocomplete="off" /></div>
        <div><label for="project-schedule">Scan schedule in seconds (optional)</label><input id="project-schedule" name="scanScheduleSeconds" type="number" min="300" placeholder="86400" /></div>
      </div>
      <div class="form-actions">
        <button class="btn primary" type="submit" data-testid="create-project">Create project</button>
        <span class="small-muted">Local repositories work too: <code>local:///absolute/path</code></span>
      </div>
    </form>
  </main>`;
  bindShell();
  const form = document.getElementById('new-project-form');
  document.getElementById('toggle-new').onclick = () => {
    form.style.display = form.style.display === 'none' ? 'block' : 'none';
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      const body = {
        name: form.name.value.trim(),
        repoUrl: form.repoUrl.value.trim() || undefined,
        branch: form.branch.value.trim() || 'main',
      };
      if (form.repoToken.value.trim()) body.repoToken = form.repoToken.value.trim();
      if (form.scanScheduleSeconds.value) body.scanScheduleSeconds = Number(form.scanScheduleSeconds.value);
      const project = await api('/api/projects', { method: 'POST', body });
      toast('Project created');
      location.hash = `#/projects/${encodeURIComponent(project.id)}`;
    } catch (err) {
      toast(err.message, true);
    }
  };
}

// ---------------------------------------------------------------------------
// Project overview
// ---------------------------------------------------------------------------

async function renderProject(projectId, active = 'overview', seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const overview = await api(`/api/projects/${encodeURIComponent(projectId)}/overview`);
  if (seq !== state.routeSeq) return;
  const f = overview.findings;
  const e = overview.errors;
  const lastScan = overview.lastScan;
  const totalSev = ['critical', 'high', 'medium', 'low'].reduce((sum, s) => sum + (f.bySeverity[s] ?? 0), 0);
  const sevBar = (s) => {
    const n = Number(f.bySeverity[s] ?? 0);
    const pct = totalSev > 0 ? Math.max(n > 0 ? 4 : 0, Math.round((n / totalSev) * 100)) : 0;
    const color = { critical: 'var(--critical)', high: 'var(--high)', medium: 'var(--medium)', low: 'var(--low)' }[s];
    return `<div class="sev-bar"><span>${esc(s)}</span><span class="track"><span class="fill" style="width:${esc(pct)}%;background:${esc(color)}"></span></span><b>${esc(n)}</b></div>`;
  };
  const latestIssue = e.latest;
  const scanDuration = lastScan?.startedAt && lastScan?.finishedAt ? (new Date(lastScan.finishedAt).getTime() - new Date(lastScan.startedAt).getTime()) / 1000 : null;
  const lastScanLine = lastScan
    ? `<dl class="kv">
        <dt>Status</dt><dd>${chip(lastScan.status)} &nbsp; ${esc(lastScan.trigger ?? 'manual')}${scanDuration !== null ? ` · ${scanDuration.toFixed(1)} s` : ''}</dd>
        <dt>Commit</dt><dd class="mono">${esc(shortSha(lastScan.commitSha))}</dd>
        <dt>Summary</dt><dd>${lastScan.summary ? `${esc(lastScan.summary.new)} new · ${esc(lastScan.summary.fixed)} fixed · ${esc(lastScan.summary.regressed)} regressed · ${esc(lastScan.summary.ignored)} ignored` : '—'}</dd>
        ${lastScan.scannerVersions ? `<dt>Scanners</dt><dd class="mono-small">${Object.entries(lastScan.scannerVersions).map(([k, v]) => `${esc(k)}&nbsp;${esc(String(v).replace(/^Version:\s*/, ''))}`).join('<br />')}</dd>` : ''}
        <dt>Finished</dt><dd>${esc(fmt(lastScan.finishedAt ?? lastScan.createdAt))}</dd>
      </dl>
      <div class="row" style="margin-top: 14px;"><a class="btn small" href="#/projects/${esc(projectId)}/scans" data-testid="scan-history-link">Scan history</a></div>`
    : `<p class="small-muted">No scan yet. Run Scan now to record the first pass over this repository.</p>`;
  const errorsCard = latestIssue
    ? `<div class="banner ember" style="margin-top: 16px;">
        <div>
          <div style="font-weight: 600; font-size: 13px;">${esc(latestIssue.title)}</div>
          <div class="small-muted" style="margin-top: 3px;"><span class="mono">${esc(latestIssue.culprit ?? 'unknown')}</span> · ${esc(latestIssue.eventCount)} events · last seen ${esc(fmt(latestIssue.lastSeenAt))}</div>
        </div>
      </div>
      <div class="row" style="margin-top: 12px;"><a class="btn small" href="#/issues/${esc(latestIssue.id)}" data-testid="open-latest-issue">Open issue</a><a class="btn small ghost" href="#/projects/${esc(projectId)}/errors">All errors</a></div>`
    : `<p class="small-muted" style="margin-top: 14px;">No open error issues. Send an event with the DSN to start grouping.</p>`;
  $app.innerHTML = `${topbar(active, projectId)}
  <main class="wrap" data-testid="project-page">
    <div class="page-head">
      <div>
        <p class="eyebrow">Project</p>
        <h1>${esc(project.name)}</h1>
        <p class="sub"><span class="mono">${esc(project.repoUrl ?? 'no repository configured')}</span> · branch <span class="mono">${esc(project.branch)}</span></p>
      </div>
      <div class="row">
        ${canOperate() ? `<button class="btn" id="rotate-key" data-testid="rotate-key">Rotate key</button>
        <button class="btn primary" id="scan-now" data-testid="scan-now">Scan now</button>` : '<span class="role-badge" data-testid="read-only-badge">read-only</span>'}
      </div>
    </div>
    <div class="grid two">
      <div class="stack">
        <section class="card watch-top">
          <p class="eyebrow watch">Before ship · security</p>
          <h2>Findings</h2>
          <div class="metric">
            <span class="stat findings" data-testid="open-findings">${esc(f.open)}</span>
            <span class="unit">open findings<br />${lastScan?.summary ? `${esc(lastScan.summary.total ?? f.open)} in latest scan` : 'no scan yet'}</span>
          </div>
          <div class="sev-bars">${['critical', 'high', 'medium', 'low'].map(sevBar).join('')}</div>
          <div class="stats-row" style="margin-top: 16px;">${Object.entries(f.byCategory).map(([k, v]) => `<span class="chip info">${esc(k)} ${esc(v)}</span>`).join(' ')}</div>
          <div class="row" style="margin-top: 14px;"><a class="btn small" href="#/projects/${esc(projectId)}/findings" data-testid="open-findings-link">Open findings</a></div>
        </section>
        <section class="card">
          <h2>Latest scan</h2>
          ${lastScanLine}
        </section>
      </div>
      <div class="stack">
        <section class="card ember-top">
          <p class="eyebrow ember">After ship · runtime</p>
          <h2>Errors</h2>
          <div class="metric">
            <span class="stat errors" data-testid="open-issues">${esc(e.unresolved)}</span>
            <span class="unit">open issues<br />${esc(e.events24h)} events · 24h · ${esc(e.new24h)} new · 24h</span>
          </div>
          ${errorsCard}
        </section>
        <section class="card">
          <h2>Sentry DSN</h2>
          <p class="small-muted" style="margin: 0 0 10px;">Paste into any Sentry SDK for this project. Release correlation matches the commit in the release tag.</p>
          <div class="dsn-box" id="dsn" data-testid="dsn">${esc(project.dsn ?? 'no key')}</div>
          <div class="row" style="margin-top: 10px;">
            <button class="btn small" id="copy-dsn" data-testid="copy-dsn">Copy DSN</button>
            <span class="small-muted">Envelope <span class="mono">POST /api/${esc(String(project.publicId ?? ''))}/envelope/</span> · store <span class="mono">/store/</span></span>
          </div>
        </section>
      </div>
    </div>
    <form class="card" id="project-settings" style="margin-top: 16px;">
      <h2>Project settings</h2>
      <div class="inline-form">
        <div><label for="edit-name">Name</label><input id="edit-name" type="text" value="${esc(project.name)}" /></div>
        <div><label for="edit-branch">Branch</label><input id="edit-branch" type="text" value="${esc(project.branch)}" /></div>
        <div class="full"><label for="edit-repo-url">Repository URL</label><input id="edit-repo-url" type="text" value="${esc(project.repoUrl ?? '')}" /></div>
        <div><label for="edit-schedule">Scan schedule in seconds (empty = manual)</label><input id="edit-schedule" type="number" min="300" value="${esc(project.scanScheduleSeconds ?? '')}" /></div>
        <div><label for="edit-repo-token">Repository token (${project.hasRepoToken ? 'saved, leave empty to keep' : 'optional, private repos'})</label><input id="edit-repo-token" type="password" autocomplete="off" /></div>
      </div>
      <div class="form-actions">
        ${canOperate() ? '<button class="btn primary" type="submit" data-testid="save-project">Save</button>' : ''}
        ${isOwner() ? '<button class="btn danger" type="button" id="delete-project" data-testid="delete-project">Delete project</button>' : ''}
      </div>
    </form>
  </main>`;
  bindShell();
  if (!canOperate()) {
    document.querySelectorAll('#project-settings input, #project-settings select, #project-settings textarea').forEach((el) => {
      el.disabled = true;
    });
  }
  document.getElementById('copy-dsn').onclick = async () => {
    try {
      await navigator.clipboard.writeText(project.dsn ?? '');
      toast('DSN copied');
    } catch {
      toast('Copy blocked by the browser', true);
    }
  };
  const rotateBtn = document.getElementById('rotate-key');
  if (rotateBtn) rotateBtn.onclick = async () => {
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/rotate-key`, { method: 'POST', body: {} });
      toast('Key rotated');
      renderProject(projectId);
    } catch (err) {
      toast(err.message, true);
    }
  };
  const scanBtn = document.getElementById('scan-now');
  if (scanBtn) scanBtn.onclick = async () => {
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/scans`, { method: 'POST', body: {} });
      toast('Scan queued');
      location.hash = `#/projects/${encodeURIComponent(projectId)}/scans`;
    } catch (err) {
      toast(err.message, true);
    }
  };
  const settingsForm = document.getElementById('project-settings');
  if (settingsForm && canOperate()) settingsForm.onsubmit = async (event) => {
    event.preventDefault();
    try {
      const body = {
        name: document.getElementById('edit-name').value.trim() || undefined,
        repoUrl: document.getElementById('edit-repo-url').value.trim() || null,
        branch: document.getElementById('edit-branch').value.trim() || 'main',
        scanScheduleSeconds: document.getElementById('edit-schedule').value ? Number(document.getElementById('edit-schedule').value) : null,
      };
      const repoToken = document.getElementById('edit-repo-token').value.trim();
      if (repoToken) body.repoToken = repoToken;
      await api(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'PATCH', body });
      toast('Saved');
      renderProject(projectId);
    } catch (err) {
      toast(err.message, true);
    }
  };
  const deleteBtn = document.getElementById('delete-project');
  if (deleteBtn) deleteBtn.onclick = async () => {
    if (!confirm(`Delete ${project.name} and all its findings and issues?`)) return;
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
      toast('Project deleted');
      location.hash = '#/';
    } catch (err) {
      toast(err.message, true);
    }
  };
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

async function renderFindings(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const filters = { status: '', severity: '', category: '' };
  $app.innerHTML = `${topbar('findings', projectId)}
  <main class="wrap" data-testid="findings-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.slug)}</p><h1>Findings</h1></div>
      <div class="row">
        <select id="filter-status" data-testid="filter-status" aria-label="Status filter" style="width: 140px;"><option value="">all statuses</option><option value="open">open</option><option value="ignored">ignored</option><option value="fixed">fixed</option></select>
        <select id="filter-severity" data-testid="filter-severity" aria-label="Severity filter" style="width: 140px;"><option value="">all severities</option><option value="critical">critical</option><option value="high">high</option><option value="medium">medium</option><option value="low">low</option><option value="info">info</option></select>
        <select id="filter-category" data-testid="filter-category" aria-label="Category filter" style="width: 150px;"><option value="">all categories</option><option value="secret">secret</option><option value="dependency">dependency</option><option value="sast">sast</option><option value="iac">iac</option><option value="container">container</option></select>
      </div>
    </div>
    <div class="card table-wrap"><table>
      <thead><tr><th>Severity</th><th>Finding</th><th>Category</th><th>Scanner</th><th>Location</th><th>Status</th></tr></thead>
      <tbody id="findings-body"></tbody>
    </table></div>
  </main>`;
  bindShell();
  const load = async () => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/findings?${params.toString()}`);
    if (seq !== state.routeSeq) return;
    const body = document.getElementById('findings-body');
    if (!body) return;
    body.innerHTML = data.findings.length
      ? data.findings.map((fl) => `<tr class="clickable" data-testid="finding-row" data-id="${esc(fl.id)}" data-rule="${esc(fl.ruleId)}">
          <td>${chip(fl.severity)}</td>
          <td><a href="#/findings/${esc(fl.id)}" style="color: inherit; font-weight: 500;">${esc(fl.title)}</a><div class="small-muted mono-small">${esc(fl.ruleId)}${fl.cve ? ' · ' + esc(fl.cve) : ''}</div></td>
          <td class="tiny">${esc(fl.category)}</td>
          <td class="tiny muted">${esc(fl.scanner)}</td>
          <td class="mono-small">${esc(fl.filePath ?? '—')}${fl.line ? ':' + esc(fl.line) : ''}${fl.packageName ? esc(fl.packageName + '@' + fl.packageVersion) : ''}</td>
          <td><span class="status ${esc(fl.status)}">${esc(fl.status)}</span></td>
        </tr>`).join('')
      : `<tr><td colspan="6"><div class="empty">No findings for this filter. Run a scan from the overview.</div></td></tr>`;
    document.querySelectorAll('[data-testid="finding-row"]').forEach((row) => {
      row.onclick = (event) => {
        if (event.target.closest('a')) return;
        location.hash = `#/findings/${encodeURIComponent(row.dataset.id)}`;
      };
    });
  };
  for (const id of ['filter-status', 'filter-severity', 'filter-category']) {
    const el = document.getElementById(id);
    el.onchange = () => {
      filters[id.replace('filter-', '')] = el.value;
      load();
    };
  }
  await load();
}

async function renderFinding(findingId, seq = state.routeSeq) {
  stopPolling();
  const detail = await api(`/api/findings/${encodeURIComponent(findingId)}`);
  if (seq !== state.routeSeq) return;
  const fl = detail.finding;
  $app.innerHTML = `${topbar('findings', fl.projectId)}
  <main class="wrap" data-testid="finding-page">
    <div class="page-head">
      <div>
        <p class="eyebrow"><a href="#/projects/${esc(fl.projectId)}/findings">Findings</a> · ${esc(fl.category)} · ${esc(fl.scanner)}</p>
        <h1>${esc(fl.title)}</h1>
        <p class="sub">${chip(fl.severity)} <span class="status ${esc(fl.status)}" style="margin-left: 6px;" data-testid="finding-status">${esc(fl.status)}</span> <span class="mono-small" style="margin-left: 8px;">${esc(fl.ruleId)}</span></p>
      </div>
    </div>
    <div class="grid side">
      <div>
        <div class="card">
          <h2>Detail</h2>
          <dl class="kv">
            <dt>File</dt><dd class="mono-small">${esc(fl.filePath ?? '—')}${fl.line ? ':' + esc(fl.line) : ''}</dd>
            ${fl.packageName ? `<dt>Package</dt><dd class="mono-small">${esc(fl.packageName)}@${esc(fl.packageVersion)}${fl.fixedVersion ? ' → fixed in ' + esc(fl.fixedVersion) : ''}</dd>` : ''}
            ${fl.cve ? `<dt>CVE</dt><dd class="mono-small">${esc(fl.cve)}</dd>` : ''}
            ${fl.cwe ? `<dt>CWE</dt><dd class="mono-small">${esc(fl.cwe)}</dd>` : ''}
            <dt>First seen</dt><dd>${esc(fmt(fl.firstSeenAt))}</dd>
            <dt>Last seen</dt><dd>${esc(fmt(fl.lastSeenAt))}</dd>
            ${fl.ignoreReason ? `<dt>Ignore reason</dt><dd>${esc(fl.ignoreReason)}${fl.ignoredUntil ? ' until ' + esc(fmt(fl.ignoredUntil)) : ''}</dd>` : ''}
            ${fl.fixedAt ? `<dt>Fixed at</dt><dd>${esc(fmt(fl.fixedAt))}</dd>` : ''}
          </dl>
          ${fl.description ? `<p style="margin-top: 14px; color: var(--mist);">${esc(fl.description)}</p>` : ''}
          <details style="margin-top: 14px;"><summary>Raw scanner record</summary><pre>${esc(JSON.stringify(fl.raw, null, 2))}</pre></details>
        </div>
        <div class="card">
          <h2>Error issues in the same files</h2>
          <div data-testid="related-issues">
          ${detail.relatedIssues.length
            ? detail.relatedIssues.map((i) => `<div class="spread" style="padding: 6px 0; border-bottom: 1px solid rgba(31,44,72,.6);">
                <div><a href="#/issues/${esc(i.id)}">${esc(i.title)}</a><div class="small-muted mono-small">${esc(i.culprit ?? '')} · ${esc(i.eventCount)} events</div></div>
                <span class="pill chip ${i.status === 'resolved' ? 'info' : 'critical'}" style="background:${i.status === 'resolved' ? '#2a3a5e' : 'rgba(229,72,77,.2)'}; color: var(--mist);">${esc(i.status)}</span>
              </div>`).join('')
            : '<div class="small-muted">No error issue mentions these files yet.</div>'}
          </div>
        </div>
      </div>
      <div>
        <div class="card">
          <h2>${fl.status === 'ignored' ? 'Ignored' : 'Ignore this finding'}</h2>
          ${
            fl.status === 'ignored'
              ? `<p class="small-muted">${esc(fl.ignoreReason ?? 'Ignored')}${fl.ignoredUntil ? ' until ' + esc(fmt(fl.ignoredUntil)) : ''}</p>
                 <button class="btn" id="unignore" data-testid="unignore-finding">Reopen finding</button>`
              : `<form id="ignore-form">
                   <label for="ignore-reason">Reason</label>
                   <input id="ignore-reason" type="text" placeholder="Accepted risk, compensating control…" required />
                   <label for="ignore-until">Until (optional)</label>
                   <input id="ignore-until" type="datetime-local" />
                   <div class="form-actions"><button class="btn ember" type="submit" data-testid="ignore-finding">Ignore</button></div>
                 </form>`
          }
        </div>
      </div>
    </div>
  </main>`;
  bindShell();
  if (!canOperate()) {
    const ignoreForm = document.getElementById('ignore-form');
    if (ignoreForm) ignoreForm.closest('.card').style.display = 'none';
    const reopen = document.getElementById('unignore');
    if (reopen) reopen.closest('.card').style.display = 'none';
  }
  const unignore = document.getElementById('unignore');
  if (unignore) {
    unignore.onclick = async () => {
      try {
        await api(`/api/findings/${encodeURIComponent(findingId)}/unignore`, { method: 'POST', body: {} });
        toast('Finding reopened');
        renderFinding(findingId);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
  const form = document.getElementById('ignore-form');
  if (form) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const untilValue = document.getElementById('ignore-until').value;
        const body = { reason: document.getElementById('ignore-reason').value.trim() };
        if (untilValue) body.until = new Date(untilValue).toISOString();
        await api(`/api/findings/${encodeURIComponent(findingId)}/ignore`, { method: 'POST', body });
        toast('Finding ignored');
        renderFinding(findingId);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
}

// ---------------------------------------------------------------------------
// Error issues
// ---------------------------------------------------------------------------

async function renderIssues(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  $app.innerHTML = `${topbar('errors', projectId)}
  <main class="wrap" data-testid="issues-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.slug)}</p><h1>Errors</h1></div>
      <select id="issue-status-filter" data-testid="issue-status-filter" aria-label="Issue status filter" style="width: 160px;"><option value="">all statuses</option><option value="unresolved">unresolved</option><option value="resolved">resolved</option><option value="ignored">ignored</option></select>
    </div>
    <div class="card table-wrap"><table>
      <thead><tr><th>Issue</th><th>Events</th><th>Release</th><th>Last seen</th><th>Status</th></tr></thead>
      <tbody id="issues-body"></tbody>
    </table></div>
    <p class="small-muted" style="margin-top: 12px;">Send events with the project DSN: <code>${esc(project.dsn ?? 'not available')}</code></p>
  </main>`;
  bindShell();
  const load = async () => {
    const status = document.getElementById('issue-status-filter')?.value ?? '';
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/issues${status ? '?status=' + encodeURIComponent(status) : ''}`);
    if (seq !== state.routeSeq) return;
    const body = document.getElementById('issues-body');
    if (!body) return;
    body.innerHTML = data.issues.length
      ? data.issues.map((i) => `<tr class="clickable" data-testid="issue-row" data-id="${esc(i.id)}">
          <td><a href="#/issues/${esc(i.id)}" style="color: inherit; font-weight: 500;">${esc(i.title)}</a><div class="small-muted mono-small">${esc(i.culprit ?? '')}</div></td>
          <td class="mono-small">${esc(i.eventCount)}</td>
          <td class="mono-small">${esc(i.releaseLast ?? '—')}</td>
          <td class="tiny muted">${esc(fmt(i.lastSeenAt))}</td>
          <td><span class="status ${esc(i.status)}">${esc(i.status)}</span></td>
        </tr>`).join('')
      : `<tr><td colspan="5"><div class="empty">No error events yet. Point a Sentry SDK at the project DSN on the overview.</div></td></tr>`;
    document.querySelectorAll('[data-testid="issue-row"]').forEach((row) => {
      row.onclick = (event) => {
        if (event.target.closest('a')) return;
        location.hash = `#/issues/${encodeURIComponent(row.dataset.id)}`;
      };
    });
  };
  document.getElementById('issue-status-filter').onchange = load;
  await load();
}

async function renderIssue(issueId, seq = state.routeSeq) {
  stopPolling();
  const detail = await api(`/api/issues/${encodeURIComponent(issueId)}`);
  if (seq !== state.routeSeq) return;
  const issue = detail.issue;
  const latest = detail.events[0];
  const parsed = latest?.parsed;
  const release = issue.releaseLast ?? parsed?.release ?? null;
  const scan = detail.releaseScan;
  $app.innerHTML = `${topbar('errors', issue.projectId)}
  <main class="wrap" data-testid="issue-page">
    <div class="page-head">
      <div>
        <p class="eyebrow"><a href="#/projects/${esc(issue.projectId)}/errors">Errors</a> · ${esc(issue.eventCount)} events</p>
        <h1>${esc(issue.title)}</h1>
        <p class="sub"><span class="status ${esc(issue.status)}" data-testid="issue-status">${esc(issue.status)}</span>${issue.culprit ? ' · ' + esc(issue.culprit) : ''}${release ? ' · release ' + esc(release) : ''}</p>
      </div>
      <div class="row">
        ${canOperate() ? (issue.status === 'resolved'
          ? `<button class="btn" id="resolve-issue" data-testid="resolve-issue">Reopen issue</button>`
          : `<button class="btn primary" id="resolve-issue" data-testid="resolve-issue">Resolve</button>`) : ''}
      </div>
    </div>
    ${
      scan
        ? `<div class="card" data-testid="release-correlation">
            <p class="eyebrow" style="color: var(--watch);">Same commit was scanned</p>
            <div class="spread">
              <div>
                <b class="mono-small">${esc(shortSha(scan.commitSha))}</b>
                <span class="muted"> · scanned ${esc(fmt(scan.finishedAt))}</span>
                <div class="stats-row">
                  <span><b>${esc(scan.summary?.new ?? 0)}</b> new findings in that scan</span>
                  <span><b>${esc(Object.values(scan.currentFindingsBySeverity ?? {}).reduce((a, b) => a + b, 0))}</b> findings in the project now</span>
                </div>
              </div>
              <a class="btn small" href="#/projects/${esc(issue.projectId)}/findings">Open findings</a>
            </div>
          </div>`
        : detail.correlatedCommit
          ? `<div class="card" data-testid="release-correlation"><p class="eyebrow">Release</p><span class="small-muted">Commit <code>${esc(detail.correlatedCommit)}</code> has no finished scan yet.</span></div>`
          : ''
    }
    <div class="grid side" style="margin-top: 16px;">
      <div>
        <div class="card">
          <h2>Stack trace</h2>
          ${
            parsed?.frames?.length
              ? parsed.frames.map((fr) => `<div class="stack-frame">
                  <span>${esc(fr.fn ?? '<anonymous>')}</span>
                  <span class="mono-small">${esc(fr.file ?? '—')}${fr.line ? ':' + esc(fr.line) : ''}</span>
                  <span class="muted">${fr.inApp ? 'app' : 'dep'}</span>
                </div>`).join('')
              : '<div class="small-muted">No stack frames in the latest event.</div>'
          }
        </div>
        ${
          parsed?.breadcrumbs?.length
            ? `<div class="card"><h2>Breadcrumbs</h2><pre>${esc(JSON.stringify(parsed.breadcrumbs, null, 2))}</pre></div>`
            : ''
        }
        <div class="card">
          <h2>Findings in the same files</h2>
          <div data-testid="related-findings">
          ${
            detail.relatedFindings.length
              ? detail.relatedFindings.map((f) => `<div class="spread" style="padding: 6px 0; border-bottom: 1px solid rgba(31,44,72,.6);">
                  <div>${chip(f.severity)} <a href="#/findings/${esc(f.id)}">${esc(f.title)}</a><div class="small-muted mono-small">${esc(f.filePath ?? '')}${f.line ? ':' + esc(f.line) : ''}</div></div>
                  <span class="status ${esc(f.status)}">${esc(f.status)}</span>
                </div>`).join('')
              : '<div class="small-muted">No finding in the files of these frames.</div>'
          }
          </div>
        </div>
      </div>
      <div>
        <div class="card">
          <h2>Event details</h2>
          <dl class="kv">
            <dt>First seen</dt><dd>${esc(fmt(issue.firstSeenAt))}</dd>
            <dt>Last seen</dt><dd>${esc(fmt(issue.lastSeenAt))}</dd>
            <dt>Release first</dt><dd class="mono-small">${esc(issue.releaseFirst ?? '—')}</dd>
            <dt>Release last</dt><dd class="mono-small">${esc(issue.releaseLast ?? '—')}</dd>
            <dt>Environment</dt><dd class="mono-small">${esc(latest?.environment ?? '—')}</dd>
            <dt>Level</dt><dd class="mono-small">${esc(latest?.level ?? issue.level)}</dd>
            <dt>Files</dt><dd class="mono-small">${esc(issue.files.join(', ') || '—')}</dd>
          </dl>
          ${parsed?.tags && Object.keys(parsed.tags).length ? `<h2 style="margin-top:16px;">Tags</h2><div class="row">${Object.entries(parsed.tags).map(([k, v]) => `<span class="chip info mono-small">${esc(k)}=${esc(v)}</span>`).join('')}</div>` : ''}
        </div>
        ${latest ? `<div class="card"><h2>Latest event JSON</h2><details><summary>event ${esc(latest.eventId)}</summary><pre>${esc(JSON.stringify(latest.payload, null, 2))}</pre></details></div>` : ''}
      </div>
    </div>
  </main>`;
  bindShell();
  const btn = document.getElementById('resolve-issue');
  if (!btn) return;
  btn.onclick = async () => {
    const next = issue.status === 'resolved' ? 'unresolved' : 'resolved';
    try {
      await api(`/api/issues/${encodeURIComponent(issueId)}`, { method: 'PATCH', body: { status: next } });
      toast(next === 'resolved' ? 'Issue resolved' : 'Issue reopened');
      renderIssue(issueId);
    } catch (err) {
      toast(err.message, true);
    }
  };
}

// ---------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------

async function renderScans(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const load = async () => {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/scans`);
    if (seq !== state.routeSeq) return;
    const body = document.getElementById('scans-body');
    if (!body) return;
    body.innerHTML = data.scans.length
      ? data.scans.map((s) => `<tr data-testid="scan-row" data-status="${esc(s.status)}" data-commit="${esc(s.commitSha ?? '')}">
          <td><span class="status ${esc(s.status)}">${esc(s.status)}</span></td>
          <td class="mono-small">${esc(shortSha(s.commitSha))}</td>
          <td class="tiny muted">${esc(s.trigger)}${s.trigger === 'ci' ? ` · <a href="#/projects/${esc(projectId)}/gates/${esc(s.id)}" data-testid="scan-gate-link">Gate run</a>` : ''}</td>
          <td class="mono-small">${s.summary ? `new ${esc(s.summary.new)} · fixed ${esc(s.summary.fixed)} · regressed ${esc(s.summary.regressed)}` : '—'}</td>
          <td class="tiny muted">${esc(fmt(s.startedAt ?? s.createdAt))}</td>
          <td class="tiny" style="color: #ff9a9d;">${esc(s.error ?? '')}</td>
        </tr>`).join('')
      : `<tr><td colspan="6"><div class="empty">No scan yet. Press “Scan now” on the overview.</div></td></tr>`;
    const active = data.scans.some((s) => s.status === 'queued' || s.status === 'running');
    if (!active) stopPolling();
  };
  $app.innerHTML = `${topbar('scans', projectId)}
  <main class="wrap" data-testid="scans-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.slug)}</p><h1>Scans</h1></div>
      ${canOperate() ? '<button class="btn primary" id="scan-again" data-testid="scan-now">Scan now</button>' : ''}
    </div>
    <div class="card table-wrap"><table>
      <thead><tr><th>Status</th><th>Commit</th><th>Trigger</th><th>Summary</th><th>Started</th><th>Error</th></tr></thead>
      <tbody id="scans-body"></tbody>
    </table></div>
  </main>`;
  bindShell();
  const scanAgain = document.getElementById('scan-again');
  if (scanAgain) scanAgain.onclick = async () => {
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/scans`, { method: 'POST', body: {} });
      toast('Scan queued');
      await load();
    } catch (err) {
      toast(err.message, true);
    }
  };
  await load();
  const hasActive = !!document.querySelector('[data-testid="scan-row"][data-status="queued"], [data-testid="scan-row"][data-status="running"]');
  if (hasActive) state.pollTimer = setInterval(load, 1500);
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

async function renderImages(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  $app.innerHTML = `${topbar('images', projectId)}
  <main class="wrap" data-testid="images-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.slug)}</p><h1>Container images</h1><p class="sub">Remote registry images scanned with Trivy for OS and language package vulnerabilities.</p></div>
    </div>
    <div class="card" style="margin-bottom: 18px;">
      <h2 style="margin-top: 0;">Add image target</h2>
      <form id="image-form" data-testid="image-form" class="row" style="gap: 10px; flex-wrap: wrap; align-items: flex-end;">
        <label style="flex: 2; min-width: 220px;">Image reference<input id="image-ref" data-testid="image-ref" placeholder="nginx:1.25 or ghcr.io/org/app@sha256:…" required></label>
        <label style="flex: 1; min-width: 140px;">Name (optional)<input id="image-name" placeholder="nginx-prod"></label>
        <label style="flex: 1; min-width: 140px;">Registry username<input id="registry-username" autocomplete="off"></label>
        <label style="flex: 1; min-width: 140px;">Registry token<input id="registry-token" type="password" autocomplete="new-password"></label>
        <button class="btn primary" type="submit" data-testid="image-add">Add image</button>
      </form>
    </div>
    <div class="card table-wrap"><table>
      <thead><tr><th>Image</th><th>Selector</th><th>Last scan</th><th>Open findings</th><th></th></tr></thead>
      <tbody id="images-body"></tbody>
    </table></div>
    <div class="card" style="margin-top: 18px;" data-testid="digest-gate-card">
      <h2>Gate an image digest</h2>
      <p class="small-muted">Compare an immutable <code>sha256:…</code> reference with the latest completed non-CI scan of an image target. CI gate scans do not persist findings.</p>
      ${canOperate() ? `<form id="digest-form" class="row" style="gap:10px; flex-wrap:wrap; align-items:flex-end;">
        <label style="flex:1; min-width:170px;">Image target<select id="digest-target" data-testid="digest-target"></select></label>
        <label style="flex:2; min-width:320px;">Image digest<input id="digest-value" data-testid="digest-value" placeholder="sha256:<64 lowercase hex>" spellcheck="false" required></label>
        <button class="btn primary" type="submit" data-testid="digest-gate-submit">Gate digest</button>
      </form>` : '<p class="small-muted" data-testid="digest-readonly">Only owners and maintainers can run an image digest gate.</p>'}
      <div id="digest-result" data-testid="digest-result" style="margin-top: 14px;"></div>
    </div>
  </main>`;
  bindShell();
  if (!canOperate()) {
    const imageForm = document.getElementById('image-form');
    if (imageForm) imageForm.closest('.card').style.display = 'none';
  }
  const load = async () => {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/targets`);
    if (seq !== state.routeSeq) return;
    const body = document.getElementById('images-body');
    if (!body) return;
    const images = data.targets.filter((t) => t.kind === 'image');
    body.innerHTML = images.length
      ? images.map((t) => {
          const scan = t.lastScan;
          return `<tr data-testid="image-row" data-id="${esc(t.id)}" data-image="${esc(t.imageRef ?? '')}">
            <td><strong>${esc(t.name)}</strong><div class="small-muted mono-small">${esc(t.imageRef ?? '')}</div></td>
            <td class="mono-small">${esc(t.selectorKind ?? 'tag')} ${esc(t.selectorValue ?? '')}</td>
            <td>${scan ? `<span class="status ${esc(scan.status)}">${esc(scan.status)}</span><div class="small-muted mono-small">${esc(scan.imageDigest ? shortSha(scan.imageDigest) : fmt(scan.finishedAt ?? scan.createdAt))}</div>${scan.status === 'failed' ? '<div class="tiny" style="color: #ff9a9d;">Scan failed</div>' : ''}` : '<span class="muted tiny">never</span>'}</td>
            <td>${t.openFindings === undefined ? '—' : `<a href="#/projects/${esc(projectId)}/findings" style="color: inherit;">${esc(t.openFindings)}</a>`}</td>
            <td class="row" style="gap: 8px; justify-content: flex-end;">
              ${canOperate() ? `<button class="btn small" data-action="scan" data-id="${esc(t.id)}" data-testid="image-scan">Scan</button>
              <button class="btn small ghost" data-action="delete" data-id="${esc(t.id)}" data-testid="image-delete">Delete</button>` : ''}
            </td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="5"><div class="empty">No image targets yet. Add a registry image above.</div></td></tr>`;
    body.querySelectorAll('[data-action="scan"]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/projects/${encodeURIComponent(projectId)}/scans`, { method: 'POST', body: { targetId: btn.dataset.id } });
          toast('Image scan queued');
          await load();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
    body.querySelectorAll('[data-action="delete"]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('Delete this image target and its findings?')) return;
        try {
          await api(`/api/targets/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
          toast('Image target deleted');
          await load();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
    const active = images.some((t) => t.lastScan && (t.lastScan.status === 'queued' || t.lastScan.status === 'running'));
    if (!active) stopPolling();
    const select = document.getElementById('digest-target');
    if (select) {
      const keep = select.value;
      select.innerHTML = images.length
        ? images.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} · ${esc(t.imageRef ?? '')}</option>`).join('')
        : '<option value="">No image targets</option>';
      if (keep && images.some((t) => t.id === keep)) select.value = keep;
    }
  };
  const digestForm = document.getElementById('digest-form');
  if (digestForm) {
    digestForm.onsubmit = async (event) => {
      event.preventDefault();
      const targetId = document.getElementById('digest-target').value;
      const digest = document.getElementById('digest-value').value.trim();
      const result = document.getElementById('digest-result');
      result.innerHTML = '<p class="small-muted">Scanning digest…</p>';
      try {
        const data = await api(`/api/projects/${encodeURIComponent(projectId)}/gate`, { method: 'POST', body: { targetId, digest } });
        const gate = data.gate;
        const findings = (gate.findings ?? []).filter((f) => f.blocking);
        result.innerHTML = `<div class="card" style="margin:0;" data-testid="digest-gate-result">
          <div class="spread" style="gap:10px; align-items:flex-start;"><div><span class="role-badge ${gate.passed ? 'ok' : 'fail'}" data-testid="digest-verdict">${gate.passed ? 'passed' : 'failed'}</span> <strong>${esc(gate.passed ? 'No blocking findings' : `${findings.length} blocking finding${findings.length === 1 ? '' : 's'}`)}</strong><div class="small-muted mono-small" style="margin-top:4px;">${esc(data.target?.name ?? targetId)} · ${esc(data.scan?.imageDigest ?? digest)}</div></div><a class="btn small" href="#/projects/${esc(projectId)}/gates/${esc(data.scan?.id)}" data-testid="digest-gate-run-link">Open gate run</a></div>
          <div class="small-muted" style="margin-top:10px;">Policy <code>${esc(gate.failOn)}</code> · ${esc(gate.counts?.blocking ?? 0)} blocking · ${esc(gate.counts?.new ?? 0)} new · ${esc(gate.counts?.regressed ?? 0)} regressed. Baseline findings unchanged. CI findings are not persisted.</div>
          ${findings.length ? `<div style="margin-top:10px;">${findings.slice(0, 10).map((f) => `<div class="small" style="padding:5px 0; border-top:1px solid rgba(31,44,72,.6);"><span class="role-badge fail">${esc(f.severity)}</span> <b>${esc(f.ruleId)}</b> · ${esc(f.title)} <span class="mono-small">${esc(f.filePath ?? f.packageName ?? '')}</span></div>`).join('')}</div>` : ''}
        </div>`;
        toast(`Image gate ${gate.passed ? 'passed' : 'failed'}`);
      } catch (err) {
        result.innerHTML = `<div class="small" style="color:#FFD5D6;" data-testid="digest-gate-error">${esc(err.message)}</div>`;
        toast(err.message, true);
      }
    };
  }
  document.getElementById('image-form').onsubmit = async (event) => {
    event.preventDefault();
    const body = {
      imageRef: document.getElementById('image-ref').value.trim(),
      name: document.getElementById('image-name').value.trim() || undefined,
      registryUsername: document.getElementById('registry-username').value.trim() || undefined,
      registryToken: document.getElementById('registry-token').value.trim() || undefined,
    };
    try {
      await api(`/api/projects/${encodeURIComponent(projectId)}/targets`, { method: 'POST', body });
      document.getElementById('image-form').reset();
      toast('Image target added');
      await load();
    } catch (err) {
      toast(err.message, true);
    }
  };
  await load();
  if (document.querySelector('[data-testid="image-row"] .status.queued, [data-testid="image-row"] .status.running')) {
    state.pollTimer = setInterval(load, 1500);
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

async function renderSettings(seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const [settings, tokens, alerts, deliveries] = await Promise.all([
    api('/api/settings'),
    api('/api/tokens'),
    api('/api/alerts'),
    api('/api/alert-deliveries'),
  ]);
  if (seq !== state.routeSeq) return;
  const smtp = settings.smtp;
  const projectOptions = (selected) =>
    `<option value="">All projects</option>${state.projects.map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}`;
  $app.innerHTML = `${topbar('settings')}
  <main class="wrap" data-testid="settings-page">
    <div class="page-head"><div><p class="eyebrow">Settings</p><h1>Instance</h1></div></div>
    <div class="grid side">
      <div>
        <div class="card">
          <h2>Alerts</h2>
          <div data-testid="alerts-list">
          ${
            alerts.alerts.length
              ? alerts.alerts.map((a) => `<div class="spread" style="padding: 8px 0; border-bottom: 1px solid rgba(31,44,72,.6);">
                  <div><b>${esc(a.name)}</b> <span class="chip info tiny">${esc(a.type)}</span><div class="small-muted mono-small">${esc(a.target || (a.hasTarget ? 'target stored encrypted' : ''))} · ${esc(a.events.join(', '))}</div></div>
                  <div class="row">
                    <button class="btn small" data-testid="test-alert" data-id="${esc(a.id)}">Test</button>
                    <button class="btn small danger" data-testid="delete-alert" data-id="${esc(a.id)}">Delete</button>
                  </div>
                </div>`).join('')
              : '<div class="small-muted">No alerts yet. Add a webhook or an email target below.</div>'
          }
          </div>
          <form id="alert-form" data-testid="alert-form" style="margin-top: 14px;">
            <div class="inline-form">
              <div><label for="alert-name">Name</label><input id="alert-name" type="text" placeholder="on-call webhook" required /></div>
              <div><label for="alert-type">Type</label><select id="alert-type"><option value="webhook">webhook</option><option value="slack">slack</option><option value="discord">discord</option><option value="email">email</option></select></div>
              <div class="full"><label for="alert-target">Target URL or email</label><input id="alert-target" type="text" placeholder="https://hooks.example.com/evenfall" required /></div>
              <div><label for="alert-project">Scope</label><select id="alert-project">${projectOptions(null)}</select></div>
              <div><label for="alert-secret">Signing secret (webhook, optional)</label><input id="alert-secret" type="password" autocomplete="off" /></div>
            </div>
            <div class="form-actions"><button class="btn primary" type="submit" data-testid="create-alert">Add alert</button></div>
          </form>
        </div>
        <div class="card">
          <h2>Delivery log</h2>
          ${
            deliveries.deliveries.length
              ? `<div class="table-wrap"><table><thead><tr><th>Event</th><th>Subject</th><th>Status</th><th>Attempts</th><th>When</th></tr></thead><tbody>
                ${deliveries.deliveries.slice(0, 20).map((d) => `<tr><td class="tiny">${esc(d.eventType)}</td><td class="tiny">${esc(d.subject)}</td><td class="mono-small">${d.status ?? 0}${d.error ? ' · ' + esc(d.error) : ''}</td><td class="mono-small">${d.attempts}</td><td class="tiny muted">${esc(fmt(d.sentAt ?? d.createdAt))}</td></tr>`).join('')}
              </tbody></table></div>`
              : '<div class="small-muted">No delivery yet.</div>'
          }
        </div>
      </div>
      <div>
        <div class="card">
          <h2>SMTP</h2>
          <form id="smtp-form">
            <div class="inline-form">
              <div><label for="smtp-host">Host</label><input id="smtp-host" type="text" value="${esc(smtp?.host ?? '')}" /></div>
              <div><label for="smtp-port">Port</label><input id="smtp-port" type="number" value="${esc(smtp?.port ?? 587)}" /></div>
              <div><label for="smtp-from">From</label><input id="smtp-from" type="text" value="${esc(smtp?.from ?? 'evenfall@example.com')}" /></div>
              <div><label for="smtp-user">User</label><input id="smtp-user" type="text" value="${esc(smtp?.user ?? '')}" /></div>
              <div class="full"><label for="smtp-pass">Password ${smtp?.passSet ? '(saved, leave empty to keep)' : ''}</label><input id="smtp-pass" type="password" autocomplete="new-password" /></div>
              <div class="full"><label class="pill-toggle"><input id="smtp-secure" type="checkbox" ${smtp?.secure ? 'checked' : ''} /> TLS on connect (port 465)</label></div>
            </div>
            <div class="form-actions"><button class="btn" type="submit" data-testid="save-smtp">Save SMTP</button></div>
          </form>
        </div>
        <div class="card">
          <h2>Event retention</h2>
          <form id="retention-form" class="row">
            <label for="retention-days" class="small-muted" style="margin: 0;">Event retention in days</label>
            <input id="retention-days" type="number" min="1" max="3650" value="${esc(settings.retentionDays)}" style="width: 110px;" />
            <button class="btn small" type="submit" data-testid="save-retention">Save</button>
          </form>
        </div>
        <div class="card">
          <h2>API tokens</h2>
          <div data-testid="tokens-list">
          ${
            tokens.tokens.length
              ? tokens.tokens.map((t) => `<div class="spread" style="padding: 6px 0; border-bottom: 1px solid rgba(31,44,72,.6);">
                  <div><b>${esc(t.name)}</b><div class="small-muted mono-small">${t.projectId ? esc(state.projects.find((p) => p.id === t.projectId)?.name ?? t.projectId) : 'all projects'} · last used ${esc(t.lastUsedAt ? fmt(t.lastUsedAt) : 'never')}</div></div>
                  <button class="btn small danger" data-testid="delete-token" data-id="${esc(t.id)}">Revoke</button>
                </div>`).join('')
              : '<div class="small-muted">No API token yet.</div>'
          }
          </div>
          <form id="token-form" style="margin-top: 12px;">
            <label for="token-name">Token name</label>
            <input id="token-name" type="text" placeholder="ci scan" required />
            <label for="token-project">Scope</label>
            <select id="token-project">${projectOptions(null)}</select>
            <div class="form-actions"><button class="btn" type="submit" data-testid="create-token">Create token</button></div>
          </form>
          <div id="token-result" data-testid="token-result" style="margin-top: 12px;"></div>
        </div>
      </div>
    </div>
  </main>`;
  bindShell();

  document.getElementById('alert-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      const body = {
        name: document.getElementById('alert-name').value.trim(),
        type: document.getElementById('alert-type').value,
        target: document.getElementById('alert-target').value.trim(),
      };
      const projectId = document.getElementById('alert-project').value;
      if (projectId) body.projectId = projectId;
      const secret = document.getElementById('alert-secret').value;
      if (secret) body.secret = secret;
      await api('/api/alerts', { method: 'POST', body });
      toast('Alert added');
      renderSettings();
    } catch (err) {
      toast(err.message, true);
    }
  };
  document.querySelectorAll('[data-testid="delete-alert"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/alerts/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        toast('Alert removed');
        renderSettings();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  document.querySelectorAll('[data-testid="test-alert"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/alerts/${encodeURIComponent(btn.dataset.id)}/test`, { method: 'POST', body: {} });
        toast('Test alert queued');
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  document.getElementById('smtp-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      const body = {
        smtp: {
          host: document.getElementById('smtp-host').value.trim(),
          port: Number(document.getElementById('smtp-port').value),
          from: document.getElementById('smtp-from').value.trim(),
          user: document.getElementById('smtp-user').value.trim(),
          secure: document.getElementById('smtp-secure').checked,
        },
      };
      const pass = document.getElementById('smtp-pass').value;
      if (pass) body.smtp.pass = pass;
      await api('/api/settings', { method: 'PUT', body });
      toast('SMTP saved');
      renderSettings();
    } catch (err) {
      toast(err.message, true);
    }
  };
  document.getElementById('retention-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      await api('/api/settings', { method: 'PUT', body: { retentionDays: Number(document.getElementById('retention-days').value) } });
      toast('Retention saved');
    } catch (err) {
      toast(err.message, true);
    }
  };
  document.getElementById('token-form').onsubmit = async (event) => {
    event.preventDefault();
    try {
      const body = { name: document.getElementById('token-name').value.trim() };
      const projectId = document.getElementById('token-project').value;
      if (projectId) body.projectId = projectId;
      const created = await api('/api/tokens', { method: 'POST', body });
      await renderSettings();
      const box = document.getElementById('token-result');
      if (box) {
        box.innerHTML = `<div class="small-muted">Copy this token now. It is shown once.</div><div class="dsn-box" data-testid="token-value">${esc(created.token)}</div>`;
      }
      toast('Token created');
    } catch (err) {
      toast(err.message, true);
    }
  };
  document.querySelectorAll('[data-testid="delete-token"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/tokens/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        toast('Token revoked');
        renderSettings();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
}

// ---------------------------------------------------------------------------
// Invitations, team, gate (v0.3)
// ---------------------------------------------------------------------------

async function renderInvite(token) {
  stopPolling();
  let invite;
  try {
    invite = await api(`/api/invitations/${encodeURIComponent(token)}`);
  } catch (err) {
    $app.innerHTML = `<div class="auth-wrap"><div class="auth-card"><div class="brand">${markSvg(28)}<span>evenfall</span></div><h1>Invitation unavailable</h1><p class="sub">${esc(err.message)}</p><a class="btn" href="#/login">Go to sign in</a></div></div>`;
    return;
  }
  $app.innerHTML = `<div class="auth-wrap"><div class="auth-card">
    <div class="brand">${markSvg(28)}<span>evenfall</span></div>
    <p class="tagline">You were invited as <b>${esc(invite.role)}</b>.</p>
    <h1>Join the workspace</h1>
    <form id="invite-form" data-testid="invite-accept-form">
      <label for="invite-name">Name</label>
      <input id="invite-name" name="name" type="text" autocomplete="name" required />
      <label for="invite-email">Email</label>
      <input id="invite-email" name="email" type="email" autocomplete="username" value="${esc(invite.emailLabel ?? '')}" ${invite.emailLabel ? 'readonly' : ''} required />
      <label for="invite-password">Password</label>
      <input id="invite-password" name="password" type="password" autocomplete="new-password" minlength="8" required />
      <div class="error-text" id="invite-error"></div>
      <button class="btn primary" type="submit" data-testid="invite-accept" style="width: 100%; justify-content: center;">Create account</button>
    </form>
    <p class="small-muted" style="margin-top: 14px;">This invitation is single use and expires ${esc(fmt(invite.expiresAt))}.</p>
  </div></div>`;
  const form = document.getElementById('invite-form');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const errorBox = document.getElementById('invite-error');
    errorBox.textContent = '';
    try {
      const data = await api(`/api/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: { name: form.name.value.trim(), email: form.email.value.trim(), password: form.password.value },
      });
      state.user = data.user;
      await refreshProjects();
      location.hash = '#/';
      await renderRoute();
    } catch (err) {
      errorBox.textContent = err.message;
    }
  };
}

function auditLabel(action) {
  return ({
    'auth.setup': 'set up the workspace',
    'auth.signed_in': 'signed in',
    'invite.created': 'created an invitation',
    'invite.revoked': 'revoked an invitation',
    'invite.accepted': 'accepted an invitation',
    'member.role_changed': 'changed a member role',
    'member.removed': 'removed a member',
    'gate.policy_changed': 'changed gate policy',
    'project.access_mode_changed': 'changed project access',
    'project.member_granted': 'granted project access',
    'project.member_changed': 'changed project grant',
    'project.member_revoked': 'revoked project access',
  })[action] ?? action;
}

async function renderTeam(seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const data = await api('/api/team');
  if (seq !== state.routeSeq) return;
  const owners = data.members.filter((m) => m.role === 'owner').length;
  const owner = isOwner();
  $app.innerHTML = `${topbar('team')}
  <main class="wrap" data-testid="team-page">
    <div class="page-head">
      <div><p class="eyebrow">Workspace</p><h1>Team</h1><p class="sub">Everyone in this workspace shares the projects. Roles decide what they can change.</p></div>
    </div>
    <div class="grid side">
      <div class="stack">
        <div class="card table-wrap" style="padding:0;">
          <div style="padding:18px 20px 8px;"><h2 style="margin:0;">Members</h2><p class="sub">Owners manage access; maintainers run scans and triage; viewers read.</p></div>
          <table><thead><tr><th>Person</th><th>Email</th><th>Role</th><th></th></tr></thead>
          <tbody>${data.members.map((m) => {
            const lastOwner = m.role === 'owner' && owners <= 1;
            const label = m.name || m.email;
            return `<tr data-testid="member-row" data-email="${esc(m.email)}">
              <td><strong>${esc(label)}</strong>${m.id === state.user.id ? '<div class="small-muted">You</div>' : ''}</td>
              <td class="small-muted">${esc(m.email)}</td>
              <td>${owner
                ? `<select data-testid="member-role" data-id="${esc(m.id)}" style="width: 140px;" ${lastOwner ? 'disabled title="The last owner cannot be demoted"' : ''}>
                    ${['owner', 'maintainer', 'viewer'].map((r) => `<option value="${r}" ${m.role === r ? 'selected' : ''}>${r}</option>`).join('')}
                  </select>${lastOwner ? '<div class="small-muted" style="margin-top: 4px;">Last owner is protected.</div>' : ''}`
                : `<span class="role-badge">${esc(m.role)}</span>`}</td>
              <td>${owner && !lastOwner ? `<button class="btn small danger" data-testid="member-remove" data-id="${esc(m.id)}" data-email="${esc(m.email)}">Remove</button>` : ''}</td>
            </tr>`;
          }).join('')}</tbody></table>
        </div>
        <div class="card">
          <h2>Pending invitations</h2>
          <div data-testid="invite-list">
            ${data.invitations.length
              ? data.invitations.map((i) => `<div class="spread" data-testid="invite-row" style="padding: 8px 0; border-bottom: 1px solid rgba(31,44,72,.6);">
                  <div><span class="role-badge">${esc(i.role)}</span> ${esc(i.emailLabel ?? 'any email')}<div class="small-muted">expires ${esc(fmt(i.expiresAt))}</div></div>
                  ${owner ? `<button class="btn small danger" data-testid="invite-revoke" data-id="${esc(i.id)}">Revoke</button>` : ''}
                </div>`).join('')
              : '<div class="small-muted">No pending invitations.</div>'}
          </div>
          <p class="small-muted" style="margin: 12px 0 0;">Invites are single-use links. No email server is required.</p>
        </div>
        <div class="card">
          <h2>Recent access activity</h2>
          <div data-testid="audit-list">
            ${data.audit.length ? data.audit.slice(0, 20).map((a) => `<div class="spread" style="padding: 5px 0; gap: 10px;">
              <span class="small"><b>${esc(a.actorName || a.actorEmail || 'someone')}</b> ${esc(auditLabel(a.action))}${a.detail?.projectName ? ` · ${esc(a.detail.projectName)}` : ''}${a.subjectEmail ? ` · ${esc(a.subjectEmail)}` : ''}${a.detail?.role ? ` · ${esc(a.detail.role)}` : ''}${a.detail?.to ? ` → ${esc(a.detail.to)}` : ''}</span>
              <span class="tiny muted">${esc(fmt(a.createdAt))}</span>
            </div>`).join('') : '<div class="small-muted">No activity yet.</div>'}
          </div>
        </div>
      </div>
      <div class="stack">
        ${owner ? `<div class="card">
          <h2>Invite someone</h2>
          <form id="invite-form" data-testid="invite-form">
            <label for="invite-email">For (optional email label)</label>
            <input id="invite-email" type="email" placeholder="ops@example.com" />
            <label for="invite-role">Role</label>
            <select id="invite-role"><option value="viewer">viewer</option><option value="maintainer">maintainer</option></select>
            <label for="invite-expires">Link expires</label>
            <select id="invite-expires"><option value="168">In 7 days</option><option value="24">In 24 hours</option><option value="720">In 30 days</option></select>
            <div class="form-actions"><button class="btn primary" type="submit" data-testid="invite-create">Create invite link</button></div>
          </form>
          <div id="invite-result" data-testid="invite-result" style="margin-top: 12px;"></div>
          <p class="small-muted" style="margin: 12px 0 0;">Owner is granted by promotion, not by link. Only a hash is stored.</p>
        </div>` : `<div class="card"><h2>Access</h2><p class="small-muted">Only owners can invite or change members. You can see the roster and recent activity.</p></div>`}
      </div>
    </div>
  </main>`;
  bindShell();
  document.querySelectorAll('[data-testid="member-role"]').forEach((select) => {
    select.onchange = async () => {
      try {
        await api(`/api/team/members/${encodeURIComponent(select.dataset.id)}/role`, { method: 'PATCH', body: { role: select.value } });
        toast('Role updated');
        await renderTeam();
      } catch (err) {
        toast(err.message, true);
        await renderTeam();
      }
    };
  });
  document.querySelectorAll('[data-testid="member-remove"]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm(`Remove ${btn.dataset.email} from the workspace?`)) return;
      try {
        await api(`/api/team/members/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        toast('Member removed');
        await renderTeam();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  document.querySelectorAll('[data-testid="invite-revoke"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/team/invitations/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        toast('Invitation revoked');
        await renderTeam();
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  const inviteForm = document.getElementById('invite-form');
  if (inviteForm) {
    inviteForm.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const body = {
          role: document.getElementById('invite-role').value,
          expiresInHours: Number(document.getElementById('invite-expires').value),
        };
        const emailLabel = document.getElementById('invite-email').value.trim();
        if (emailLabel) body.emailLabel = emailLabel;
        const created = await api('/api/team/invitations', { method: 'POST', body });
        const box = document.getElementById('invite-result');
        box.innerHTML = `<div class="dsn-box" data-testid="invite-link">${esc(created.inviteUrl)}</div><div class="row" style="margin-top: 8px;"><button class="btn small" type="button" id="copy-invite" data-testid="copy-invite">Copy link</button><span class="small-muted">Single-use link for ${esc(created.role)}.</span></div>`;
        document.getElementById('copy-invite').onclick = async () => {
          try {
            await navigator.clipboard.writeText(created.inviteUrl);
            toast('Invite link copied');
          } catch {
            toast('Select and copy the link', true);
          }
        };
        toast('Invitation created');
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
}

function defaultExpiryLocal() {
  const d = new Date(Date.now() + 30 * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function renderGate(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const [policy, ignores, scans, team] = await Promise.all([
    api(`/api/projects/${encodeURIComponent(projectId)}/gate-policy`),
    api(`/api/projects/${encodeURIComponent(projectId)}/finding-ignores`),
    api(`/api/projects/${encodeURIComponent(projectId)}/scans`),
    api('/api/team'),
  ]);
  if (seq !== state.routeSeq) return;
  const latestCi = scans.scans.find((s) => s.trigger === 'ci' && s.gate) ?? scans.scans.find((s) => s.trigger === 'ci');
  const owner = isOwner();
  const policies = [
    ['none', 'None', 'Collect results and report, never fail the job.'],
    ['new:critical', 'New critical', 'Block only new or regressed critical findings.'],
    ['new:high', 'New high and critical', 'Default. Block new or regressed high and critical findings.'],
    ['new:medium', 'New medium and above', 'Stricter. Medium, high and critical new findings block.'],
    ['new:low', 'New low and above', 'Strictest. Every new finding blocks the job.'],
  ];
  $app.innerHTML = `${topbar('gate', projectId)}
  <main class="wrap" data-testid="gate-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.slug)}</p><h1>Gate</h1><p class="sub">Decide what blocks a pull request, who owns each exception and where every CI gate lands.</p></div>
    </div>
    <div class="grid side">
      <div class="stack">
        <div class="card">
          <div class="spread"><div><h2 style="margin:0;">Pull request policy</h2><p class="sub">Applies when a CI job runs <code>evenfall gate</code> without an explicit <code>--fail-on</code> override.</p></div><span class="role-badge ok">policy active</span></div>
          <label for="gate-policy" style="margin-top: 14px;">Fail on</label>
          <select id="gate-policy" data-testid="gate-policy-select" style="max-width: 360px;" ${owner ? '' : 'disabled'}>
            ${policies.map(([value, label]) => `<option value="${value}" ${policy.failOn === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}
          </select>
          <p class="small-muted" id="gate-policy-desc" style="margin-top: 8px;">${esc(policies.find((p) => p[0] === policy.failOn)?.[2] ?? '')}</p>
          <div class="row" style="margin-top: 14px;">
            <span class="small-muted">Baseline · branch <code>${esc(project.branch ?? 'main')}</code> · CI findings are compared and never persisted.</span>
            <span class="spacer" style="flex:1;"></span>
            ${owner ? '<button class="btn primary" type="button" id="gate-policy-save" data-testid="gate-policy-save">Save policy</button>' : '<span class="small-muted">Only owners change policy.</span>'}
          </div>
        </div>
        <div class="card table-wrap" style="padding:0;">
          <div style="padding:18px 20px 8px;"><h2 style="margin:0;">Exceptions</h2><p class="sub">Rule or path ignores with an owner and expiry. Active exceptions are excluded from blocking; expired ones return automatically.</p></div>
          <table><thead><tr><th>Rule</th><th>Path / target</th><th>Owner</th><th>Expires</th><th>Status</th><th></th></tr></thead>
          <tbody data-testid="exceptions-list">
            ${ignores.ignores.length ? ignores.ignores.map((i) => `<tr data-testid="exception-row">
              <td class="mono-small">${esc(i.ruleId ?? i.fingerprint ?? '—')}</td>
              <td class="mono-small">${esc(i.pathGlob ?? 'all paths')}</td>
              <td class="small">${esc(i.ownerName || i.ownerEmail || '—')}</td>
              <td class="small muted">${esc(fmt(i.expiresAt))}</td>
              <td><span class="role-badge ${i.status === 'active' ? 'ok' : ''}">${esc(i.status)}</span></td>
              <td>${canOperate() ? `<button class="btn small danger" data-testid="exception-delete" data-id="${esc(i.id)}">Delete</button>` : ''}</td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty">No exceptions yet.</div></td></tr>'}
          </tbody></table>
        </div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="spread"><div><h2 style="margin:0;">Latest CI gate</h2><p class="sub">${latestCi ? `Commit ${esc(shortSha(latestCi.commitSha))}` : 'No CI gate yet'}</p></div>${latestCi && latestCi.gate ? `<span class="role-badge ${latestCi.gate.passed ? 'ok' : 'fail'}">${latestCi.gate.passed ? 'passed' : 'failed'}</span>` : ''}</div>
          ${latestCi && latestCi.gate ? `<div class="row" style="margin-top: 12px;"><div class="metric" style="min-width: 100px;"><b>${esc(latestCi.gate.counts?.blocking ?? 0)}</b><span>Blocking</span></div><div class="metric" style="min-width: 100px;"><b>${esc(latestCi.gate.counts?.new ?? 0)}</b><span>New</span></div></div><a class="btn small" style="margin-top: 12px;" href="#/projects/${esc(projectId)}/gates/${esc(latestCi.id)}" data-testid="latest-gate-link">Open gate run →</a>` : '<p class="small-muted" style="margin-top: 12px;">Run the gate from CI to see its result here.</p>'}
        </div>
        ${canOperate() ? `<div class="card">
          <h2>Add exception</h2>
          <form id="exception-form" data-testid="exception-form">
            <label for="exception-rule">Rule id</label>
            <input id="exception-rule" placeholder="evenfall.js-sql-concat" required />
            <label for="exception-path">Path glob (optional)</label>
            <input id="exception-path" placeholder="src/legacy/*" />
            <label for="exception-owner">Owner</label>
            <select id="exception-owner">${team.members.map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.email)}</option>`).join('')}</select>
            <label for="exception-expires">Expires</label>
            <input id="exception-expires" type="datetime-local" value="${defaultExpiryLocal()}" required />
            <label for="exception-reason">Reason</label>
            <textarea id="exception-reason" placeholder="Why is this safe to defer?" required></textarea>
            <div class="form-actions"><button class="btn primary" type="submit" data-testid="exception-add">Add exception</button></div>
          </form>
          <p class="small-muted" style="margin: 12px 0 0;">Exceptions stay project-wide in 0.3, matching existing ignore rules. Expiry must be within 180 days.</p>
        </div>` : '<div class="card"><h2>Exceptions</h2><p class="small-muted">Only owners and maintainers add exceptions.</p></div>'}
      </div>
    </div>
  </main>`;
  bindShell();
  const policySelect = document.getElementById('gate-policy');
  const policyDesc = document.getElementById('gate-policy-desc');
  if (policySelect) {
    policySelect.onchange = () => {
      policyDesc.textContent = policies.find((p) => p[0] === policySelect.value)?.[2] ?? '';
    };
  }
  const savePolicy = document.getElementById('gate-policy-save');
  if (savePolicy) {
    savePolicy.onclick = async () => {
      try {
        const saved = await api(`/api/projects/${encodeURIComponent(projectId)}/gate-policy`, { method: 'PATCH', body: { failOn: policySelect.value } });
        await renderGate(projectId);
        toast(`Policy set to ${saved.failOn}`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
  document.querySelectorAll('[data-testid="exception-delete"]').forEach((btn) => {
    btn.onclick = async () => {
      if (!confirm('Delete this exception? Matching findings can block the gate again.')) return;
      try {
        await api(`/api/finding-ignores/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        toast('Exception deleted');
        await renderGate(projectId);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  const exForm = document.getElementById('exception-form');
  if (exForm) {
    exForm.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const body = {
          ruleId: document.getElementById('exception-rule').value.trim() || undefined,
          pathGlob: document.getElementById('exception-path').value.trim() || undefined,
          ownerUserId: document.getElementById('exception-owner').value,
          reason: document.getElementById('exception-reason').value.trim(),
          expiresAt: new Date(document.getElementById('exception-expires').value).toISOString(),
        };
        await api(`/api/projects/${encodeURIComponent(projectId)}/finding-ignores`, { method: 'POST', body });
        toast('Exception added');
        await renderGate(projectId);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
}

async function renderGateRun(projectId, scanId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const scan = await api(`/api/scans/${encodeURIComponent(scanId)}`);
  if (seq !== state.routeSeq) return;
  const gate = scan.gate;
  if (!gate) {
    $app.innerHTML = `${topbar('scans', projectId)}<main class="wrap"><div class="card"><h2>Not a gate scan</h2><p class="small-muted">This scan does not have a gate result.</p><a class="btn" href="#/projects/${esc(projectId)}/scans">Back to scans</a></div></main>`;
    bindShell();
    return;
  }
  const findings = gate.findings ?? [];
  const blocking = findings.filter((f) => f.blocking);
  const exceptions = (scan.exceptions ?? []).filter((e) => e.status === 'active');
  const durationMs = scan.startedAt && scan.finishedAt ? new Date(scan.finishedAt).getTime() - new Date(scan.startedAt).getTime() : null;
  const duration = durationMs !== null ? `${Math.max(1, Math.round(durationMs / 1000))}s` : '—';
  $app.innerHTML = `${topbar('gate', projectId)}
  <main class="wrap" data-testid="gate-run-page">
    <div class="page-head">
      <div><p class="eyebrow"><a href="#/projects/${esc(projectId)}/gate">Gate</a> · CI scan</p>
        <h1>Gate <span class="role-badge ${gate.passed ? 'ok' : 'fail'}" data-testid="gate-verdict" style="vertical-align: middle;">${gate.passed ? 'passed' : 'failed'}</span></h1>
        <p class="sub">${scan.imageDigest ? `Image digest <code>${esc(scan.imageDigest)}</code>${scan.ref ? ` on <code>${esc(scan.ref)}</code>` : ''}.` : `Commit <code>${esc(scan.commitSha ?? '—')}</code> on <code>${esc(scan.ref ?? project.branch ?? 'main')}</code>.`}</p></div>
      <a class="btn" href="#/projects/${esc(projectId)}/scans">All scans</a>
    </div>
    ${blocking.length ? `<div class="banner ember" style="margin-bottom: 16px;"><div><p class="eyebrow" style="color: #ffe2cc; margin-bottom: 4px;">BLOCKED BY NEW OR REGRESSED FINDINGS</p><p style="margin:0;">${blocking.length} finding${blocking.length === 1 ? '' : 's'} blocked this gate. Baseline findings already open do not block.</p></div></div>` : ''}
    <div class="grid four" style="margin-bottom: 16px;">
      <div class="card metric"><b>${esc(gate.counts?.blocking ?? 0)}</b><span>Blocking</span></div>
      <div class="card metric"><b>${esc(gate.counts?.new ?? 0)}</b><span>New</span></div>
      <div class="card metric"><b>${esc(gate.counts?.regressed ?? 0)}</b><span>Regressed</span></div>
      <div class="card metric"><b>${esc(exceptions.length)}</b><span>Active exceptions</span></div>
    </div>
    <div class="grid side">
      <div class="stack">
        <div class="card table-wrap" style="padding:0;">
          <div style="padding:18px 20px 8px;"><h2 style="margin:0;">Gate findings</h2><p class="sub">New and regressed findings from this commit. Baseline findings already open are not repeated here.</p></div>
          <table><thead><tr><th>Severity</th><th>Transition</th><th>Finding</th><th>Location</th><th>Gate</th></tr></thead>
          <tbody>${findings.length ? findings.map((f) => `<tr data-testid="gate-finding-row">
            <td>${chip(f.severity)}</td>
            <td class="tiny">${esc(f.transition)}</td>
            <td><strong>${esc(f.title)}</strong><div class="small-muted mono-small">${esc(f.ruleId)}</div></td>
            <td class="mono-small">${esc(f.filePath ?? f.imageRef ?? f.targetName ?? '—')}</td>
            <td>${f.blocking ? '<span class="role-badge fail">blocking</span>' : '<span class="role-badge">info</span>'}</td>
          </tr>`).join('') : '<tr><td colspan="5"><div class="empty">No new or regressed findings in this commit.</div></td></tr>'}</tbody></table>
        </div>
        <p class="small-muted">CI scans are previews. They do not persist findings or change the open baseline.</p>
      </div>
      <div class="stack">
        <div class="card">
          <h2>Run details</h2>
          <div class="kv">
            <span>Policy</span><b><code>${esc(gate.failOn ?? scan.failOn ?? '—')}</code></b>
            <span>Trigger</span><b><code>${esc(scan.trigger)}</code></b>
            <span>${scan.imageDigest ? 'Digest' : 'Commit'}</span><b><code>${esc(scan.imageDigest ?? shortSha(scan.commitSha))}</code></b>
            <span>Baseline</span><b>${scan.imageDigest ? 'latest target scan' : 'default branch'}</b>
            <span>Duration</span><b>${esc(duration)}</b>
            <span>Target</span><b>${esc(scan.targetId ? (scan.imageDigest ? scan.ref ?? 'image target' : 'repository') : '—')}</b>
          </div>
        </div>
        <div class="card">
          <h2>Exceptions applied</h2>
          ${exceptions.length ? exceptions.map((e) => `<div class="small" style="padding: 6px 0; border-bottom: 1px solid rgba(31,44,72,.6);"><span class="role-badge ok">active</span> <b>${esc(e.ruleId ?? e.fingerprint ?? 'rule')}</b> · <code>${esc(e.pathGlob ?? 'all paths')}</code> · expires ${esc(fmt(e.expiresAt))}<div class="small-muted">Owner ${esc(e.ownerName || e.ownerEmail || '—')}</div></div>`).join('') : '<p class="small-muted">No active exceptions. Expired exceptions can block again.</p>'}
        </div>
      </div>
    </div>
  </main>`;
  bindShell();
}

async function renderAccess(projectId, seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const project = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  if (seq !== state.routeSeq) return;
  const data = await api(`/api/projects/${encodeURIComponent(projectId)}/members`);
  if (seq !== state.routeSeq) return;
  const owner = isOwner();
  const restricted = data.mode === 'restricted';
  $app.innerHTML = `${topbar('access', projectId)}
  <main class="wrap" data-testid="access-page">
    <div class="page-head">
      <div><p class="eyebrow">${esc(project.name)}</p><h1>Access</h1><p class="sub">Decide who can open this project. Workspace owners always keep access.</p></div>
    </div>
    <div class="grid side">
      <div class="stack">
        <div class="card">
          <h2>Project access</h2>
          <div class="row" style="align-items:flex-start; gap:14px; flex-wrap:wrap;" data-testid="access-mode">
            <label class="card" style="flex:1; min-width:220px; padding:12px; cursor:${owner ? 'pointer' : 'not-allowed'};">
              <input type="radio" name="access-mode" value="restricted" data-testid="access-mode-restricted" ${restricted ? 'checked' : ''} ${owner ? '' : 'disabled'} style="width:auto;" />
              <strong>Selected members</strong>
              <div class="small-muted" style="margin-top:4px;">Only workspace owners and granted members can open this project. Everyone else gets 404.</div>
            </label>
            <label class="card" style="flex:1; min-width:220px; padding:12px; cursor:${owner ? 'pointer' : 'not-allowed'};">
              <input type="radio" name="access-mode" value="workspace" data-testid="access-mode-workspace" ${restricted ? '' : 'checked'} ${owner ? '' : 'disabled'} style="width:auto;" />
              <strong>All workspace members</strong>
              <div class="small-muted" style="margin-top:4px;">Every workspace member keeps their workspace role here. Project grants stay dormant and grant nothing.</div>
            </label>
          </div>
          <div data-testid="access-warning" class="small" style="margin-top:12px; ${restricted ? 'color:#FFE0C7;' : 'color:var(--muted);'}">
            ${restricted
              ? '<strong>This project is restricted.</strong> Workspace members without a grant get 404 and cannot see this project, its findings, targets or gate runs. Switching back to workspace keeps grants dormant.'
              : '<strong>This project is open to the workspace.</strong> Workspace roles apply. Grants below are dormant and grant nothing until access is restricted again.'}
          </div>
        </div>
        <div class="card table-wrap" style="padding:0;">
          <div style="padding:18px 20px 8px;">
            <h2 style="margin:0;">Who can open ${esc(project.name)}</h2>
            <p class="sub">Effective role is the higher of the workspace role and the project grant. Owners are implicit and cannot be locked out.</p>
          </div>
          <table>
            <thead><tr><th>Person</th><th>Workspace role</th><th>Project grant</th><th>Effective here</th>${owner ? '<th></th>' : ''}</tr></thead>
            <tbody>
              ${data.owners.map((o) => `<tr data-testid="owner-row"><td><strong>${esc(o.name || o.email)}</strong><div class="small-muted">${esc(o.email)} · Workspace owner</div></td><td><span class="role-badge">owner</span></td><td class="small-muted">Implicit owner</td><td><span class="role-badge">owner</span></td>${owner ? '<td></td>' : ''}</tr>`).join('')}
              ${data.grants.length ? data.grants.map((g) => `<tr data-testid="grant-row" data-email="${esc(g.email)}">
                <td><strong>${esc(g.name || g.email)}</strong><div class="small-muted">${esc(g.email)}${g.grantedByEmail ? ` · granted by ${esc(g.grantedByEmail)}` : ''}</div></td>
                <td><span class="role-badge">${esc(g.workspaceRole ?? '—')}</span></td>
                <td>${owner
                  ? `<select data-testid="grant-role-select" data-id="${esc(g.userId)}" style="width:150px;"><option value="viewer" ${g.role === 'viewer' ? 'selected' : ''}>viewer</option><option value="maintainer" ${g.role === 'maintainer' ? 'selected' : ''}>maintainer</option></select>`
                  : `<span class="role-badge">${esc(g.role)}</span>`}</td>
                <td><span class="role-badge ${g.role === 'maintainer' ? 'ok' : ''}">${esc(g.role)}</span></td>
                ${owner ? `<td><button class="btn small danger" data-testid="grant-remove" data-id="${esc(g.userId)}" data-email="${esc(g.email)}">Remove</button></td>` : ''}
              </tr>`).join('') : ''}
            </tbody>
          </table>
          ${!data.grants.length ? '<div class="empty" style="padding:18px 20px;">No project grants yet. Workspace owners keep access.</div>' : ''}
        </div>
        ${owner ? `<div class="card">
          <h2>Add a member to this project</h2>
          <form id="grant-form" class="inline-form">
            <div><label for="grant-email">Workspace member email</label><input id="grant-email" type="email" placeholder="name@company.com" autocomplete="off" required /></div>
            <div><label for="grant-role">Project grant</label><select id="grant-role"><option value="viewer">viewer</option><option value="maintainer">maintainer</option></select></div>
            <div><button class="btn primary" type="submit" data-testid="grant-add">Add member</button></div>
          </form>
          <p class="small-muted" style="margin:10px 0 0;">The user must already belong to the workspace. Invite them from Team first. Grants are viewer or maintainer; owner is never grantable here.</p>
        </div>` : '<div class="card"><h2>Read-only</h2><p class="small-muted">Only workspace owners can change project access. You can see the mode and grants.</p></div>'}
      </div>
      <div class="stack">
        <div class="card">
          <h2>What a grant can do</h2>
          <dl class="kv">
            <dt>Viewer here</dt><dd>Read project, findings, scans, gate runs and GitHub status</dd>
            <dt>Maintainer here</dt><dd>Scan, manage targets, triage findings, add exceptions, run gate</dd>
            <dt>Access and policy</dt><dd>Workspace owner only</dd>
            <dt>Workspace team and settings</dt><dd>Workspace owner only</dd>
          </dl>
        </div>
      </div>
    </div>
  </main>`;
  bindShell();
  if (!owner) return;
  const reload = async (msg) => {
    await renderAccess(projectId);
    toast(msg);
  };
  document.querySelectorAll('input[name="access-mode"]').forEach((input) => {
    input.onchange = async () => {
      try {
        await api(`/api/projects/${encodeURIComponent(projectId)}/access`, { method: 'PATCH', body: { mode: input.value } });
        await reload(input.value === 'restricted' ? 'Project access restricted' : 'Project open to workspace');
      } catch (err) {
        toast(err.message, true);
        await renderAccess(projectId);
      }
    };
  });
  document.querySelectorAll('[data-testid="grant-role-select"]').forEach((select) => {
    select.onchange = async () => {
      try {
        await api(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(select.dataset.id)}`, { method: 'PATCH', body: { role: select.value } });
        await reload(`Grant updated to ${select.value}`);
      } catch (err) {
        toast(err.message, true);
        await renderAccess(projectId);
      }
    };
  });
  document.querySelectorAll('[data-testid="grant-remove"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        await reload(`${btn.dataset.email} removed from this project`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
  const form = document.getElementById('grant-form');
  if (form) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const email = document.getElementById('grant-email').value.trim();
        const role = document.getElementById('grant-role').value;
        await api(`/api/projects/${encodeURIComponent(projectId)}/members`, { method: 'POST', body: { email, role } });
        await reload(`${email} can now open this project as ${role}`);
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
}

// ---------------------------------------------------------------------------
// Integrations (GitHub App)
// ---------------------------------------------------------------------------

async function renderIntegrations(seq = state.routeSeq) {
  stopPolling();
  await refreshProjects();
  if (seq !== state.routeSeq) return;
  const owner = isOwner();
  let data;
  try {
    data = await api('/api/github');
  } catch (err) {
    if (!/not configured/i.test(err.message)) throw err;
    $app.innerHTML = `${topbar('integrations')}
    <main class="wrap" data-testid="integrations-page">
      <div class="page-head"><div><p class="eyebrow">Workspace</p><h1>Integrations</h1><p class="sub">Native GitHub checks are optional.</p></div></div>
      <div class="card" data-testid="github-not-configured">
        <h2>GitHub App is not configured</h2>
        <p class="small-muted">Set these server environment variables and restart the API and worker, then reload this page. The Action gate and every other feature keep working without them.</p>
        <div class="dsn-box mono-small">GITHUB_APP_ID\nGITHUB_APP_PRIVATE_KEY\nGITHUB_WEBHOOK_SECRET\nGITHUB_APP_SLUG (optional, install link)</div>
      </div>
    </main>`;
    bindShell();
    return;
  }
  if (seq !== state.routeSeq) return;
  const hashQuery = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const callbackInstallation = hashQuery.get('installation_id');
  const callbackState = hashQuery.get('state') ?? '';
  const installationList = data.installations ?? [];
  const mappings = data.mappings ?? [];
  const checks = data.checks ?? [];
  $app.innerHTML = `${topbar('integrations')}
  <main class="wrap" data-testid="integrations-page">
    <div class="page-head">
      <div><p class="eyebrow">Workspace</p><h1>Integrations</h1><p class="sub">Connect GitHub so pull requests get native Evenfall checks and line-level annotations.</p></div>
      ${data.installUrl ? `<a class="btn" href="${esc(data.installUrl)}" target="_blank" rel="noreferrer" data-testid="github-install-link">Open GitHub installation ↗</a>` : ''}
    </div>
    <div class="grid side">
      <div class="stack">
        <div class="card" data-testid="github-connection">
          <h2>Evenfall GitHub App</h2>
          ${installationList.length ? installationList.map((i) => `<div class="spread" style="padding:6px 0; gap:10px;"><span><strong>${esc(i.accountLogin)}</strong> <span class="role-badge ok">connected</span><div class="small-muted">Installation <span class="mono-small">${esc(i.installationId)}</span>${i.claimedByEmail ? ` · claimed by ${esc(i.claimedByEmail)}` : ''}</div></span></div>`).join('') : '<p class="small-muted">No installation claimed yet. Install the App on GitHub, then finish the connection.</p>'}
          <p class="small-muted" style="margin:10px 0 0;">The App requests Checks write, Pull requests read and Metadata read only. It has no Contents access; scans use the project repository target and its encrypted credentials.</p>
          ${owner ? `<div style="margin-top:12px;">
            ${callbackInstallation ? `<button class="btn primary" type="button" data-testid="github-claim" data-installation="${esc(callbackInstallation)}">Finish connecting installation #${esc(callbackInstallation)}</button>` : `<form id="github-claim-form" class="row" style="gap:8px; align-items:flex-end; margin-top:8px;"><label style="flex:1;">Installation id<input id="github-installation-id" placeholder="e.g. 54821903" inputmode="numeric" /></label><button class="btn" type="submit" data-testid="github-claim">Claim installation</button></form>`}
          </div>` : ''}
        </div>
        <div class="card table-wrap" style="padding:0;" data-testid="github-mappings">
          <div style="padding:18px 20px 8px;"><h2 style="margin:0;">Repositories mapped to projects</h2><p class="sub">One repository per project. A repository must match the project default git target.</p></div>
          <table>
            <thead><tr><th>Project</th><th>Repository</th><th>Default branch</th><th></th></tr></thead>
            <tbody>
              ${mappings.length ? mappings.map((m) => `<tr data-testid="github-mapping-row" data-project="${esc(m.projectId)}" data-repo="${esc(m.repoFullName)}">
                <td><a href="#/projects/${esc(m.projectId)}">${esc(m.projectName)}</a></td>
                <td class="mono-small">${esc(m.repoFullName)}</td>
                <td class="mono-small">${esc(m.defaultBranch ?? '—')}</td>
                <td>${owner ? `<button class="btn small danger" data-testid="github-unmap" data-project="${esc(m.projectId)}" data-repo="${esc(m.repoFullName)}">Unmap</button>` : ''}</td>
              </tr>`).join('') : '<tr><td colspan="4"><div class="empty">No repositories mapped yet.</div></td></tr>'}
            </tbody>
          </table>
          ${owner ? `<form id="github-map-form" class="row" style="gap:10px; padding:14px 20px; flex-wrap:wrap; align-items:flex-end; border-top:1px solid rgba(31,44,72,.6);">
            <label style="flex:1; min-width:170px;">Project<select id="github-map-project" data-testid="github-map-project">${state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
            <label style="flex:1.4; min-width:220px;">GitHub repository<input id="github-map-repo" data-testid="github-map-repo" placeholder="owner/repo" spellcheck="false" required /></label>
            <button class="btn primary" type="submit" data-testid="github-map-submit">Map repository</button>
          </form>` : ''}
        </div>
        <div class="card" data-testid="github-checks">
          <h2>Recent GitHub checks</h2>
          ${checks.length ? checks.map((ch) => `<div class="spread" style="padding:8px 0; gap:10px; border-bottom:1px solid rgba(31,44,72,.6);" data-testid="github-check-row">
            <div><strong>PR #${esc(ch.prNumber)} · ${esc(ch.repoFullName)}</strong><div class="small-muted">${esc(ch.projectName)} · head <span class="mono-small">${esc(shortSha(ch.headSha))}</span> · ${esc(ch.annotationsCount)} annotation${ch.annotationsCount === 1 ? '' : 's'}</div></div>
            <div class="row" style="gap:8px;"><span class="role-badge ${ch.conclusion === 'success' ? 'ok' : ch.conclusion === 'failure' ? 'fail' : ''}">${esc(ch.conclusion ?? ch.status.replace('_', ' '))}</span>${ch.scanId ? `<a class="btn small" href="#/projects/${esc(ch.projectId)}/gates/${esc(ch.scanId)}" data-testid="github-check-run-link">Gate run</a>` : ''}</div>
          </div>`).join('') : '<p class="small-muted">No pull request checks yet. Open a pull request on a mapped repository.</p>'}
        </div>
      </div>
      <div class="stack">
        <div class="card"><h2>What reviewers see</h2><p class="small-muted" style="margin:0 0 8px;">One <strong>Evenfall Gate</strong> check per head commit. Blocking findings become inline annotations in Files changed; the check summary links to the gate run.</p><p class="small-muted" style="margin:0;">The Action still works for workflows. The App never posts a sticky comment.</p></div>
        ${!owner ? '<div class="card"><h2>Read-only</h2><p class="small-muted">Only workspace owners can claim the installation, map or unmap repositories.</p></div>' : ''}
      </div>
    </div>
  </main>`;
  bindShell();
  const reload = async (msg) => {
    await renderIntegrations();
    toast(msg);
  };
  const claimButton = document.querySelector('[data-testid="github-claim"]');
  if (claimButton && owner) {
    claimButton.onclick = async (event) => {
      event.preventDefault();
      const installationId = claimButton.dataset.installation || document.getElementById('github-installation-id')?.value.trim();
      try {
        await api('/api/github/installations/claim', { method: 'POST', body: { installationId, state: callbackState } });
        history.replaceState(null, '', '#/integrations');
        await reload('GitHub installation claimed');
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
  const mapForm = document.getElementById('github-map-form');
  if (mapForm) {
    mapForm.onsubmit = async (event) => {
      event.preventDefault();
      try {
        const projectId = document.getElementById('github-map-project').value;
        const repoFullName = document.getElementById('github-map-repo').value.trim();
        await api(`/api/projects/${encodeURIComponent(projectId)}/github`, { method: 'POST', body: { repoFullName } });
        await reload('Repository mapped');
      } catch (err) {
        toast(err.message, true);
      }
    };
  }
  document.querySelectorAll('[data-testid="github-unmap"]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api(`/api/projects/${encodeURIComponent(btn.dataset.project)}/github`, { method: 'DELETE' });
        await reload('Repository unmapped');
      } catch (err) {
        toast(err.message, true);
      }
    };
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

async function renderRoute() {
  const seq = ++state.routeSeq;
  stopPolling();
  const { parts } = parseRoute();
  state.activeProjectId = parts[0] === 'projects' && parts[1] ? parts[1] : null;
  if (parts[0] === 'invite' && parts[1]) {
    await renderInvite(parts[1]);
    return;
  }
  if (!state.user) {
    const status = await api('/api/auth/status');
    if (seq !== state.routeSeq) return;
    if (status.needsSetup) {
      renderAuth('setup');
      return;
    }
    if (!status.user) {
      renderAuth('login');
      return;
    }
    state.user = status.user;
    await refreshProjects();
    if (seq !== state.routeSeq) return;
  }
  try {
    if (parts.length === 0) return await renderProjects(seq);
    if (parts[0] === 'settings') return await renderSettings(seq);
    if (parts[0] === 'team') return await renderTeam(seq);
    if (parts[0] === 'integrations') return await renderIntegrations(seq);
    if (parts[0] === 'findings' && parts[1]) return await renderFinding(parts[1], seq);
    if (parts[0] === 'issues' && parts[1]) return await renderIssue(parts[1], seq);
    if (parts[0] === 'projects' && parts[1]) {
      if (!parts[2]) return await renderProject(parts[1], 'overview', seq);
      if (parts[2] === 'findings') return await renderFindings(parts[1], seq);
      if (parts[2] === 'images') return await renderImages(parts[1], seq);
      if (parts[2] === 'gate') return await renderGate(parts[1], seq);
      if (parts[2] === 'gates' && parts[3]) return await renderGateRun(parts[1], parts[3], seq);
      if (parts[2] === 'errors') return await renderIssues(parts[1], seq);
      if (parts[2] === 'scans') return await renderScans(parts[1], seq);
      if (parts[2] === 'access') return await renderAccess(parts[1], seq);
    }
    location.hash = '#/';
  } catch (err) {
    if (err.message === 'unauthorized') return;
    if (seq !== state.routeSeq) return;
    $app.innerHTML = `<main class="wrap"><div class="card"><h2>Something went wrong</h2><p class="small-muted">${esc(err.message)}</p><a class="btn" href="#/">Back to projects</a></div></main>`;
  }
}

window.addEventListener('hashchange', () => {
  renderRoute();
});

renderRoute();
