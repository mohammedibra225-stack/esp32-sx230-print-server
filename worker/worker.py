import logging
import os
import shutil
import socket
import subprocess
import tempfile
import threading
from collections import deque
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from PIL import Image
from starlette.concurrency import run_in_threadpool

MAX_FILE_SIZE = 25 * 1024 * 1024
RAW_EXTS = {".prn", ".raw", ".bin"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
OFFICE_EXTS = {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".txt", ".rtf"}
PDF_EXTS = {".pdf"}
WORKER_MODE = os.environ.get("HOMEPRINT_WORKER_MODE", "windows-file-print-bypass")
DEFAULT_PPD = "/app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd"
CUPS_QUEUE = "cupsfilter"
CUPS_CAPTURE_PORT = 9100
_CUPS_PRINT_LOCK = threading.Lock()
_LOGGER = logging.getLogger(__name__)

ALLOWED_ORIGINS = [
    "http://192.168.1.15",
    "http://localhost",
    "http://localhost:8000",
    "http://127.0.0.1",
    "http://127.0.0.1:8000",
]
ALLOWED_ORIGINS.extend(
    origin.strip()
    for origin in os.environ.get("CORS_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
)

app = FastAPI(title="SX230 Print Worker", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Disposition",
        "X-Print-Bypass",
        "X-Print-Format",
        "X-Print-Orientation",
        "X-Print-Color-Mode",
    ],
)


def find_libreoffice() -> str | None:
    for candidate in (
        shutil.which("soffice"),
        shutil.which("libreoffice"),
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    ):
        if candidate and Path(candidate).exists():
            return str(candidate)
    return None


def find_escpr_ppd() -> Path | None:
    configured = os.environ.get("SX230_PPD", DEFAULT_PPD)
    ppd = Path(configured)
    return ppd if ppd.is_file() else None


def find_lp() -> str | None:
    return shutil.which("lp")


def escpr_backend_available() -> bool:
    return bool(find_lp() and find_escpr_ppd())


def cups_print_options(orientation: str, color_mode: str) -> list[str]:
    if orientation not in {"auto", "portrait", "landscape"}:
        raise ValueError("orientation doit être auto, portrait ou landscape")
    if color_mode not in {"color", "monochrome"}:
        raise ValueError("color_mode doit être color ou monochrome")

    options = ["PageSize=A4", f"Ink={'MONO' if color_mode == 'monochrome' else 'COLOR'}"]
    if orientation == "landscape":
        options.append("landscape")
    elif orientation == "portrait":
        options.append("orientation-requested=3")
    return options


def validate_prn_output(out_prn: Path) -> None:
    with out_prn.open("rb") as output:
        header = output.read(65536)
    if header.startswith((b"%!PS", b"%PDF")) or b"\x1b" not in header:
        if header.startswith(b"%!PS"):
            reason = "Le pilote a produit du PostScript."
        elif header.startswith(b"%PDF"):
            reason = "Le pilote a produit un PDF non converti."
        else:
            reason = (
                f"Aucune séquence ESC détectée dans le flux de {out_prn.stat().st_size} octets "
                f"(signature {header[:8].hex(' ') or 'vide'})."
            )
        raise HTTPException(
            status_code=502,
            detail=(
                f"Le filtre SX230 n’a pas produit un flux d’imprimante Epson valide : {reason} "
                "Le document n’a pas été transmis à HOME PRINT."
            ),
        )


def cancel_pending_cups_jobs() -> str:
    proc = subprocess.run(
        ["cancel", "-a", CUPS_QUEUE],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    if proc.returncode != 0:
        return f" Annulation CUPS impossible : {proc.stderr.strip() or proc.stdout.strip()}"
    return ""


def accept_printer_stream(listener: socket.socket) -> socket.socket:
    while True:
        connection, _ = listener.accept()
        connection.settimeout(10)
        try:
            prefix = connection.recv(16, socket.MSG_PEEK)
        except TimeoutError:
            connection.close()
            continue
        if not prefix or prefix.startswith((b"GET ", b"HEAD ", b"POST ", b"OPTIONS ")):
            _LOGGER.info("Ignoring non-print connection on CUPS capture socket.")
            connection.close()
            continue
        return connection


def cups_diagnostics() -> str:
    proc = subprocess.run(
        ["lpstat", "-W", "not-completed", "-o", CUPS_QUEUE],
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    details = proc.stdout.strip() or proc.stderr.strip() or "CUPS ne signale aucun job en attente."
    log_path = Path("/var/log/cups/error_log")
    if log_path.is_file():
        try:
            with log_path.open(encoding="utf-8", errors="replace") as log_file:
                log_lines = deque(log_file, maxlen=30)
        except PermissionError:
            details += "\nLe journal CUPS est inaccessible à l’utilisateur du worker."
        else:
            if log_lines:
                details += "\n" + "".join(log_lines)
    return details


def image_to_a4_pdf(src: Path, dst_pdf: Path) -> None:
    with Image.open(src) as img:
        img = img.convert("RGB")
        is_landscape = img.width > img.height
        a4_px = (1754, 1240) if is_landscape else (1240, 1754)
        canvas = Image.new("RGB", a4_px, (255, 255, 255))
        img.thumbnail(a4_px, Image.Resampling.LANCZOS)
        offset = ((a4_px[0] - img.width) // 2, (a4_px[1] - img.height) // 2)
        canvas.paste(img, offset)
        canvas.save(dst_pdf, "PDF", resolution=150.0)


def to_pdf(src: Path, workdir: Path) -> Path:
    ext = src.suffix.lower()
    dst_pdf = workdir / "normalized.pdf"

    if ext in PDF_EXTS:
        shutil.copy2(src, dst_pdf)
        return dst_pdf

    if ext in IMAGE_EXTS:
        image_to_a4_pdf(src, dst_pdf)
        return dst_pdf

    if ext in OFFICE_EXTS:
        soffice = find_libreoffice()
        if not soffice:
            raise HTTPException(
                status_code=501,
                detail="LibreOffice non installé sur le worker pour convertir les documents Office/TXT.",
            )
        cmd = [
            soffice,
            "--headless",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
            str(workdir),
            str(src),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=90)
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(status_code=504, detail="LibreOffice a dépassé 90 secondes pour convertir le document.") from exc
        produced = workdir / f"{src.stem}.pdf"
        if proc.returncode != 0 or not produced.exists():
            raise HTTPException(
                status_code=500,
                detail=f"Échec conversion LibreOffice : {proc.stderr.strip() or proc.stdout.strip()}",
            )
        shutil.copy2(produced, dst_pdf)
        return dst_pdf

    raise HTTPException(status_code=415, detail=f"Format non supporté : {ext}")


def pdf_to_prn(
    pdf_path: Path,
    out_prn: Path,
    orientation: str = "auto",
    color_mode: str = "color",
) -> None:
    custom_cmd = os.environ.get("SX230_PRN_CMD")
    if custom_cmd:
        if orientation != "auto" and "{orientation}" not in custom_cmd:
            raise HTTPException(
                status_code=501,
                detail="Le filtre SX230_PRN_CMD configuré ne prend pas en charge l’orientation demandée.",
            )
        if color_mode != "color" and "{color_mode}" not in custom_cmd:
            raise HTTPException(
                status_code=501,
                detail="Le filtre SX230_PRN_CMD configuré ne prend pas en charge le noir et blanc demandé.",
            )
        cmd = custom_cmd.format(
            input=str(pdf_path),
            output=str(out_prn),
            orientation=orientation,
            color_mode=color_mode,
        )
        proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0 or not out_prn.exists():
            raise HTTPException(
                status_code=500,
                detail=f"Échec filtre SX230 : {proc.stderr.strip() or proc.stdout.strip()}",
            )
        validate_prn_output(out_prn)
        return

    lp = find_lp()
    ppd = find_escpr_ppd()
    if lp and ppd:
        with _CUPS_PRINT_LOCK:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                listener.bind(("127.0.0.1", CUPS_CAPTURE_PORT))
                listener.listen(1)
                listener.settimeout(180)

                try:
                    lp_options = cups_print_options(orientation, color_mode)
                    lp_command = [lp, "-d", CUPS_QUEUE]
                    for option in lp_options:
                        lp_command.extend(("-o", option))
                    lp_command.append(str(pdf_path))
                    proc = subprocess.run(
                        lp_command,
                        capture_output=True,
                        text=True,
                        timeout=30,
                        check=False,
                    )
                except subprocess.TimeoutExpired as exc:
                    cancel_detail = cancel_pending_cups_jobs()
                    detail = "L’envoi du document à CUPS a dépassé 30 secondes." + cancel_detail
                    raise HTTPException(status_code=504, detail=detail) from exc
                if proc.returncode != 0:
                    detail = proc.stderr.strip() or proc.stdout.strip()
                    _LOGGER.error("Échec de soumission CUPS: %s", cups_diagnostics())
                    raise HTTPException(status_code=500, detail=f"Échec de soumission du job CUPS : {detail}")

                try:
                    connection = accept_printer_stream(listener)
                except TimeoutError as exc:
                    diagnostics = cups_diagnostics()
                    _LOGGER.error("Aucun flux du pilote Epson; état CUPS:\n%s", diagnostics)
                    detail = "Le pilote Epson n’a envoyé aucun flux au port de capture.\n" + diagnostics
                    detail += cancel_pending_cups_jobs()
                    raise HTTPException(status_code=504, detail=detail) from exc

                connection.settimeout(30)
                with connection, out_prn.open("wb") as output:
                    total_size = 0
                    try:
                        while chunk := connection.recv(65536):
                            total_size += len(chunk)
                            if total_size > MAX_FILE_SIZE:
                                detail = "Le flux Epson généré dépasse la limite de 25 Mo de l’ESP32."
                                detail += cancel_pending_cups_jobs()
                                raise HTTPException(status_code=413, detail=detail)
                            output.write(chunk)
                    except TimeoutError as exc:
                        detail = "Le pilote Epson a interrompu le flux avant sa fin." + cancel_pending_cups_jobs()
                        raise HTTPException(
                            status_code=504,
                            detail=detail,
                        ) from exc

        if not out_prn.exists() or not out_prn.stat().st_size:
            raise HTTPException(status_code=502, detail="Le filtre Epson a produit un flux vide.")
        validate_prn_output(out_prn)
        return

    raise HTTPException(
        status_code=501,
        detail=(
            "Conversion PDF vers PRN indisponible : le filtre Epson ESC/P-R SX230 n’est pas installé/configuré. "
            "Sous Windows, imprime le document avec « EPSON SX235 Series » vers le port FILE:, "
            "puis importe le .prn généré dans HOME PRINT (bypass natif)."
        ),
    )


def convert_document(
    data: bytes,
    ext: str,
    original_name: str,
    orientation: str = "auto",
    color_mode: str = "color",
) -> tuple[bytes, str]:
    with tempfile.TemporaryDirectory() as tmp:
        workdir = Path(tmp)
        src = workdir / f"input{ext}"
        src.write_bytes(data)

        pdf_path = to_pdf(src, workdir)
        out_prn = workdir / f"{Path(original_name).stem}.prn"
        pdf_to_prn(pdf_path, out_prn, orientation, color_mode)
        if out_prn.stat().st_size > MAX_FILE_SIZE:
            raise HTTPException(status_code=413, detail="Le flux Epson généré dépasse la limite de 25 Mo de l’ESP32.")
        return out_prn.read_bytes(), out_prn.name


@app.get("/health")
def health():
    has_custom_filter = bool(os.environ.get("SX230_PRN_CMD"))
    has_escpr_filter = escpr_backend_available()
    has_prn_filter = has_custom_filter or has_escpr_filter
    if has_escpr_filter:
        message = (
            "Conversion active avec le filtre Epson ESC/P-R et le profil Stylus SX230. "
            "Le flux généré est destiné à la SX230; l’impression physique doit être validée sur votre matériel."
        )
    elif has_custom_filter:
        message = "Un filtre PRN personnalisé est configuré via SX230_PRN_CMD."
    elif WORKER_MODE == "windows-file-print-bypass":
        message = (
            "Bypass .prn/.raw/.bin actif. Sous Windows, génère un .prn avec "
            "EPSON SX235 Series vers FILE: puis envoie-le depuis HOME PRINT."
        )
    else:
        message = (
            "Bypass .prn/.raw/.bin actif. Aucun backend PRN Epson n’est configuré "
            "pour la conversion automatique PDF."
        )
    return {
        "status": "ok",
        "mode": WORKER_MODE,
        "raw_bypass": True,
        "automatic_pdf_to_prn": has_prn_filter,
        "escpr_filter_available": has_escpr_filter,
        "office_conversion": find_libreoffice() is not None,
        "libreoffice": find_libreoffice() is not None,
        "sx230_cmd_configured": has_custom_filter,
        "sx230_ppd_configured": find_escpr_ppd() is not None,
        "message": message,
    }


@app.post("/convert-to-prn")
async def convert_to_prn(
    file: UploadFile = File(...),
    orientation: str = Form(default="auto"),
    color_mode: str = Form(default="color"),
):
    original_name = Path(file.filename or "document").name
    ext = Path(original_name).suffix.lower()

    if ext not in RAW_EXTS | IMAGE_EXTS | OFFICE_EXTS | PDF_EXTS:
        raise HTTPException(status_code=415, detail=f"Format non supporté : {ext or 'inconnu'}")

    data = bytearray()
    while chunk := await file.read(1024 * 1024):
        data.extend(chunk)
        if len(data) > MAX_FILE_SIZE:
            raise HTTPException(status_code=413, detail="Le fichier dépasse la limite de 25 Mo.")
    if not data:
        raise HTTPException(status_code=400, detail="Fichier vide.")

    if ext in RAW_EXTS:
        return Response(
            content=bytes(data),
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(original_name)}",
                "X-Print-Bypass": "raw",
            },
        )

    if orientation not in {"auto", "portrait", "landscape"}:
        raise HTTPException(status_code=422, detail="Orientation invalide : choisissez auto, portrait ou landscape.")
    if color_mode not in {"color", "monochrome"}:
        raise HTTPException(status_code=422, detail="Mode couleur invalide : choisissez color ou monochrome.")

    if not os.environ.get("SX230_PRN_CMD") and not escpr_backend_available():
        windows_action = (
            "Sous Windows, imprime ce fichier avec « EPSON SX235 Series » vers "
            "le port FILE:, puis importe le .prn généré dans HOME PRINT."
            if WORKER_MODE == "windows-file-print-bypass" else
            "Pour l’imprimer immédiatement, génère un .prn avec le pilote Windows "
            "EPSON SX235 Series vers FILE:, puis importe-le dans HOME PRINT."
        )
        raise HTTPException(
            status_code=501,
            detail=(
                f"Conversion automatique vers un PRN Epson indisponible (mode {WORKER_MODE}). "
                f"{windows_action} La conversion PDF automatique nécessitera un backend "
                "PRN Epson réel."
            ),
        )

    prn_bytes, output_name = await run_in_threadpool(
        convert_document,
        bytes(data),
        ext,
        original_name,
        orientation,
        color_mode,
    )
    return Response(
        content=prn_bytes,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(output_name)}",
            "X-Print-Bypass": "converted",
            "X-Print-Format": "escpr",
            "X-Print-Orientation": orientation,
            "X-Print-Color-Mode": color_mode,
        },
    )