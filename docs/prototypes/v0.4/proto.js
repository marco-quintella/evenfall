/* Evenfall v0.4 prototype runtime (throwaway). */
window.Proto = (() => {
  const SCREENS = [
    ['01-github-app.html', 'GitHub · native checks'],
    ['02-image-gate.html', 'Images · digest gate'],
    ['03-project-access.html', 'Access · restricted project'],
    ['04-pr-checks.html', 'GitHub · PR check surface'],
  ];
  const mark = (size = 24) => `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true"><path d="M3 13 A13 13 0 0 1 29 13 Z" fill="#38BDF8"/><path d="M3 19 A13 13 0 0 0 29 19 Z" fill="#F97316"/></svg>`;

  function topbar(active, projectMode) {
    const globalNav = `<nav class="tabs">
      <a href="#" class="${active === 'team' ? 'active' : ''}">Team</a>
      <a href="01-github-app.html" class="${active === 'integrations' ? 'active' : ''}">Integrations</a>
      <a href="#" class="${active === 'settings' ? 'active' : ''}">Settings</a>
    </nav>`;
    const projectNav = `<span class="proj-switch"><span class="dot"></span> demo-store <span class="muted">▾</span></span>
      <nav class="tabs">
        <a href="#">Overview</a>
        <a href="#">Findings</a>
        <a href="02-image-gate.html" class="${active === 'images' ? 'active' : ''}">Images</a>
        <a href="#" class="${active === 'gate-tab' ? 'active' : ''}">Gate</a>
        <a href="#">Errors</a>
        <a href="#">Scans</a>
        <a href="03-project-access.html" class="${active === 'access' ? 'active' : ''}">Access</a>
        ${active === 'github-tab' ? '<a href="#" class="active">GitHub</a>' : ''}
      </nav>`;
    const right = active === 'github-tab'
      ? `<a href="#" class="btn ghost sm">Settings</a>`
      : projectMode
        ? `<a href="#" class="btn ghost sm">Team</a><a href="01-github-app.html" class="btn ghost sm">Integrations</a><a href="#" class="btn ghost sm">Settings</a>`
        : `<a href="02-image-gate.html" class="btn ghost sm">demo-store ▾</a>`;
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
      <span class="proto-note">throwaway · Evenfall v0.4 UI prototype</span>
    </div>`;
  }

  function mount({ title, variants = null, initial = null, render, onReady }) {
    const key = `ev04-variant-${title}`;
    let variant = sessionStorage.getItem(key) || initial || (variants && variants[0] ? variants[0].id : '');
    if (variants && !variants.some((v) => v.id === variant)) variant = variants[0].id;
    const root = document.getElementById('app-root');
    function draw() {
      document.title = `Evenfall v0.4 prototype · ${title}`;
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
