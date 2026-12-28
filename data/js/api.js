/* HOME PRINT — client HTTP de l'ESP32 (même origine). */
const Api = (() => {
  'use strict';
  const TIMEOUT = 12000;
  const url = path => path;

  async function request(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeout || TIMEOUT);
    try {
      const response = await fetch(url(path), { method: options.method || 'GET', body: options.body, cache: 'no-store', signal: controller.signal, headers: options.headers });
      const text = await response.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; } catch (_) { throw new Error('Réponse ESP32 invalide.'); }
      if (!response.ok) throw new Error(data.error || ('Erreur HTTP ' + response.status));
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('ESP32 injoignable (délai dépassé).');
      throw error;
    } finally { clearTimeout(timer); }
  }

  const getPrinter = () => request('/api/printer');
  const getStatus = () => request('/api/status');
  const getDeviceId = () => request('/api/device-id');
  const getUsbProbe = () => request('/api/usb-probe');
  const printTest = () => request('/api/print/test', { method: 'POST', timeout: 30000 });

  /* XMLHttpRequest est nécessaire pour connaître la progression de l'upload. */
  function submitPrint(file, onProgress) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url('/api/print'), true);
      xhr.timeout = 60000;
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = event => {
        if (event.lengthComputable && typeof onProgress === 'function') onProgress(Math.round(event.loaded * 100 / event.total));
      };
      xhr.onerror = () => reject(new Error('Erreur réseau vers l’ESP32.'));
      xhr.ontimeout = () => reject(new Error('Envoi interrompu : délai dépassé.'));
      xhr.onload = () => {
        let data = {};
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (_) {
          const error = new Error('Réponse ESP32 invalide.');
          error.httpStatus = xhr.status;
          error.httpResponse = xhr.responseText || '';
          reject(error);
          return;
        }
        const httpResponse = xhr.responseText || '';
        if (xhr.status < 200 || xhr.status >= 300 || data.ok === false) {
          const error = new Error(data.error || ('Erreur HTTP ' + xhr.status));
          error.httpStatus = xhr.status;
          error.httpResponse = httpResponse;
          reject(error);
          return;
        }
        resolve({ ...data, httpStatus: xhr.status, httpResponse });
      };
      xhr.send(form);
    });
  }
  return { getPrinter, getStatus, getDeviceId, getUsbProbe, printTest, submitPrint };
})();
