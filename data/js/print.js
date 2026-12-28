/* Import, conversion automatique par le worker Epson et envoi à l'ESP32. */
var PrintModule = (function () {
  'use strict';

  var MAX_SIZE = 25 * 1024 * 1024;
  var RAW_EXTS = ['prn', 'raw', 'bin'];
  var ACCEPTED_EXTS = RAW_EXTS.concat([
    'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'odt', 'ods', 'odp', 'rtf', 'jpg', 'jpeg', 'png', 'webp', 'bmp'
  ]);
  var initialized = false;
  var sending = false;
  var converting = false;
  var selectedFile = null;
  var convertedOutput = null;
  var conversionRequest = 0;
  var previewUrl = null;

  function $(id) {
    return document.getElementById(id);
  }

  function extension(filename) {
    var dot = filename.lastIndexOf('.');
    return dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
  }

  function isNative(file) {
    return RAW_EXTS.indexOf(extension(file.name)) !== -1;
  }

  function espUrl(path) {
    if (location.hostname === '192.168.1.15') return path;
    var config = typeof App !== 'undefined' && App.config;
    var base = config && config.espBaseUrl ? config.espBaseUrl : 'http://192.168.1.15';
    return base.replace(/\/+$/, '') + path;
  }

  function workerBaseUrl() {
    var config = typeof App !== 'undefined' && App.config;
    return (config && config.workerBaseUrl ? config.workerBaseUrl : 'http://localhost:8000').replace(/\/+$/, '');
  }

  function workerUrl() {
    return workerBaseUrl() + '/convert-to-prn';
  }

  function printOptions() {
    var orientation = $('print-orientation');
    var colorMode = $('print-color-mode');
    return {
      orientation: orientation ? orientation.value : 'auto',
      colorMode: colorMode ? colorMode.value : 'color'
    };
  }

  function updatePrintOptionsAvailability() {
    var options = $('print-options');
    var hint = $('print-options-hint');
    var nativeFile = selectedFile && isNative(selectedFile);
    if (options) options.disabled = sending || Boolean(nativeFile);
    if (hint) {
      hint.textContent = nativeFile
        ? 'Flux natif : les réglages intégrés au fichier sont conservés; ces options ne le modifient pas.'
        : 'Ces options sont appliquées aux documents convertis par le worker. Les flux .prn/.raw/.bin gardent leurs réglages intégrés. L’économie d’encre et le recto-verso ne sont pas pilotés par le profil SX230 utilisé.';
    }
  }

  function appendPrintOptions(data) {
    var options = printOptions();
    data.append('orientation', options.orientation);
    data.append('color_mode', options.colorMode);
  }

  function workerHealthUrl() {
    return workerBaseUrl() + '/health';
  }

  async function refreshWorkerCapability() {
    var status = $('worker-capability-status');
    if (!status) return;
    try {
      var response = await fetch(workerHealthUrl(), { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var health = await response.json();
      status.textContent = health.message ||
        (health.automatic_pdf_to_prn
          ? 'Worker actif : conversion Epson disponible.'
          : 'Worker actif : bypass PRN/RAW/BIN disponible uniquement.');
    } catch (error) {
      status.textContent = 'Worker de conversion indisponible. Les fichiers .prn/.raw/.bin restent envoyables directement à l’ESP32.';
      console.warn('[HOME PRINT] Santé du worker indisponible :', error.message);
    }
  }

  function setProgress(percent, message) {
    var wrap = $('progress-wrap');
    var bar = $('progress-bar');
    var percentElement = $('progress-pct');
    var status = $('progress-status');
    if (wrap) wrap.classList.remove('hidden');
    if (bar) bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
    if (percentElement) percentElement.textContent = Math.round(percent) + ' %';
    if (status) status.textContent = message;
  }

  function setConversionProgress(percent, message) {
    var wrap = $('conversion-progress');
    var bar = $('conversion-bar');
    var status = $('conversion-status');
    if (wrap) wrap.classList.remove('hidden');
    if (bar) bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
    if (status) status.textContent = message;
    [['step-analysis', 20], ['step-representation', 55], ['step-package', 90]].forEach(function (step) {
      var element = $(step[0]);
      if (element) element.classList.toggle('complete', percent >= step[1]);
    });
  }

  function setMessage(message) {
    var element = $('conversion-message');
    if (element) element.textContent = message;
  }

  function outputFilename(file) {
    var name = file.name.replace(/\.[^.]+$/, '');
    var format = $('output-format');
    var suffix = format && format.value ? format.value : 'prn';
    return (name || file.name) + '.' + suffix;
  }

  function updateAction() {
    var button = $('btn-print');
    if (!button) return;
    var printer = typeof PrinterModule !== 'undefined' && PrinterModule.latest;
    var ready = selectedFile && (isNative(selectedFile) || convertedOutput);
    button.disabled = sending || converting || !ready || !printer || !printer.connected || printer.printing;
  }

  function clearPreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    var preview = $('preview-content');
    if (preview) preview.replaceChildren();
  }

  function renderPreview(file) {
    clearPreview();
    var preview = $('preview-content');
    if (!preview) return;
    var ext = extension(file.name);

    if (['jpg', 'jpeg', 'png', 'webp', 'bmp'].indexOf(ext) !== -1) {
      previewUrl = URL.createObjectURL(file);
      var image = document.createElement('img');
      image.src = previewUrl;
      image.alt = 'Aperçu de ' + file.name;
      preview.appendChild(image);
      return;
    }

    if (ext === 'txt') {
      var reader = new FileReader();
      var text = document.createElement('pre');
      text.textContent = 'Chargement de l’aperçu…';
      preview.appendChild(text);
      reader.onload = function () {
        text.textContent = String(reader.result || '').slice(0, 30000);
      };
      reader.onerror = function () {
        text.textContent = 'Aperçu texte indisponible.';
      };
      reader.readAsText(file);
      return;
    }

    preview.textContent = isNative(file)
      ? 'Flux natif sélectionné. Il sera transmis sans conversion.'
      : 'Aperçu du document d’origine. Le worker prépare un flux Epson ESC/P-R.';
  }

  function showOutputControls(show) {
    ['format-field', 'auto-send-wrap'].forEach(function (id) {
      var element = $(id);
      if (element) element.classList.toggle('hidden', !show);
    });
    var download = $('btn-download-output');
    if (download) download.classList.add('hidden');
  }

  function handleSelection(files) {
    var file = files && files[0];
    var input = $('file-input');
    if (!file || sending) return;

    if (ACCEPTED_EXTS.indexOf(extension(file.name)) === -1) {
      if (typeof App !== 'undefined') App.toast('Type de fichier non pris en charge.', 'error');
      if (input) input.value = '';
      return;
    }
    if (!file.size || file.size > MAX_SIZE) {
      if (typeof App !== 'undefined') App.toast('Le fichier doit faire entre 1 octet et 25 Mo.', 'error');
      if (input) input.value = '';
      return;
    }

    conversionRequest += 1;
    var requestId = conversionRequest;
    selectedFile = file;
    convertedOutput = null;
    converting = !isNative(file);
    var name = $('file-name');
    var size = $('file-size');
    var card = $('file-card');
    var zone = $('dropzone');
    var previewWrap = $('preview-wrap');
    var badge = $('file-kind-badge');
    var ext = extension(file.name);

    if (name) name.textContent = file.name;
    if (size) size.textContent = typeof History !== 'undefined' ? History.formatBytes(file.size) : file.size + ' octets';
    if (card) card.classList.remove('hidden');
    if (zone) zone.classList.add('hidden');
    if (previewWrap) previewWrap.classList.remove('hidden');
    if (badge) {
      badge.textContent = isNative(file) ? 'Flux ' + ext.toUpperCase() : ext.toUpperCase();
      badge.className = 'badge ' + (isNative(file) ? 'blue' : 'amber');
    }

    renderPreview(file);
    showOutputControls(!isNative(file));
    updatePrintOptionsAvailability();
    updateAction();
    if (input) input.value = '';
    console.info('[HOME PRINT] Fichier sélectionné :', file.name, '(' + file.size + ' octets)');

    if (isNative(file)) {
      setMessage('Fichier natif : envoi direct, sans transformation.');
      var conversionProgress = $('conversion-progress');
      if (conversionProgress) conversionProgress.classList.add('hidden');
      updateAction();
      return;
    }

    setMessage('Analyse du fichier et conversion automatique par le worker Epson…');
    setConversionProgress(10, 'Analyse du fichier…');
    convertSelectedFile(file, requestId);
  }

  async function convertWithWorker(file) {
    var data = new FormData();
    data.append('file', file, file.name);
    appendPrintOptions(data);
    var response;
    try {
      response = await fetch(workerUrl(), { method: 'POST', body: data });
    } catch (error) {
      throw new Error('Worker inaccessible à ' + workerUrl() + '. Configurez le worker Render ou démarrez le worker local.');
    }
    if (!response.ok) {
      var message = await response.text();
      try {
        var errorBody = JSON.parse(message);
        if (typeof errorBody.detail === 'string') message = errorBody.detail;
      } catch (error) {
        // Certains reverse proxies retournent un corps texte au lieu du JSON FastAPI.
      }
      var failure = new Error('Worker HTTP ' + response.status + ': ' + message);
      failure.httpStatus = response.status;
      failure.httpResponse = message;
      throw failure;
    }
    var blob = await response.blob();
    if (!blob.size || blob.size > MAX_SIZE) throw new Error('La sortie du worker est vide ou dépasse 25 Mo.');
    return { blob: blob, status: response.status, body: response.headers.get('X-Print-Format') || 'escpr' };
  }

  async function convertSelectedFile(file, requestId) {
    try {
      setConversionProgress(25, 'Représentation du document avec le profil Epson SX230…');
      var result = await convertWithWorker(file);
      if (requestId !== conversionRequest || selectedFile !== file) return;
      convertedOutput = result;
      converting = false;
      var formatField = $('format-field');
      if (formatField) formatField.classList.remove('hidden');
      var download = $('btn-download-output');
      if (download) download.classList.remove('hidden');
      var options = printOptions();
      var orientationLabel = options.orientation === 'auto' ? 'orientation automatique' : options.orientation;
      var colorLabel = options.colorMode === 'monochrome' ? 'noir et blanc' : 'couleur';
      setConversionProgress(100, 'Flux Epson prêt (' + result.blob.size + ' octets, worker HTTP ' + result.status + ').');
      setMessage('Conversion Epson ESC/P-R terminée (' + orientationLabel + ', ' + colorLabel + '). Vous pouvez télécharger le flux ou l’envoyer à l’ESP32.');
      updateAction();
      if ($('auto-send') && $('auto-send').checked) await printSelectedFile();
    } catch (error) {
      if (requestId !== conversionRequest || selectedFile !== file) return;
      converting = false;
      convertedOutput = null;
      setConversionProgress(0, error.message);
      setMessage(error.message);
      updateAction();
      console.error('[HOME PRINT] Échec de conversion :', error);
    }
  }

  function setSending(value) {
    sending = value;
    ['btn-print', 'btn-remove-file', 'btn-browse', 'btn-print-test'].forEach(function (id) {
      var button = $(id);
      if (button) button.disabled = value;
    });
    var cancel = $('btn-cancel-print');
    if (cancel) cancel.classList.toggle('hidden', !value);
    updatePrintOptionsAvailability();
    updateAction();
  }

  async function checkPrinter() {
    var response = await fetch(espUrl('/api/printer'), { cache: 'no-store' });
    if (!response.ok) throw new Error('Lecture état imprimante : HTTP ' + response.status);
    var printer = await response.json();
    if (!printer.connected) throw new Error('Imprimante USB non connectée sur l’ESP32-S3.');
    if (printer.printing) throw new Error('Une impression est déjà en cours.');
  }

  async function sendToEsp(file, filename) {
    var data = new FormData();
    data.append('file', file, filename);
    var response = await fetch(espUrl('/api/print'), { method: 'POST', body: data });
    var text = await response.text();
    if (!response.ok) {
      var failure = new Error('ESP32 /api/print HTTP ' + response.status + ': ' + text);
      failure.httpStatus = response.status;
      failure.httpResponse = text;
      throw failure;
    }
    var result;
    try {
      result = text ? JSON.parse(text) : {};
    } catch (error) {
      throw new Error('Réponse ESP32 invalide : ' + text);
    }
    if (result.ok === false) throw new Error(result.error || 'L’ESP32 a refusé le fichier.');
    return { result: result, status: response.status, body: text };
  }

  async function handlePrintFile(file, onStatus) {
    if (!file) throw new Error('Aucun fichier sélectionné.');
    var notify = typeof onStatus === 'function' ? onStatus : setMessage;
    var payload = file;
    var filename = file.name;
    var workerStatus = null;

    if (!isNative(file)) {
      if (selectedFile === file && convertedOutput) {
        payload = convertedOutput.blob;
        workerStatus = convertedOutput.status;
      } else {
        notify('Conversion du document avec le worker Epson…');
        setProgress(35, 'Conversion par le worker Epson…');
        var converted = await convertWithWorker(file);
        payload = converted.blob;
        workerStatus = converted.status;
      }
      filename = outputFilename(file);
    }

    notify('Vérification de l’imprimante…');
    setProgress(55, 'Vérification de l’imprimante…');
    await checkPrinter();
    notify('Envoi vers l’ESP32-S3…');
    setProgress(80, 'Envoi vers l’ESP32-S3…');
    var response = await sendToEsp(payload, filename);
    setProgress(100, 'Fichier remis à l’ESP32 (HTTP ' + response.status + ').');
    return {
      filename: filename,
      written: response.result.written,
      httpStatus: response.status,
      httpResponse: response.body,
      workerHttpStatus: workerStatus
    };
  }

  function recordHistory(file, result, error) {
    if (typeof History === 'undefined' || typeof History.addJob !== 'function') return;
    var outputName = result ? result.filename : (isNative(file) ? file.name : outputFilename(file));
    var outputExt = extension(outputName).toUpperCase();
    History.addJob({
      id: 'LOCAL-' + Date.now().toString(36).toUpperCase(),
      name: file.name,
      sourceName: file.name,
      generatedName: outputName,
      sourceType: extension(file.name).toUpperCase(),
      type: outputExt,
      size: file.size,
      written: result && result.written,
      date: Date.now(),
      status: error ? 'error' : 'ok',
      httpStatus: result ? result.httpStatus : error && error.httpStatus,
      httpResponse: result ? result.httpResponse : error && error.httpResponse,
      workerHttpStatus: result ? result.workerHttpStatus : null,
      result: error ? error.message : result.httpResponse
    });
  }

  async function printSelectedFile() {
    if (!selectedFile || sending || converting) return;
    var file = selectedFile;
    if (!isNative(file) && !convertedOutput) {
      setMessage('La conversion doit réussir avant de pouvoir envoyer ce fichier.');
      return;
    }
    setSending(true);
    try {
      var result = await handlePrintFile(file, setMessage);
      recordHistory(file, result, null);
      if (typeof App !== 'undefined') App.toast('Fichier remis à l’ESP32.', 'success');
    } catch (error) {
      setProgress(0, 'Échec : ' + error.message);
      setMessage(error.message);
      recordHistory(file, null, error);
      if (typeof App !== 'undefined') App.toast(error.message, 'error');
      console.error('[HOME PRINT] Échec de l’envoi :', error);
    } finally {
      setSending(false);
    }
  }

  function downloadOutput() {
    if (!selectedFile || !convertedOutput) return;
    var url = URL.createObjectURL(convertedOutput.blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = outputFilename(selectedFile);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function saveWorkerUrl() {
    var input = $('worker-base-url');
    if (!input) return;
    var value = input.value.trim().replace(/\/+$/, '');
    try {
      var parsed = new URL(value);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Protocole invalide');
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('URL non valide');
    } catch (error) {
      if (typeof App !== 'undefined') App.toast('Saisissez une URL worker valide (http:// ou https://).', 'error');
      return;
    }
    if (typeof App !== 'undefined' && App.config) App.config.workerBaseUrl = value;
    try {
      localStorage.setItem('homeprint_worker_base_url', value);
    } catch (error) {
      console.warn('[HOME PRINT] URL worker non mémorisée :', error.message);
    }
    refreshWorkerCapability();
    if (selectedFile && !isNative(selectedFile)) handleSelection([selectedFile]);
    if (typeof App !== 'undefined') App.toast('URL du worker enregistrée.', 'success');
  }

  function clearSelection() {
    conversionRequest += 1;
    selectedFile = null;
    convertedOutput = null;
    converting = false;
    clearPreview();
    var input = $('file-input');
    if (input) input.value = '';
    ['file-card', 'preview-wrap', 'conversion-progress'].forEach(function (id) {
      var element = $(id);
      if (element) element.classList.add('hidden');
    });
    showOutputControls(false);
    updatePrintOptionsAvailability();
    var zone = $('dropzone');
    if (zone) zone.classList.remove('hidden');
    setMessage('Sélectionnez un fichier.');
    updateAction();
  }

  function init() {
    if (initialized) return;
    initialized = true;

    var zone = $('dropzone');
    var browse = $('btn-browse');
    var input = $('file-input');
    if (!zone || !browse || !input) {
      initialized = false;
      console.error('[HOME PRINT] Import impossible : #dropzone, #btn-browse ou #file-input absent.');
      return;
    }

    browse.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      input.click();
    });
    zone.addEventListener('click', function (event) {
      if (event.target.closest('button') || event.target === input) return;
      input.click();
    });
    zone.addEventListener('keydown', function (event) {
      if (event.target !== zone || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      input.click();
    });
    input.addEventListener('change', function () {
      handleSelection(input.files);
    });
    ['dragenter', 'dragover'].forEach(function (type) {
      zone.addEventListener(type, function (event) {
        event.preventDefault();
        zone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      zone.addEventListener(type, function (event) {
        event.preventDefault();
        zone.classList.remove('dragover');
      });
    });
    zone.addEventListener('drop', function (event) {
      handleSelection(event.dataTransfer && event.dataTransfer.files);
    });

    var send = $('btn-print');
    if (send) send.addEventListener('click', printSelectedFile);
    var remove = $('btn-remove-file');
    if (remove) remove.addEventListener('click', clearSelection);
    var format = $('output-format');
    if (format) format.addEventListener('change', function () {
      if (convertedOutput && selectedFile) setMessage('Format de sortie : ' + outputFilename(selectedFile) + ' (suffixe uniquement, flux Epson inchangé).');
    });
    ['print-orientation', 'print-color-mode'].forEach(function (id) {
      var control = $(id);
      if (control) control.addEventListener('change', function () {
        if (selectedFile && !isNative(selectedFile) && !sending) handleSelection([selectedFile]);
      });
    });
    var download = $('btn-download-output');
    if (download) download.addEventListener('click', downloadOutput);
    var saveWorker = $('btn-save-worker');
    if (saveWorker) saveWorker.addEventListener('click', saveWorkerUrl);
    var workerInput = $('worker-base-url');
    if (workerInput) workerInput.value = workerBaseUrl();
    updatePrintOptionsAvailability();
    var autoSend = $('auto-send');
    if (autoSend) autoSend.addEventListener('change', function () {
      if (autoSend.checked && selectedFile && convertedOutput) printSelectedFile();
    });

    updateAction();
    refreshWorkerCapability();
    console.info('[HOME PRINT] PrintModule prêt. Sélecteur #file-input lié.');
  }

  return {
    init: init,
    updateAction: updateAction,
    handlePrintFile: handlePrintFile,
    handleSelection: handleSelection
  };
})();

window.handlePrintFile = PrintModule.handlePrintFile;
