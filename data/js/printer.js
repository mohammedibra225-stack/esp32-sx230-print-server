/* Affichage de l'état USB fourni par l'ESP32. */
const PrinterModule = (() => {
  'use strict';
  let refreshing = false;
  let latest = null;
  const $ = id => document.getElementById(id);
  function setText(id, value) { const el = $(id); if (el) el.textContent = value == null || value === '' ? '—' : String(value); }
  function setBadge(id, text, kind) { const el = $(id); if (!el) return; el.textContent = text; el.className = 'badge ' + kind; }
  function statusKind(p) {
    if (!p.connected) return 'red';
    if (p.printing) return 'blue';
    if (!p.statusValid || p.status === 'unknown') return 'amber';
    if (p.status === 'ready') return 'green';
    if (p.status === 'error' || p.status === 'offline') return 'red';
    return 'gray';
  }
  function rawStatus(p) { return p.statusValid ? '0x' + Number(p.usbStatus || 0).toString(16).toUpperCase().padStart(2, '0') : 'Indisponible'; }
  function errorLabel(p) {
    if (!p.connected) return 'Imprimante déconnectée.';
    if (!p.statusValid) return 'Statut USB indisponible.';
    if (p.paperEmpty) return 'Papier épuisé.';
    if (!p.notError) return 'Erreur signalée par l’imprimante.';
    return 'Aucune erreur USB signalée.';
  }
  function apply(p) {
    latest = p;
    const label = p.statusLabel || (p.connected ? 'Connectée' : 'Déconnectée');
    setBadge('dash-printer-status', label, statusKind(p));
    setBadge('printer-status-badge', label, statusKind(p));
    setText('dash-wifi-ssid', 'Wi‑Fi local');
    setBadge('dash-wifi-status', 'Connecté', 'green');
    setText('dash-esp-name', 'ESP32-S3 USB Host');
    setBadge('dash-esp-status', p.connected ? 'En ligne' : 'Hors ligne', p.connected ? 'green' : 'red');
    setText('dash-ip', p.ip);
    setText('set-ip', p.ip);
    setText('dash-printed-count', p.jobsCount != null ? p.jobsCount : History.countByStatus('ok'));
    setText('dash-pending-count', p.printing ? '1' : '0');
    setText('printer-ip', p.ip);
    setText('printer-usb-state', p.connected ? (p.printing ? 'Impression en cours' : 'Connectée') : 'Déconnectée');
    setText('printer-status-raw', rawStatus(p));
    setText('tech-tray', !p.statusValid ? 'État indisponible' : p.paperEmpty ? 'Papier épuisé' : 'Papier non signalé vide');
    setText('printer-error-state', errorLabel(p));
    const printButton = $('btn-print'); if (printButton) printButton.disabled = Boolean(p.printing || !p.connected);
    const testButton = $('btn-print-test'); if (testButton) testButton.disabled = Boolean(p.printing || !p.connected);
    if (typeof PrintModule !== 'undefined') PrintModule.updateAction();
    History.renderRecent();
  }
  function setOffline(message) {
    setBadge('dash-printer-status', 'ESP32 inaccessible', 'red'); setBadge('printer-status-badge', 'ESP32 inaccessible', 'red');
    setText('printer-usb-state', 'Hors ligne'); setText('printer-error-state', message || 'Impossible de communiquer avec l’ESP32.');
    if (typeof PrintModule !== 'undefined') PrintModule.updateAction();
  }
  async function refreshAll(showToast = false) {
    if (refreshing) return latest;
    refreshing = true;
    document.querySelectorAll('#btn-refresh-dash, #btn-refresh-printer').forEach(button => { button.disabled = true; });
    try {
      let printer;
      try { printer = await Api.getPrinter(); }
      catch (_) { printer = await Api.getStatus(); }
      apply(printer); if (showToast) App.toast('État actualisé.', 'success'); return printer;
    }
    catch (error) { console.warn(error); setOffline(error.message); if (showToast) App.toast(error.message, 'error'); throw error; }
    finally { refreshing = false; document.querySelectorAll('#btn-refresh-dash, #btn-refresh-printer').forEach(button => { button.disabled = false; }); }
  }
  async function showDeviceId() {
    const output = $('device-id-output'); if (!output) return;
    output.textContent = 'Lecture…';
    try { const data = await Api.getDeviceId(); output.textContent = data.ok && data.deviceId ? data.deviceId : 'Aucun Device ID retourné.'; }
    catch (error) { output.textContent = error.message; }
  }
  async function showProbe() {
    const output = $('usb-probe-output'); if (!output) return;
    output.textContent = 'Sonde USB en cours…';
    try { const data = await Api.getUsbProbe(); output.textContent = JSON.stringify(data, null, 2); }
    catch (error) { output.textContent = error.message; }
  }
  function setWelcome() { const el = $('welcome-sub'); if (el) el.textContent = 'État réel de l’Epson via ESP32-S3 USB Host.'; }
  function init() {
    ['btn-refresh-dash', 'btn-refresh-printer'].forEach(id => { const button = $(id); if (button) button.addEventListener('click', () => refreshAll(true).catch(() => {})); });
    const deviceId = $('btn-device-id'); if (deviceId) deviceId.addEventListener('click', showDeviceId);
    const probe = $('btn-usb-probe'); if (probe) probe.addEventListener('click', showProbe);
    setWelcome(); refreshAll(false).catch(() => {}); setInterval(() => refreshAll(false).catch(() => {}), 3000);
  }
  return { init, refreshAll, refreshDashboard: refreshAll, setWelcome, get latest() { return latest; } };
})();
