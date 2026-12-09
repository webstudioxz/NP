from __future__ import annotations

import hmac
import io
import os
import threading
import time
from collections import defaultdict, deque

# Keep CPU thread usage bounded on the Render Free instance.
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("ORT_NUM_THREADS", "1")

from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError

from recipe_parser import parse_prescription

APP_VERSION = "0.1.0"
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}

app = FastAPI(
    title="Optical OCR Engine",
    version=APP_VERSION,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

_ocr_engine = None
_ocr_lock = threading.RLock()
_rate_lock = threading.Lock()
_rate_hits: dict[str, deque[float]] = defaultdict(deque)


def _check_rate_limit(ip: str) -> None:
    now = time.monotonic()
    with _rate_lock:
        hits = _rate_hits[ip]
        while hits and now - hits[0] > 600:
            hits.popleft()
        if len(hits) >= 10:
            raise HTTPException(status_code=429, detail="Límite temporal de análisis alcanzado")
        hits.append(now)
        if len(_rate_hits) > 2000:
            stale = [key for key, values in _rate_hits.items() if not values or now - values[-1] > 600]
            for key in stale:
                _rate_hits.pop(key, None)


def _authorized(authorization: str | None) -> None:
    expected = os.getenv("OCR_SERVICE_TOKEN", "")
    if not expected:
        raise HTTPException(status_code=503, detail="Servicio OCR no configurado")
    supplied = authorization or ""
    if not hmac.compare_digest(supplied, f"Bearer {expected}"):
        raise HTTPException(status_code=401, detail="No autorizado")


def _get_engine():
    global _ocr_engine
    if _ocr_engine is None:
        with _ocr_lock:
            if _ocr_engine is None:
                from rapidocr import RapidOCR
                _ocr_engine = RapidOCR()
    return _ocr_engine


@app.get("/health")
def health():
    return {"ok": True, "service": "optical-ocr", "version": APP_VERSION}


@app.post("/ocr/recipe")
async def read_recipe(
    request: Request,
    file: UploadFile = File(...),
    authorization: str | None = Header(default=None),
):
    _authorized(authorization)
    _check_rate_limit(request.client.host if request.client else "unknown")

    if file.content_type not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(status_code=415, detail="Solo se aceptan imágenes JPG, PNG o WebP")

    content = await file.read(MAX_UPLOAD_BYTES + 1)
    await file.close()
    if not content or len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="La imagen supera el límite de 5 MB")

    try:
        with Image.open(io.BytesIO(content)) as source:
            if source.format not in ALLOWED_FORMATS:
                raise HTTPException(status_code=415, detail="Formato de imagen no permitido")
            if source.width < 100 or source.height < 100:
                raise HTTPException(status_code=400, detail="La imagen es demasiado pequeña")
            if source.width * source.height > MAX_IMAGE_PIXELS:
                raise HTTPException(status_code=413, detail="La resolución de la imagen es demasiado alta")
            source.verify()

        with Image.open(io.BytesIO(content)) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.thumbnail((1800, 1800))
            import numpy as np
            pixels = np.asarray(image)

        with _ocr_lock:
            result = _get_engine()(pixels)

        lines = list(getattr(result, "txts", None) or [])
        scores = list(getattr(result, "scores", None) or [])
        parsed = parse_prescription(lines, scores)
        return {
            "ok": True,
            "engine": "RapidOCR",
            "version": APP_VERSION,
            "extracted": parsed,
            "message": "La lectura no confirma una receta médica ni autoriza la fabricación.",
        }
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(status_code=400, detail="No se pudo leer la imagen. Sube una fotografía nítida.")
    except Exception:
        # Do not log or return OCR text, uploaded bytes, or medical data.
        raise HTTPException(status_code=503, detail="No se pudo completar el análisis. Usa el contacto por WhatsApp.")
