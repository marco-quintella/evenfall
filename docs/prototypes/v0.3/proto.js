/* Evenfall v0.3 prototype runtime (throwaway). */
window.Proto = (() => {
  const SCREENS = [
    ['01-team-access.html', 'Team · access and invites'],
    ['02-gate-policy.html', 'Gate · policy and exceptions'],
    ['03-gate-run.html', 'Gate · run detail'],
    ['04-pr-feedback.html', 'GitHub · PR feedback'],
  ];
  const mark = (size = 24) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true"><path d="M3 13 A13 13 0 0 1 29 13 Z" fill="#38BDF8"/><path d="M3 19 A13 13 0 0 0 29 19 Z" fill="#F97316"/></svg>`;

  function topbar(active, projectMode) {
    const globalNav = `<nav class="tabs">
      <a href="01-team-access.html" class="${active === 'team' ? 'active' : ''}">Team</a>
      <a href="#">Settings</a>
    </nav>`;
    const projectNav = `<span class="proj-switch"><span class="dot"></span> demo-store <span class="muted">▾</span></span>
      <nav class="tabs">
        <a href="#">Overview</a>
        <a href="#">Findings</a>
        <a href="#">Images</a>
        <a href="02-gate-policy.html" class="${active === 'gate' ? 'active' : ''}">Gate</a>
        <a href="#">Errors</a>
        <a href="#">Scans</a>
      </nav>`;
    const right = projectMode
      ? `<a href="01-team-access.html" class="btn ghost sm">Team</a><a href="#" class="btn ghost sm">Settings</a>`
      : `<a href="#" class="btn ghost sm">${active === 'settings' ? 'Settings' : 'Projects'}</a>`;
    return `<header class="topbar">
      <a class="brand" href="gallery.html">${mark(24)}<span>evenfall</span></a>
      ${projectMode ? projectNav : globalNav}
      <span class="spacer"></span>
      ${right}
      <span class="who">ava@demo.dev <span class="v03-badge">owner</span></span>
      <span class="horizon-line"></span>
    </header>`;
  }

  function shell(active, projectMode, content) {
    return `<div class="shell-topbar">${topbar(active, projectMode)}<main class="wrap">${content}</main></div>`;
  }

  function bar(title, variants, variant) {
    const current = location.pathname.split('/').pop() || SCREENS[0][0];
    return `<div class="proto-bar">
      <b>Prototype</b>
      <span>${title}</span>
      <select id="proto-nav" aria-label="Prototype screen">
        ${SCREENS.map(([file, name]) => `<option value="${file}" ${file === current ? 'selected' : ''}>${name}</option>`).join('')}
      </select>
      ${variants && variants.length > 1 ? `<span class="seg" id="proto-variant">${variants.map((v) => `<button data-variant="${v.id}" class="${v.id === variant ? 'on' : ''}">${v.label}</button>`).join('')}</span>` : ''}
      <span class="proto-note">throwaway · Evenfall v0.3 UI prototype</span>
    </div>`;
  }

  function mount({ title, variants = null, initial = null, render, onReady }) {
    const key = `ev03-variant-${title}`;
    let variant = initial || sessionStorage.getItem(key) || (variants && variants[0] ? variants[0].id : '');
    if (variants && !variants.some((v) => v.id === variant)) variant = variants[0].id;
    const root = document.getElementById('app-root');
    function draw() {
      document.title = `Evenfall v0.3 prototype · ${title}`;
      root.innerHTML = bar(title, variants, variant) + render(variant);
      const nav = document.getElementById('proto-nav');
      if (nav) nav.onchange = (e) => (location.href = e.target.value);
      const seg = document.getElementById('proto-variant');
      if (seg) {
        seg.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('on', b.dataset.variant === variant);
          b.onclick = () => {
            variant = b.dataset.variant;
            sessionStorage.setItem(key, variant);
            draw();
          };
        });
      }
      if (onReady) onReady(root, variant);
    }
    draw();
  }

  return { SCREENS, mark, shell, mount };
})();
