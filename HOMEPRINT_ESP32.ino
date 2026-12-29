#include <WiFi.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <EspUsbHost.h>
#include "usb_probe.h"

// ================ WIFI ================
const char* ssid = "wifi_name";
const char* password = "wifi_password";

unsigned long lastWifiRetry = 0;
const unsigned long WIFI_RETRY_INTERVAL_MS = 12000;

// ================ SERVEUR ================
WebServer server(80);
EspUsbHost usb;

// ================ EPSON ================
const uint16_t EPSON_VID = 0x04B8;
const uint16_t EPSON_PID = 0x0881;
const uint8_t PRINTER_INTERFACE = 1;
const size_t USB_CHUNK_SIZE = 64;

volatile bool printerConnected = false;
volatile uint8_t printerAddress = 0;
volatile bool printInProgress = false;

bool inkInterfaceOpened = false;
unsigned long totalBytesPrinted = 0;
unsigned long lastPrintJobsCount = 0;
String lastPrintResult = "idle";

// ================ FICHIERS LITTLEFS ================
String getContentType(String path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg")) return "image/jpeg";
  if (path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".json")) return "application/json";
  return "text/plain";
}

void addCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
}

void handleFiles() {
  addCorsHeaders();
  String path = server.uri();
  if (path == "/") path = "/index.html";
  if (path.indexOf("..") >= 0) {
    server.send(400, "text/plain", "Bad request");
    return;
  }
  if (!LittleFS.exists(path)) {
    server.send(404, "text/plain", "Fichier introuvable");
    return;
  }
  File file = LittleFS.open(path, "r");
  if (!file) {
    server.send(500, "text/plain", "Erreur ouverture fichier");
    return;
  }
  server.streamFile(file, getContentType(path));
  file.close();
}

// ================ UTILITAIRES USB ================
bool ensurePrinterVendorOpen(uint8_t address) {
  if (!printerConnected || address == 0) return false;
  if (inkInterfaceOpened) return true;
  inkInterfaceOpened = usb.vendorOpen(
    address,
    PRINTER_INTERFACE,
    ESP_USB_HOST_VENDOR_READ_ON_DEMAND
  );
  return inkInterfaceOpened;
}

String jsonEscape(const String& s) {
  String out;
  out.reserve(s.length() + 8);
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '\\') out += "\\\\";
    else if (c == '"') out += "\\\"";
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (c >= 32 && c < 127) out += c;
  }
  return out;
}

String toHexString(const uint8_t* buf, size_t len) {
  static const char hex[] = "0123456789ABCDEF";
  String out;
  out.reserve(len * 3);
  for (size_t i = 0; i < len; i++) {
    out += hex[(buf[i] >> 4) & 0x0F];
    out += hex[buf[i] & 0x0F];
    if (i + 1 < len) out += ' ';
  }
  return out;
}

bool readDeviceId(uint8_t address, String& outId) {
  uint8_t buf[256] = {0};
  size_t received = 0;
  bool ok = usb.vendorControlTransfer(
    0xA1, 0x00, 0x0000, PRINTER_INTERFACE,
    buf, sizeof(buf) - 1, &received, address
  );
  if (!ok || received < 2) return false;
  uint16_t len = ((uint16_t)buf[0] << 8) | buf[1];
  size_t start = 2;
  size_t maxLen = received - start;
  if (len > 2 && (size_t)(len - 2) < maxLen) maxLen = len - 2;
  outId = "";
  outId.reserve(maxLen);
  for (size_t i = 0; i < maxLen; i++) {
    char c = (char)buf[start + i];
    if (c >= 32 && c < 127) outId += c;
  }
  return outId.length() > 0;
}

bool writeRawToPrinter(uint8_t address, const uint8_t* data, size_t len, size_t& writtenOut) {
  writtenOut = 0;
  if (!ensurePrinterVendorOpen(address)) return false;
  size_t offset = 0;
  while (offset < len) {
    size_t chunk = len - offset;
    if (chunk > USB_CHUNK_SIZE) chunk = USB_CHUNK_SIZE;
    bool ok = false;
    for (int retry = 0; retry < 3; retry++) {
      ok = usb.vendorWrite(data + offset, chunk, address);
      if (ok) break;
      delay(15);
    }
    if (!ok) return false;
    offset += chunk;
    writtenOut += chunk;
    delay(1);
  }
  return true;
}

void runEpsonBulkProbes(uint8_t address, ProbeStepResult* outSteps, size_t& outCount) {
  outCount = 0;
  if (!ensurePrinterVendorOpen(address)) return;
  static const uint8_t d4CtrlInit[] = { 0x00, 0x00, 0x00, 0x00, 0x00, 0x80 };
  static const uint8_t d4Credit[]   = { 0x00, 0x00, 0x00, 0x02, 0x00, 0x81, 0x01, 0x00 };
  static const uint8_t remoteIQ[]   = {
    0x1B, 0x01, '@', 'E', 'J', 'L', ' ', ' ', ' ', '\r', '\n',
    0x1B, '(', 'R', 0x08, 0x00, 'R', 'E', 'M', 'O', 'T', 'E', '1',
    'I', 'Q', 0x01, 0x00, 0x00, 0x1B, 0x00, 0x00, 0x00
  };
  const char* names[3] = {"d4_init", "d4_credit", "remote_iq_ejl"};
  const uint8_t* payloads[3] = {d4CtrlInit, d4Credit, remoteIQ};
  size_t lengths[3] = {sizeof(d4CtrlInit), sizeof(d4Credit), sizeof(remoteIQ)};
  for (size_t i = 0; i < 3; i++) {
    ProbeStepResult step = {};
    step.name = names[i];
    step.writeBytes = lengths[i];
    step.writeOk = usb.vendorWrite(payloads[i], lengths[i], address);
    for (int attempt = 0; attempt < 3; attempt++) {
      delay(120);
      size_t n = 0;
      bool ok = usb.vendorReadSync(step.rx + step.readBytes, sizeof(step.rx) - step.readBytes, &n, 300, address);
      step.readOk = step.readOk || ok;
      if (n > 0) { step.readBytes += n; break; }
    }
    outSteps[outCount++] = step;
  }
}

// ================ API ================
void handlePrinter() {
  addCorsHeaders();
  bool connected = printerConnected;
  uint8_t address = printerAddress;
  bool valid = false;
  uint8_t usbStatus = 0;

  if (connected && address != 0) {
    size_t received = 0;
    valid = usb.vendorControlTransfer(
      0xA1, 0x01, 0x0000, PRINTER_INTERFACE,
      &usbStatus, 1, &received, address
    ) && received == 1;
  }

  bool paperEmpty = valid && (usbStatus & 0x20);
  bool selected   = valid && (usbStatus & 0x10);
  bool notError   = valid && (usbStatus & 0x08);

  String status = "unknown", label = "Etat inconnu";
  if (!connected) { status = "offline"; label = "Imprimante deconnectee"; }
  else if (printInProgress) { status = "printing"; label = "Impression en cours"; }
  else if (!valid) { label = "Statut USB indisponible"; }
  else if (paperEmpty) { status = "attention"; label = "Papier epuise"; }
  else if (!notError) { status = "error"; label = "Erreur signalee"; }
  else if (selected) { status = "ready"; label = "Prete"; }
  else { status = "standby"; label = "Connectee"; }

  String json = "{";
  json += "\"name\":\"Epson Stylus SX230\",";
  json += "\"connected\":" + String(connected ? "true" : "false") + ",";
  json += "\"printing\":" + String(printInProgress ? "true" : "false") + ",";
  json += "\"statusValid\":" + String(valid ? "true" : "false") + ",";
  json += "\"status\":\"" + status + "\",";
  json += "\"statusLabel\":\"" + label + "\",";
  json += "\"usbStatus\":" + String(valid ? usbStatus : 0) + ",";
  json += "\"paperEmpty\":" + String(paperEmpty ? "true" : "false") + ",";
  json += "\"selected\":" + String(selected ? "true" : "false") + ",";
  json += "\"notError\":" + String(notError ? "true" : "false") + ",";
  json += "\"bytesPrinted\":" + String(totalBytesPrinted) + ",";
  json += "\"jobsCount\":" + String(lastPrintJobsCount) + ",";
  json += "\"lastPrintResult\":\"" + jsonEscape(lastPrintResult) + "\",";
  json += "\"ink\":{\"available\":false},";
  json += "\"maintenance\":{\"available\":false},";
  json += "\"ip\":\"" + WiFi.localIP().toString() + "\"";
  json += "}";
  server.send(200, "application/json", json);
}

void handleDeviceId() {
  addCorsHeaders();
  uint8_t address = printerAddress;
  if (!printerConnected || address == 0) {
    server.send(503, "application/json", "{\"ok\":false,\"error\":\"printer_offline\"}");
    return;
  }
  String devId;
  bool ok = readDeviceId(address, devId);
  server.send(ok ? 200 : 502, "application/json",
    "{\"ok\":" + String(ok ? "true" : "false") + ",\"deviceId\":\"" + jsonEscape(devId) + "\"}");
}

void handleUsbProbe() {
  addCorsHeaders();
  uint8_t address = printerAddress;
  if (!printerConnected || address == 0) {
    server.send(503, "application/json", "{\"ok\":false,\"error\":\"printer_offline\"}");
    return;
  }
  ProbeStepResult steps[3];
  size_t count = 0;
  runEpsonBulkProbes(address, steps, count);
  String json = "{\"ok\":true,\"address\":" + String(address) + ",\"steps\":[";
  for (size_t i = 0; i < count; i++) {
    if (i > 0) json += ",";
    json += "{\"name\":\"" + String(steps[i].name) + "\",";
    json += "\"writeOk\":" + String(steps[i].writeOk ? "true" : "false") + ",";
    json += "\"writeBytes\":" + String((unsigned)steps[i].writeBytes) + ",";
    json += "\"readOk\":" + String(steps[i].readOk ? "true" : "false") + ",";
    json += "\"readBytes\":" + String((unsigned)steps[i].readBytes) + ",";
    json += "\"hex\":\"" + toHexString(steps[i].rx, steps[i].readBytes) + "\"}";
  }
  json += "]}";
  server.send(200, "application/json", json);
}

struct PrintUploadState {
  bool failed = false;
  size_t totalReceived = 0;
  size_t totalWritten = 0;
};
PrintUploadState uploadState;

void handlePrintUpload() {
  HTTPUpload& upload = server.upload();
  if (upload.status == UPLOAD_FILE_START) {
    uint8_t addr = printerAddress;
    uploadState = PrintUploadState{};
    printInProgress = true;
    if (!printerConnected || addr == 0 || !ensurePrinterVendorOpen(addr)) {
      uploadState.failed = true;
      lastPrintResult = "printer_offline";
    }
  } else if (upload.status == UPLOAD_FILE_WRITE) {
    uploadState.totalReceived += upload.currentSize;
    if (!uploadState.failed) {
      size_t written = 0;
      if (!writeRawToPrinter(printerAddress, upload.buf, upload.currentSize, written)) {
        uploadState.failed = true;
        lastPrintResult = "usb_write_failed";
      } else {
        uploadState.totalWritten += written;
        totalBytesPrinted += written;
      }
    }
  } else if (upload.status == UPLOAD_FILE_END || upload.status == UPLOAD_FILE_ABORTED) {
    printInProgress = false;
    if (upload.status == UPLOAD_FILE_ABORTED || uploadState.failed) {
      lastPrintResult = "aborted_or_failed";
    } else {
      lastPrintJobsCount++;
      lastPrintResult = "ok";
    }
  }
}

void handlePrintComplete() {
  addCorsHeaders();
  if (uploadState.failed || lastPrintResult == "printer_offline" || lastPrintResult == "usb_write_failed") {
    server.send(502, "application/json",
      "{\"ok\":false,\"error\":\"" + jsonEscape(lastPrintResult) +
      "\",\"received\":" + String((unsigned)uploadState.totalReceived) +
      ",\"written\":" + String((unsigned)uploadState.totalWritten) + "}");
    return;
  }
  if (uploadState.totalReceived == 0 && server.hasArg("plain")) {
    uint8_t addr = printerAddress;
    const String& body = server.arg("plain");
    printInProgress = true;
    size_t written = 0;
    bool ok = (addr != 0) && writeRawToPrinter(addr, (const uint8_t*)body.c_str(), body.length(), written);
    printInProgress = false;
    if (!ok) {
      lastPrintResult = "usb_write_failed";
      server.send(502, "application/json", "{\"ok\":false,\"error\":\"usb_write_failed\"}");
      return;
    }
    totalBytesPrinted += written;
    lastPrintJobsCount++;
    lastPrintResult = "ok";
    server.send(200, "application/json",
      "{\"ok\":true,\"received\":" + String(body.length()) + ",\"written\":" + String((unsigned)written) + "}");
    return;
  }
  server.send(200, "application/json",
    "{\"ok\":true,\"received\":" + String((unsigned)uploadState.totalReceived) +
    ",\"written\":" + String((unsigned)uploadState.totalWritten) + "}");
}

void handlePrintTest() {
  addCorsHeaders();
  uint8_t addr = printerAddress;
  if (!printerConnected || addr == 0) {
    server.send(503, "application/json", "{\"ok\":false,\"error\":\"printer_offline\"}");
    return;
  }
  static const char testJob[] =
    "\x1B@"
    "HOME PRINT - ESP32-S3 USB HOST\r\n"
    "Epson Stylus SX230 - Impression RAW\r\n"
    "\f";
  printInProgress = true;
  size_t written = 0;
  bool ok = writeRawToPrinter(addr, (const uint8_t*)testJob, sizeof(testJob) - 1, written);
  printInProgress = false;
  if (!ok) {
    lastPrintResult = "usb_write_failed";
    server.send(502, "application/json", "{\"ok\":false,\"error\":\"usb_write_failed\"}");
    return;
  }
  totalBytesPrinted += written;
  lastPrintJobsCount++;
  lastPrintResult = "ok";
  server.send(200, "application/json", "{\"ok\":true,\"written\":" + String((unsigned)written) + "}");
}

void handleOptions() {
  addCorsHeaders();
  server.send(204);
}

// ================ WIFI NON BLOQUANT ================
void ensureWiFiConnected() {
  if (WiFi.status() == WL_CONNECTED) return;
  unsigned long now = millis();
  if (now - lastWifiRetry < WIFI_RETRY_INTERVAL_MS) return;
  lastWifiRetry = now;
  WiFi.begin(ssid, password);
}

// ================ SETUP ================
void setup() {
  Serial.begin(115200);
  delay(1500);
  if (!LittleFS.begin(false)) {
    while (true) delay(1000);
  }

  usb.onDeviceConnected([](const EspUsbHostDeviceInfo &device) {
    if (device.vid == EPSON_VID && device.pid == EPSON_PID) {
      printerAddress = device.address;
      printerConnected = true;
      inkInterfaceOpened = false;
    }
  });
  usb.onDeviceDisconnected([](const EspUsbHostDeviceInfo &device) {
    if (device.address == printerAddress) {
      printerConnected = false;
      printerAddress = 0;
      inkInterfaceOpened = false;
      printInProgress = false;
    }
  });
  usb.begin();

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(ssid, password);
  lastWifiRetry = millis();
  int wifiRetries = 0;
  while (WiFi.status() != WL_CONNECTED && wifiRetries < 30) {
    delay(500);
    wifiRetries++;
  }

  server.on("/api/printer", HTTP_GET, handlePrinter);
  server.on("/api/status", HTTP_GET, handlePrinter);
  server.on("/api/device-id", HTTP_GET, handleDeviceId);
  server.on("/api/usb-probe", HTTP_GET, handleUsbProbe);
  server.on("/api/print/test", HTTP_POST, handlePrintTest);
  server.on("/api/print", HTTP_POST, handlePrintComplete, handlePrintUpload);
  server.on("/api/print", HTTP_OPTIONS, handleOptions);
  server.on("/api/print/test", HTTP_OPTIONS, handleOptions);
  server.onNotFound(handleFiles);
  server.begin();
}

void loop() {
  ensureWiFiConnected();
  server.handleClient();
  delay(2);
}