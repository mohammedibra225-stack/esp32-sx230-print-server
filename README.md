# ESP32-S3 USB Host Print Server (Epson Stylus SX230)

Standalone web-based print server without a permanent PC or Raspberry Pi relay, built around an **ESP32-S3 YD-ESP32-23 V1.3** (16 MB Flash, 8 MB PSRAM) in **USB Host** mode connected to an **Epson Stylus SX230**, paired with a LittleFS web UI and a **FastAPI** worker (`worker/worker.py`).

## Architecture

- **Firmware / USB Host Transport**: ESP32-S3 (`EspUsbHost`), target `VID: 0x04B8`, `PID: 0x0881`, interface `1`, endpoints `OUT 0x04` / `IN 0x85`.
- **Web Interface (LittleFS)**: `http://192.168.1.15` (`index.html`, `js/app.js`, `js/print.js`) — dashboard, print queue, printer status, and direct submission (`POST /api/print`).
- **FastAPI Worker**: `http://localhost:8000` (`GET /health`, `.prn`/`.raw`/`.bin` bypass, prepared for containerized migration to Render).
- **Verified Binary Protocol**: Epson stream validated against `TD1.prn` (590,973 bytes, `EJL 1284.4` + `ESC/P2` + `REMOTE1`).

## Printing Workflow

1. **Raw bypass (`.prn`, `.raw`, `.bin`)**: direct upload to the ESP32-S3 `POST /api/print` endpoint (physically verified: `received: 590973`, `written: 590973`, `status: "ready"`).
2. **Windows-native workflow (no Linux)**: generate test `.prn` spools via the `EPSON SX235 Series` driver on the `FILE:` port, inspect headers, and submit through `HOME PRINT`.
3. **Cloud roadmap**: containerized Render worker for automated document-to-SX230 stream conversion.

## Repository Layout

- `index.html`, `js/app.js`, `js/print.js`: web UI (classic scripts, no ES modules).
- `data/`: assets served from LittleFS (kept separate from worker files).
- `worker/worker.py`: local FastAPI service (CORS, `/health`, safe raw stream handling).

## Hardware Integration

- Compact enclosure with cutouts for both USB connectors, non-conductive isolation (no aluminum foil or expanded polystyrene), and mechanical retention designed to reduce strain on the PCB.

## Author

**BENABDALLAH Mohammed Ibrahim** — Double-Degree Engineering & Master in Automation (ESSAT Tlemcen).  
Portfolio: https://mohammedibra225-stack.github.io/BIM/