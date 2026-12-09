"""Conservative parser for optical prescriptions.

This module extracts candidates from OCR text. It never diagnoses or confirms
a prescription; every result must be reviewed by the store owner.
"""
from __future__ import annotations

import re
from typing import Any

EYE_MARKERS = {
    "OD": re.compile(r"\b(?:OD|O\.D\.|RIGHT|RE)\b", re.IGNORECASE),
    "OI": re.compile(r"\b(?:OI|OS|O\.I\.|O\.S\.|LEFT|LE)\b", re.IGNORECASE),
}
NUMBER = re.compile(r"(?<![A-Z0-9])([+-]?\s*\d{1,3}(?:[.,]\d{1,2})?)(?!\d)", re.IGNORECASE)


def _normalise_number(value: str) -> float | None:
    value = re.sub(r"\s+", "", value).replace(",", ".")
    try:
        return float(value)
    except ValueError:
        return None


def _extract_values(text: str) -> dict[str, float | int | None]:
    matches = NUMBER.findall(text)
    values = [_normalise_number(item) for item in matches]
    values = [item for item in values if item is not None]

    if len(values) < 3:
        return {"sphere": None, "cylinder": None, "axis": None}

    sphere, cylinder, axis = values[:3]
    if not (-30 <= sphere <= 30):
        sphere = None
    if not (-10 <= cylinder <= 10):
        cylinder = None
    if not (0 <= axis <= 180 and float(axis).is_integer()):
        axis = None

    return {
        "sphere": sphere,
        "cylinder": cylinder,
        "axis": int(axis) if axis is not None else None,
    }


def parse_prescription(lines: list[str], scores: list[float] | None = None) -> dict[str, Any]:
    cleaned = [re.sub(r"\s+", " ", str(line)).strip() for line in lines if str(line).strip()]
    combined = "\n".join(cleaned)
    eyes: dict[str, dict[str, Any] | None] = {"OD": None, "OI": None}

    for index, line in enumerate(cleaned):
        for eye, marker in EYE_MARKERS.items():
            match = marker.search(line)
            if not match or eyes[eye] is not None:
                continue

            # Read the remainder of the eye row and at most two following OCR rows.
            fragments = [line[match.end():]]
            for next_line in cleaned[index + 1:index + 3]:
                if any(pattern.search(next_line) for pattern in EYE_MARKERS.values()):
                    break
                fragments.append(next_line)

            values = _extract_values(" ".join(fragments))
            if all(values[key] is not None for key in ("sphere", "cylinder", "axis")):
                score = scores[index] if scores and index < len(scores) else None
                eyes[eye] = {
                    **values,
                    "ocr_score": round(float(score), 4) if score is not None else None,
                }

    found = any(eyes.values())
    return {
        "eyes": eyes,
        "raw_text": combined[:12000],
        "status": "needs_owner_review" if found else "needs_manual_review",
        "review_required": True,
        "notice": (
            "Lectura automática orientativa. El propietario debe comprobar la receta original "
            "antes de confirmar medidas, precio o fabricación."
        ),
    }
