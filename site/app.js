// Evenfall documentation site interactions: mobile navigation, search, copy buttons, TOC scrollspy.
(function () {
  const BASE = document.body.dataset.base || '';
  const SEARCH = Array.isArray(window.EVENFALL_DOCS_SEARCH) ? window.EVENFALL_DOCS_SEARCH : [];

  function escHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // ---- Mobile navigation --------------------------------------------------
  const shell = document.querySelector('.docs-shell');
  const sidebar = document.getElementById('docs-sidebar');
  const menuToggle = document.getElementById('menu-toggle');
  const sidebarClose = document.getElementById('sidebar-close');
  const scrim = document.getElementById('docs-scrim');
  let navOpen = false;

  function setNav(open, restoreFocus) {
    navOpen = Boolean(open) && Boolean(shell);
    if (!shell) return;
    shell.classList.toggle('nav-open', navOpen);
    if (menuToggle) {
      menuToggle.setAttribute('aria-expanded', String(navOpen));
      menuToggle.setAttribute('aria-label', navOpen ? 'Close navigation' : 'Open navigation');
    }
    if (sidebar) sidebar.setAttribute('aria-hidden', String(!navOpen && window.matchMedia('(max-width: 840px)').matches));
    if (sidebarClose) sidebarClose.tabIndex = navOpen ? 0 : -1;
    if (navOpen && sidebarClose) sidebarClose.focus();
    else if (!navOpen && restoreFocus && menuToggle) menuToggle.focus();
  }

  function syncSidebarAria() {
    if (!sidebar) return;
    const narrow = window.matchMedia('(max-width: 840px)').matches;
    sidebar.setAttribute('aria-hidden', String(narrow && !navOpen));
    if (sidebarClose) sidebarClose.tabIndex = navOpen ? 0 : -1;
  }

  if (menuToggle) {
    menuToggle.addEventListener('click', () => setNav(!navOpen, false));
  }
  if (sidebarClose) sidebarClose.addEventListener('click', () => setNav(false, true));
  if (scrim) scrim.addEventListener('click', () => setNav(false, true));
  window.matchMedia('(min-width: 841px)').addEventListener('change', () => {
    if (navOpen) setNav(false, false);
    syncSidebarAria();
  });
  syncSidebarAria();

  // ---- Search -------------------------------------------------------------
  const searchInput = document.getElementById('docs-search');
  const searchResults = document.getElementById('search-results');
  let resultIndex = -1;

  function topResults(query) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return null;
    const scored = [];
    for (const entry of SEARCH) {
      const title = `${entry.pageLabel} ${entry.sectionLabel}`.toLowerCase();
      const body = entry.text.toLowerCase();
      const haystack = `${title} ${body}`;
      if (!terms.every((term) => haystack.includes(term))) continue;
      let score = 0;
      for (const term of terms) {
        if (title.includes(term)) score += 5;
        const matches = body.match(new RegExp(escRegExp(term), 'g'));
        if (matches) score += Math.min(4, matches.length);
      }
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score || a.entry.pageLabel.localeCompare(b.entry.pageLabel));
    return { terms, items: scored.slice(0, 4) };
  }

  function snippet(text, terms) {
    const lower = text.toLowerCase();
    let first = -1;
    for (const term of terms) {
      const at = lower.indexOf(term);
      if (at >= 0 && (first === -1 || at < first)) first = at;
    }
    if (first < 0) first = 0;
    let start = Math.max(0, first - 42);
    if (start > 0) {
      const space = text.indexOf(' ', start);
      if (space >= 0 && space < first) start = space + 1;
    }
    let end = Math.min(text.length, first + 130);
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > first) end = space;
    }
    return `${start > 0 ? '… ' : ''}${text.slice(start, end).trim()}${end < text.length ? ' …' : ''}`;
  }

  function closeResults() {
    if (!searchResults) return;
    searchResults.hidden = true;
    searchResults.innerHTML = '';
    searchInput?.setAttribute('aria-expanded', 'false');
    resultIndex = -1;
  }

  function updateSearch() {
    if (!searchInput || !searchResults) return;
    const query = searchInput.value.trim();
    if (query.length === 0) return closeResults();
    const found = topResults(query);
    if (!found) return closeResults();
    if (found.items.length === 0) {
      searchResults.innerHTML = `<p class="search-empty">No matches for “${escHtml(query)}”.</p>`;
      searchResults.hidden = false;
      searchInput.setAttribute('aria-expanded', 'true');
      resultIndex = -1;
      return;
    }
    searchResults.innerHTML = found.items.map(({ entry }) => `
      <a class="search-result" href="${BASE}${escHtml(entry.url)}">
        <span class="sr-page">${escHtml(entry.pageLabel)}</span>
        <span class="sr-title">${escHtml(entry.sectionLabel)}</span>
        <span class="sr-snippet">${escHtml(snippet(entry.text, found.terms))}</span>
      </a>`).join('');
    searchResults.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
    resultIndex = -1;
  }

  function visibleResults() {
    return searchResults ? [...searchResults.querySelectorAll('.search-result')] : [];
  }

  function focusResult(index) {
    const links = visibleResults();
    if (links.length === 0) return;
    resultIndex = (index + links.length) % links.length;
    links.forEach((link, i) => link.classList.toggle('is-active', i === resultIndex));
    links[resultIndex].focus();
  }

  if (searchInput && searchResults) {
    searchInput.addEventListener('input', updateSearch);
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusResult(0);
      } else if (event.key === 'Enter') {
        const first = visibleResults()[0];
        if (first) {
          event.preventDefault();
          window.location.href = first.href;
        }
      } else if (event.key === 'Escape') {
        searchInput.value = '';
        closeResults();
      }
    });
    searchResults.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusResult(resultIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusResult(resultIndex - 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        searchInput.focus();
        closeResults();
      }
    });
  }

  // ---- "/" focuses search -------------------------------------------------
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (navOpen) setNav(false, true);
      return;
    }
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    const tag = target && target.tagName ? target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (target && target.isContentEditable)) return;
    event.preventDefault();
    if (window.matchMedia('(max-width: 840px)').matches) setNav(true, false);
    searchInput?.focus();
  });

  // ---- Copy code buttons --------------------------------------------------
  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      const card = button.closest('.code-card');
      const pre = card ? card.querySelector('pre') : null;
      const original = button.textContent;
      const ok = pre ? await copyText(pre.innerText) : false;
      button.textContent = ok ? 'Copied' : 'Select';
      if (!ok && pre) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      setTimeout(() => {
        button.textContent = original;
      }, 1600);
    });
  });

  // ---- Table of contents scrollspy ---------------------------------------
  const tocLinks = [...document.querySelectorAll('.docs-toc a[href^="#"]')];
  const tocTargets = tocLinks
    .map((link) => ({ link, heading: document.getElementById(link.getAttribute('href').slice(1)) }))
    .filter((item) => item.heading);
  if (tocTargets.length > 0) {
    let scheduled = false;
    const updateToc = () => {
      scheduled = false;
      const offset = Math.min(220, Math.max(120, window.innerHeight * 0.22));
      let current = tocTargets[0];
      for (const item of tocTargets) {
        if (item.heading.getBoundingClientRect().top <= offset) current = item;
      }
      tocLinks.forEach((link) => link.classList.toggle('active', link === current.link));
    };
    window.addEventListener('scroll', () => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(updateToc);
    }, { passive: true });
    window.addEventListener('hashchange', updateToc);
    updateToc();
  }
})();
