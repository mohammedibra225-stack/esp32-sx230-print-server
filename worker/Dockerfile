# Render-only service. The Windows FILE: workflow does not use this image.
FROM python:3.12-slim-bookworm

ENV DEBIAN_FRONTEND=noninteractive
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        cups \
        cups-filters \
        curl \
        fonts-dejavu-core \
        fonts-liberation \
        gosu \
        ghostscript \
        libreoffice-calc \
        libreoffice-impress \
        libreoffice-writer \
        build-essential \
        autoconf \
        automake \
        libtool \
        libcups2-dev \
        libcupsimage2-dev \
    && rm -rf /var/lib/apt/lists/*

# Build the pinned Epson filter and pass the requested CUPS orientation to it.
ARG ESC_PR_COMMIT=8e9d6ead3924c98f0545017d30844e0f1dcfeed2
COPY worker/patch_escpr.py /tmp/patch_escpr.py
RUN curl -fsSL \
       "https://github.com/vmartins/epson-inkjet-printer-escpr/archive/${ESC_PR_COMMIT}.tar.gz" \
       -o /tmp/epson-escpr.tar.gz \
    && mkdir -p /tmp/epson-escpr \
    && tar -xzf /tmp/epson-escpr.tar.gz --strip-components=1 -C /tmp/epson-escpr \
    && python /tmp/patch_escpr.py /tmp/epson-escpr/src/filter.c /tmp/epson-escpr/src/wrapper.c \
    && cd /tmp/epson-escpr \
    && ./configure --prefix=/usr \
       --with-cupsfilterdir=/usr/lib/cups/filter \
       --with-cupsppddir=/usr/share/cups/model \
    && make -j"$(nproc)" \
    && make install \
    && rm -rf /tmp/epson-escpr /tmp/epson-escpr.tar.gz /tmp/patch_escpr.py

# This PPD identifies the actual SX230 model.
RUN install -d /app/ppd \
    && curl -fsSL \
       "https://raw.githubusercontent.com/vmartins/epson-inkjet-printer-escpr/${ESC_PR_COMMIT}/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd" \
       -o /app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd \
    && curl -fsSL \
       "https://raw.githubusercontent.com/vmartins/epson-inkjet-printer-escpr/${ESC_PR_COMMIT}/COPYING" \
       -o /app/ppd/COPYING \
    && grep -q 'ModelName:.*Epson Stylus SX230' /app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd \
    && grep -q 'cupsFilter:.*epson-escpr-wrapper' /app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd

COPY worker/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY worker/worker.py /app/worker.py

ENV HOMEPRINT_WORKER_MODE=render-escpr \
    SX230_PPD=/app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd

RUN useradd --create-home --uid 10001 appuser \
    && chown -R appuser:appuser /app \
    && sed -i '/^[[:space:]]*TempDir[[:space:]]/d' /etc/cups/cups-files.conf \
    && printf '\nTempDir /tmp\nLogFilePerm 0644\n' >> /etc/cups/cups-files.conf \
    && cupsd \
    && sleep 1 \
    && lpadmin -p cupsfilter -E -v socket://127.0.0.1:9100 -P /app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd \
    && lpstat -l -p cupsfilter \
    && test -f /etc/cups/ppd/cupsfilter.ppd \
    && python -c "from PIL import Image; Image.new('RGB', (128, 64), 'white').save('/tmp/sx230-probe-landscape.pdf', 'PDF', resolution=72.0)" \
    && python -c "from pathlib import Path; from worker import pdf_to_prn; source=Path('/tmp/sx230-probe-landscape.pdf'); landscape=Path('/tmp/sx230-probe-landscape.prn'); pdf_to_prn(source, landscape, 'landscape', 'color'); landscape_data=landscape.read_bytes(); assert landscape_data and not landscape_data.startswith((b'%!PS', b'%PDF')) and b'\\x1b' in landscape_data, 'SX230 conversion returned non-printer data'; assert b'FE=SE' in landscape_data, 'Landscape PRN is missing Epson FE=SE feed command'; portrait=Path('/tmp/sx230-probe-portrait.prn'); pdf_to_prn(source, portrait, 'portrait', 'color'); portrait_data=portrait.read_bytes(); assert b'FE=SE' not in portrait_data, 'Portrait PRN unexpectedly contains landscape FE=SE feed command'" \
    || { tail -n 60 /var/log/cups/error_log; exit 1; } \
    && rm /tmp/sx230-probe-landscape.pdf /tmp/sx230-probe-landscape.prn /tmp/sx230-probe-portrait.prn

EXPOSE 8000
CMD ["sh", "-c", "cupsd && sleep 1 && lpadmin -p cupsfilter -E -v socket://127.0.0.1:9100 -P /app/ppd/Epson-Stylus_SX230-epson-escpr-en.ppd && lpstat -l -p cupsfilter && exec gosu appuser uvicorn worker:app --host 0.0.0.0 --port ${PORT:-8000}"]
