```markdown
# 🖨️ ESP32-S3 USB Host Print Server (Epson Stylus SX230)

[![ESP32-S3](https://img.shields.io/badge/Hardware-ESP32--S3%20(16MB%2F8MB)-blue?logo=espressif)](https://www.espressif.com/)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI-009688?logo=fastapi)](https://fastapi.tiangolo.com/)
[![LittleFS](https://img.shields.io/badge/Web%20UI-LittleFS-orange)](https://github.com/littlefs-project/littlefs)
[![Printer](https://img.shields.io/badge/Printer-Epson%20Stylus%20SX230-003399)](https://www.epson.com/)

A standalone, web-based remote print server that eliminates the need for a permanent PC or Raspberry Pi relay. Built around an **ESP32-S3 YD-ESP32-23 V1.3** (16 MB Flash, 8 MB PSRAM) operating in **USB Host** mode connected directly to an **Epson Stylus SX230**, paired with an embedded **LittleFS** web interface and an optional **FastAPI** worker.

---

## ✨ Key Features

- 🔌 **Direct USB Host Streaming**: Drives the Epson Stylus SX230 directly from the ESP32-S3 (`EspUsbHost`), bypassing traditional OS print servers.
- 🌐 **Embedded Web Interface**: Served directly from the ESP32-S3 flash via **LittleFS** (`http://192.168.1.15`), featuring a dashboard, print queue, printer status, and direct file upload.
- ⚡ **Raw Binary Bypass**: Direct streaming of `.prn`, `.raw`, and `.bin` spool files straight to `POST /api/print`.
- 🪟 **Windows-Native Workflow (No Linux/WSL Required)**: Generates compatible Epson spools via the standard `EPSON SX235 Series` driver on the `FILE:` port.
- ☁️ **Cloud-Ready Worker**: Local **FastAPI** worker (`worker/worker.py`) with CORS, `/health` endpoint, and a `render.yaml` configuration ready for containerized deployment on Render.

---

## 🏗️ System Architecture

```text
[ Browser / Client ]
        │
        ├──► (Raw .prn / .raw / .bin) ──────────────────────────┐
        │                                                       ▼
        └──► [ FastAPI Worker (localhost:8000 / Render) ] ──► [ ESP32-S3 YD-ESP32-23 V1.3 ]
                    • /health                                   • LittleFS Web UI (192.168.1.15)
                    • /convert-to-prn (Cloud Roadmap)           • POST /api/print
                                                                │
                                                                ▼ (USB Host: OUT 0x04 / IN 0x85)
                                                        [ Epson Stylus SX230 ]
                                                          (VID: 0x04B8 / PID: 0x0881)

```

### Technical Specifications

* **MCU**: ESP32-S3 YD-ESP32-23 V1.3 (16 MB Flash, 8 MB PSRAM)
* **Target Printer**: Epson Stylus SX230
* `VID`: `0x04B8` | `PID`: `0x0881`
* Interface: `1` | Bulk Endpoints: `OUT 0x04` / `IN 0x85`


* **Verified Printer Language**: `EJL 1284.4` + `ESC/P2` + `REMOTE1` (`ESC ( R`)
* **Physical Validation**: Tested with `TD1.prn` (590,973 bytes) → `received: 590973`, `written: 590973`, `status: "ready"`.

---

## 📂 Repository Structure

```text
.
├── HOMEPRINT_ESP32.ino      # Main ESP32-S3 firmware (Wi-Fi, Web Server, USB Host)
├── usb_probe.h              # USB descriptor & endpoint probing helpers
├── partitions.csv           # Custom 16MB Flash partition table for LittleFS
├── data/                    # Static assets served from LittleFS (Web UI)
│   ├── index.html           # Main dashboard & HOME PRINT interface
│   └── js/
│       ├── app.js           # Core UI navigation & status polling
│       └── print.js         # Upload logic & raw .prn bypass routing
├── worker/
│   └── worker.py            # FastAPI local worker (CORS, /health, raw handling)
├── render.yaml              # Render deployment blueprint (cloud roadmap)
├── LISEZ_MOI.txt            # Local project notes (FR)
└── README.md                # Project documentation

```

---

## 🚀 How to Implement & Run This Project

### 1. 🛠️ Hardware Setup

1. Connect the **Epson Stylus SX230** to the **USB OTG / Host port** of the ESP32-S3 YD-ESP32-23 V1.3.
2. Power the ESP32-S3 via its dedicated **UART / Power USB port** (ensure a stable 5V supply).
3. *(Optional Enclosure)* Mount the board inside a compact box with clean cutouts for both USB ports to relieve mechanical stress on the PCB. Avoid conductive materials (like aluminum foil) and static-prone expanded polystyrene under the board.

### 2. ⚙️ Flash the ESP32-S3 Firmware (Arduino IDE)

1. Open `HOMEPRINT_ESP32.ino` in **Arduino IDE**.
2. Install the required libraries:
* `EspUsbHost`
* `LittleFS` (built into the ESP32 Arduino core)


3. Configure **Tools** settings for **YD-ESP32-23 V1.3**:
* **Board**: `ESP32S3 Dev Module`
* **Flash Size**: `16MB (128Mb)`
* **PSRAM**: `OPI PSRAM`
* **Partition Scheme**: Use the custom `partitions.csv` provided in the repo.


4. Set your Wi-Fi credentials in the firmware (if not already configured) and click **Upload**.

### 3. Upload the Web Interface (LittleFS)

1. Ensure all web assets reside inside the `data/` folder (keep `worker/` outside `data/`).
2. Use the Arduino IDE **LittleFS Data Upload** plugin to flash the `data/` directory onto the ESP32-S3.
3. Open your serial monitor to confirm the IP address (e.g., `http://192.168.1.15`).

### 4. 🐍 Run the Local FastAPI Worker (Optional)

If you want to run the companion API locally on Windows:

```cmd
cd worker
pip install fastapi uvicorn python-multipart
uvicorn worker:app --host 0.0.0.0 --port 8000

```

Verify the worker is alive:

* Health check: `GET http://localhost:8000/health`

### 5. 🖨️ Print a Document (Raw `.prn` Bypass Workflow on Windows)

Without Linux/WSL installed locally, you can generate valid Epson print streams natively on Windows:

1. Open any PDF or document on Windows and click **Print**.
2. Select the **`EPSON SX235 Series`** printer configured on the **`FILE:`** port.
3. Save the output file as `document.prn`.
4. Open the ESP32-S3 Web UI at `http://192.168.1.15/#print`.
5. Upload `document.prn` and click **Send** — the UI automatically bypasses the worker and streams directly to `POST /api/print`.

---

## 🔌 API Endpoints

### ESP32-S3 (`http://192.168.1.15`)

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/printer` | Returns USB connection status, `jobsCount`, and `lastPrintResult` |
| `POST` | `/api/print` | Accepts raw `.prn` / `.raw` / `.bin` binary streams for USB Host printing |

### FastAPI Worker (`http://localhost:8000`)

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Worker health and mode check |
| `POST` | `/convert-to-prn` | Handles raw bypass or returns `501` locally until containerized on Render |

---

## 🗺️ Roadmap

* [x] ESP32-S3 USB Host detection & bulk transfer to Epson Stylus SX230
* [x] Physical print confirmation (`TD1.prn`, 590,973 bytes)
* [x] Embedded LittleFS Web UI with raw `.prn` bypass
* [x] FastAPI worker with CORS & `/health` endpoint
* [x] Compact enclosure integration with strain-relieved USB cutouts
* [ ] Containerized Render worker (`Dockerfile` with CUPS + Ghostscript + Gutenprint) for automated PDF-to-`.prn` conversion

---

## 👨‍💻 Author

**BENABDALLAH Mohammed Ibrahim**

Double-Degree Engineering & Master's Student in Automation — *Higher School of Applied Sciences of Tlemcen (ESSAT Tlemcen)*

🌐 Portfolio: [https://mohammedibra225-stack.github.io/BIM/](https://mohammedibra225-stack.github.io/BIM/)

```

```