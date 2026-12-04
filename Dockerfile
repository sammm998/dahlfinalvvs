# Single-container image: engine + API + built frontend (served by FastAPI). Used by Railway / any Docker host.
FROM node:20-alpine AS frontend
WORKDIR /fe
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --no-audit --no-fund
COPY frontend ./
RUN npm run build

# Motorn: Dahl Kalkylportalen (artefakten) körd headless som API – se motor/README.md. Bara ren JavaScript,
# så node_modules byggs här och kopieras; körtiden är Debians nodejs i slutbilden.
FROM node:20-bookworm-slim AS motor
WORKDIR /motor
COPY motor/package.json motor/package-lock.json ./
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund
COPY motor ./

# LibreDWG för PDF → DWG (vvs_engine/output/cad.py skriver DXF och låter dxf2dwg göra DWG av den). Byggs ur en
# fast version: Debians paket saknas i bookworm, och en ny master har brutit DXF-importen förut. Utan verktyget
# levereras DXF, så ett misslyckat bygge här är en sämre fil, inte en trasig tjänst.
FROM python:3.11-slim AS libredwg
RUN apt-get update && apt-get install -y --no-install-recommends git cmake build-essential ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch 0.15.9447 https://github.com/LibreDWG/libredwg.git /src \
 && cd /src && git submodule update --init --depth 1 \
 && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DDISABLE_WERROR=ON \
 && cmake --build build -j"$(nproc)" --target dxf2dwg dwg2dxf \
 && mkdir -p /out/bin /out/lib && cp build/dxf2dwg build/dwg2dxf /out/bin/ && cp -P build/libredwg.so* /out/lib/

FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
# What the OCR cross-check needs from the system, checked rather than guessed: the recogniser imports OpenCV,
# whose extension links against libGL and glib, and the slim image carries neither. Because the recogniser is
# imported on first use, the miss surfaced as "the check could not be run" on every sheet instead of as a
# missing dependency at build time. tests/test_image_dependencies.py reads this line against what the installed
# packages actually ask the loader for, so the two cannot drift apart.
#
# tesseract-ocr-swe: a scanned sheet or an image is read by OCR (vvs_engine/raster), and its room names and notes
# are Swedish - without the language Å, Ä and Ö are read as A and O.
#
# fonts-liberation is what the tender is set in. A slim Python image carries no fonts at all, so the font file
# the tender asked for was not there and every tender request answered with an error - the page said only
# "Hämtning misslyckades". The code now falls back to a built-in font rather than failing, and the package is
# installed so the fallback is never the one that is used.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 fonts-liberation tesseract-ocr tesseract-ocr-swe nodejs \
 && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt /app/backend/requirements.txt
COPY backend/requirements-ocr.txt /app/backend/requirements-ocr.txt
COPY backend/requirements-native.txt /app/backend/requirements-native.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt -r /app/backend/requirements-ocr.txt -r /app/backend/requirements-native.txt
COPY engine /app/engine
COPY backend /app/backend
COPY models /app/models
COPY reference_sources /app/reference_sources
RUN pip install --no-cache-dir -e /app/engine
COPY --from=frontend /fe/dist /app/frontend/dist
COPY --from=motor /motor /app/motor
RUN node --version && node -e "require('/app/motor/runtime.js')"
COPY --from=libredwg /out/bin/ /usr/local/bin/
COPY --from=libredwg /out/lib/ /usr/local/lib/
RUN ldconfig && dxf2dwg --version
# Left empty on purpose: an image that bakes in the word "unknown" answers the question "which code is running?"
# with something that looks like an answer, and the platform's own commit variable is then never consulted.
ARG VVS_BUILD=""
ENV VVS_BUILD=${VVS_BUILD}
ENV VVS_STATIC_DIR=/app/frontend/dist \
    VVS_STORAGE_ROOT=/data/storage \
    VVS_DATABASE_URL=sqlite:////data/vvs.db
WORKDIR /app/backend
EXPOSE 8000
ENV MOTOR_PORT=8790 MOTOR_URL=http://127.0.0.1:8790
# Motorn startas bredvid API:t och startas om om den stannar; API:t når den på 127.0.0.1 (/api/motor/*)
CMD ["sh", "-c", "(while true; do node /app/motor/server.js; echo 'motor stannade – startar om'; sleep 2; done) & exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
