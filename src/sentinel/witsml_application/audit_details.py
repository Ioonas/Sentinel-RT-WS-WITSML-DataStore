"""Detalles de auditoría para operaciones WMLS.

Extrae de la petición solo identificadores (uid, uidWell, uidWellbore), nunca el
XML ni los datos. La lectura es incremental y se detiene al reunir los objetos de
primer nivel, así que un registro con millones de puntos no se recorre completo.
"""

from __future__ import annotations

import io
from typing import Any

from lxml import etree

from sentinel.witsml_application.domain.codes import base_message
from sentinel.witsml_application.domain.errors import WitsmlError
from sentinel.witsml_application.ports import StoreResult

MAX_UIDS = 20
MAX_TEXT = 500
MAX_OPTIONS = 300


def _clip(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    return value if len(value) <= limit else f"{value[:limit]}…"


def request_identifiers(xml: str | None) -> dict[str, Any]:
    """uids de los objetos de primer nivel de XMLin/QueryIn, sin cargar el documento."""
    found: dict[str, Any] = {}
    if not xml or not xml.strip():
        return found
    uids: list[str] = []
    wells: list[str] = []
    wellbores: list[str] = []
    total = 0
    depth = 0
    try:
        events = etree.iterparse(
            io.BytesIO(xml.encode("utf-8")),
            events=("start", "end"),
            resolve_entities=False,
            no_network=True,
            load_dtd=False,
            remove_comments=True,
        )
        for event, element in events:
            if event == "start":
                depth += 1
                if depth == 2:
                    total += 1
                    if len(uids) < MAX_UIDS:
                        uids.append(element.get("uid") or "")
                        wells.append(element.get("uidWell") or "")
                        wellbores.append(element.get("uidWellbore") or "")
            else:
                depth -= 1
                if depth == 1 and total >= MAX_UIDS:
                    break
                # Libera lo ya leído: los datos de un registro no se acumulan.
                element.clear()
    except (etree.XMLSyntaxError, ValueError, UnicodeError):
        # Petición mal formada o nodo de texto gigante: se conserva lo leído hasta ahí.
        pass

    if total:
        found["objects_in_request"] = total
    named = [uid for uid in uids if uid]
    if named:
        found["uids"] = named
    distinct_wells = sorted({uid for uid in wells if uid})
    if len(distinct_wells) == 1:
        found["uid_well"] = distinct_wells[0]
    elif distinct_wells:
        found["uid_wells"] = distinct_wells
    distinct_wellbores = sorted({uid for uid in wellbores if uid})
    if len(distinct_wellbores) == 1:
        found["uid_wellbore"] = distinct_wellbores[0]
    elif distinct_wellbores:
        found["uid_wellbores"] = distinct_wellbores
    return found


def wmls_details(
    operation: str,
    *,
    request_xml: str | None,
    options_xml: str | None,
    error: WitsmlError | None = None,
    outcome: StoreResult | None = None,
) -> tuple[str | None, dict[str, Any]]:
    """Devuelve (uid principal, detalles) para un evento WMLS."""
    details: dict[str, Any] = {"operation": operation}
    details.update(request_identifiers(request_xml))
    if request_xml:
        details["request_chars"] = len(request_xml)
    options = _clip(options_xml, MAX_OPTIONS)
    if options:
        details["options"] = options
    if error is not None:
        details["wmls_code"] = error.wmls_code
        details["wmls_description"] = base_message(error.wmls_code)
        # Solo el texto que agrega el servidor; la descripción estándar ya va aparte.
        text = str(error).strip()
        if text.startswith(details["wmls_description"]):
            text = text[len(details["wmls_description"]) :]
        message = _clip(text, MAX_TEXT)
        if message:
            details["message"] = message
    elif outcome is not None:
        details["wmls_code"] = outcome.code
        details["wmls_description"] = base_message(outcome.code)
        supp = _clip(outcome.supp_msg, MAX_TEXT)
        if supp:
            details["supp_msg"] = supp
        if outcome.object_count is not None:
            details["objects_returned"] = outcome.object_count
    uids = details.get("uids") or []
    # object_uid es VARCHAR(128); un uid inválido en un error no debe romper la auditoría.
    return (uids[0][:128] if uids else None), details
