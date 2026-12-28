/* ============================================================
   HOME PRINT — navigation.js
   Navigation SPA (sans rechargement) entre les pages,
   menu mobile, synchronisation avec le hash de l'URL.
   ============================================================ */

const Navigation = (() => {
  'use strict';

  const PAGE_TITLES = {
    dashboard: () => t('nav_dashboard'),
    print:     () => t('nav_print'),
    history:   () => t('nav_history'),
    printer:   () => t('nav_printer'),
    settings:  () => t('nav_settings'),
    about:     () => t('nav_about')
  };

  let current = 'dashboard';

  function goTo(pageId, pushHash = true) {
    if (!document.getElementById('page-' + pageId)) return;

    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById('page-' + pageId).classList.add('active');

    document.querySelectorAll('.nav-link').forEach(l =>
      l.classList.toggle('active', l.dataset.page === pageId));

    const titleEl = document.getElementById('topbar-title');
    if (titleEl && PAGE_TITLES[pageId]) titleEl.textContent = PAGE_TITLES[pageId]();

    current = pageId;
    if (pushHash && location.hash !== '#' + pageId) {
      history.pushState(null, '', '#' + pageId);
    }
    closeSidebar();

    // Rendu paresseux spécifique à la page
    if (pageId === 'history') History.render();
    if (pageId === 'dashboard' || pageId === 'printer') {
      PrinterModule.refreshAll(false).catch(() => {});
    }
  }

  /* ---------- Menu mobile ---------- */
  const sidebar = () => document.getElementById('sidebar');
  const overlay = () => document.getElementById('sidebar-overlay');

  function openSidebar() {
    const sidebarEl = sidebar();
    const overlayEl = overlay();
    if (sidebarEl) sidebarEl.classList.add('open');
    if (overlayEl) overlayEl.classList.add('show');
  }
  function closeSidebar() {
    const sidebarEl = sidebar();
    const overlayEl = overlay();
    if (sidebarEl) sidebarEl.classList.remove('open');
    if (overlayEl) overlayEl.classList.remove('show');
  }

  function init() {
    // Liens de navigation
    document.querySelectorAll('.nav-link').forEach(link => {
      link.addEventListener('click', e => {
        e.preventDefault();
        goTo(link.dataset.page);
      });
    });

    // Boutons « data-goto » (actions rapides, etc.)
    document.querySelectorAll('[data-goto]').forEach(btn => {
      btn.addEventListener('click', () => goTo(btn.dataset.goto));
    });

    // Menu mobile
    const menuButton = document.getElementById('btn-menu');
    const overlayEl = overlay();
    if (menuButton) menuButton.addEventListener('click', openSidebar);
    if (overlayEl) overlayEl.addEventListener('click', closeSidebar);

    // Bouton retour / hash initial
    window.addEventListener('popstate', () => {
      const page = (location.hash || '#dashboard').slice(1);
      goTo(page, false);
    });

    const initial = (location.hash || '#dashboard').slice(1);
    goTo(document.getElementById('page-' + initial) ? initial : 'dashboard', false);
  }

  return { init, goTo, get current() { return current; } };
})();
