/* Historique local des envois réellement demandés à l'ESP32. */
const History = (() => {
  'use strict';
  const STORAGE_KEY = 'homeprint_history_v2';
  let filter = 'all';
  let jobs = load();

  function load() { try { const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); return Array.isArray(saved) ? saved : []; } catch (_) { return []; } }
  function save() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(jobs)); } catch (_) {} }
  function getAll() { return [...jobs].sort((a, b) => b.date - a.date); }
  function getRecent(n = 4) { return getAll().slice(0, n); }
  function countByStatus(status) { return jobs.filter(job => job.status === status).length; }
  function addJob(job) { jobs.unshift(job); jobs = jobs.slice(0, 100); save(); render(); renderRecent(); }
  function removeJob(id) { jobs = jobs.filter(job => job.id !== id); save(); render(); renderRecent(); }
  const STATUS = { ok: { fr: 'Envoyé', en: 'Sent', cls: 'green' }, error: { fr: 'Échec', en: 'Failed', cls: 'red' }, pending: { fr: 'Envoi', en: 'Sending', cls: 'amber' } };
  const lang = () => localStorage.getItem('homeprint_lang') || 'fr';
  const statusBadge = status => { const s = STATUS[status] || STATUS.pending; return `<span class="badge ${s.cls}">${s[lang()] || s.fr}</span>`; };
  const fileIcon = name => (name.toLowerCase().endsWith('.txt') ? 'file-text' : 'file-code-2');
  function render() {
    const tbody = document.getElementById('history-body'), empty = document.getElementById('history-empty');
    if (!tbody || !empty) return;
    const list = getAll().filter(job => filter === 'all' || job.status === filter);
    tbody.innerHTML = list.map(job => `<tr><td><div class="doc-cell"><span class="d-icon"><i data-lucide="${fileIcon(job.name)}"></i></span><div><div class="d-name" title="${escapeHtml(job.name)}">${escapeHtml(job.name)}</div>${job.generatedName ? `<div class="d-size">Sortie : ${escapeHtml(job.generatedName)}</div>` : ''}<div class="d-size">${formatBytes(job.written || job.size)}</div></div></div></td><td class="muted" style="white-space:nowrap">${formatDate(job.date)}</td><td><span class="badge blue">${escapeHtml(job.type || 'RAW')}</span></td><td>× 1</td><td>${statusBadge(job.status)}</td><td><div class="td-actions"><button class="icon-btn" data-action="details" data-id="${job.id}" title="Détails"><i data-lucide="eye"></i></button><button class="icon-btn danger" data-action="delete" data-id="${job.id}" title="Supprimer"><i data-lucide="trash-2"></i></button></div></td></tr>`).join('');
    empty.classList.toggle('hidden', list.length > 0); if (typeof lucide !== 'undefined') lucide.createIcons();
  }
  function renderRecent() {
    const list = document.getElementById('recent-list'), empty = document.getElementById('recent-empty'); if (!list || !empty) return;
    const recent = getRecent(); list.innerHTML = recent.map(job => `<li><span class="r-icon"><i data-lucide="${fileIcon(job.name)}"></i></span><span class="r-name">${escapeHtml(job.name)}</span><span class="r-date">${formatDate(job.date)}</span>${statusBadge(job.status)}</li>`).join('');
    empty.classList.toggle('hidden', recent.length > 0); if (typeof lucide !== 'undefined') lucide.createIcons();
  }
  function showDetails(id) {
    const job = jobs.find(item => item.id === id); if (!job) return;
    document.getElementById('job-details').innerHTML = `<ul class="info-list"><li><span>Fichier d’origine</span><strong>${escapeHtml(job.sourceName || job.name)}</strong></li><li><span>Fichier généré</span><strong>${escapeHtml(job.generatedName || '—')}</strong></li><li><span>Format envoyé</span><strong>${escapeHtml(job.type || 'RAW')}</strong></li><li><span>Date</span><strong>${formatDate(job.date, true)}</strong></li><li><span>Octets envoyés</span><strong>${formatBytes(job.written || job.size)}</strong></li><li><span>État</span><strong>${statusBadge(job.status)}</strong></li><li><span>Retour HTTP worker</span><strong>${escapeHtml(job.workerHttpStatus == null ? '—' : 'HTTP ' + job.workerHttpStatus)}</strong></li><li><span>Retour HTTP ESP32</span><strong>${escapeHtml(job.httpStatus == null ? '—' : 'HTTP ' + job.httpStatus + ' — ' + (job.httpResponse || 'sans corps'))}</strong></li><li><span>Résultat</span><strong>${escapeHtml(job.result || '—')}</strong></li></ul>`;
    App.openModal('modal-job'); if (typeof lucide !== 'undefined') lucide.createIcons();
  }
  function init() {
    document.getElementById('history-filters').addEventListener('click', event => { const chip = event.target.closest('.chip'); if (!chip) return; filter = chip.dataset.filter; document.querySelectorAll('#history-filters .chip').forEach(item => item.classList.toggle('active', item === chip)); render(); });
    document.getElementById('history-body').addEventListener('click', async event => { const button = event.target.closest('button[data-action]'); if (!button) return; if (button.dataset.action === 'details') return showDetails(button.dataset.id); if (await App.confirm({ title: t('confirm_delete_title'), message: t('confirm_delete_msg') })) { removeJob(button.dataset.id); App.toast(t('toast_deleted'), 'success'); } });
    render(); renderRecent();
  }
  function escapeHtml(value) { return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
  function formatBytes(bytes) { if (!Number.isFinite(Number(bytes))) return '—'; bytes = Number(bytes); return bytes < 1024 ? bytes + ' o' : bytes < 1048576 ? (bytes / 1024).toFixed(1).replace('.', ',') + ' Ko' : (bytes / 1048576).toFixed(1).replace('.', ',') + ' Mo'; }
  function formatDate(value, withTime = false) { const date = new Date(value), locale = lang() === 'en' ? 'en-GB' : 'fr-FR'; return date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) + (withTime ? ' · ' + date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) : ''); }
  return { init, render, renderRecent, addJob, getAll, getRecent, countByStatus, escapeHtml, formatBytes, formatDate };
})();
