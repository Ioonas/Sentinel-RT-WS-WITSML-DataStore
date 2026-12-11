"""Exportación de auditoría en dos formatos.

- ``json``: documento estructurado con metadatos, resumen y eventos completos,
  pensado para análisis técnico y herramientas.
- ``csv``: tabla en español para abrir en Excel, pensada para administradores.

Ningún formato incluye XML, contraseñas ni secretos: la auditoría nunca los guarda.
"""

from __future__ import annotations

import csv
import io
import json
import re
from collections import Counter
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sentinel.audit_config.domain import AuditEvent

EXPORT_FORMAT_VERSION = 1

RESULT_LABELS = {"success": "Éxito", "denied": "Denegado", "error": "Error"}
CHANNEL_LABELS = {"wmls": "WITSML", "admin": "Panel"}
OPERATION_LABELS = {
    "GetFromStore": "Consulta",
    "AddToStore": "Alta",
    "UpdateInStore": "Actualización",
    "DeleteFromStore": "Borrado",
}

CSV_COLUMNS = (
    "Fecha y hora",
    "Cuenta",
    "Canal",
    "Operación",
    "Acción",
    "Tipo de objeto",
    "Objeto (uid)",
    "Pozo (uidWell)",
    "Pozo lateral (uidWellbore)",
    "Resultado",
    "Código WMLS",
    "Descripción del código",
    "Mensaje",
    "Objetos devueltos",
    "Opciones",
    "Duración (ms)",
    "Otros detalles",
    "ID de correlación",
    "ID de evento",
)


def resolve_timezone(name: str | None, offset_minutes: int | None) -> tzinfo:
    """Zona del navegador; si el servidor no tiene la base IANA, usa el desfase."""
    if name:
        try:
            return ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            pass
    if offset_minutes is not None and -840 <= offset_minutes <= 840:
        return timezone(timedelta(minutes=offset_minutes))
    return UTC


def _zone_label(zone: tzinfo, moment: datetime) -> str:
    offset = moment.astimezone(zone).utcoffset() or timedelta(0)
    minutes = int(offset.total_seconds() // 60)
    sign = "+" if minutes >= 0 else "−"
    minutes = abs(minutes)
    return f"UTC{sign}{minutes // 60:02d}:{minutes % 60:02d}"


def export_filename(actor: str | None, extension: str, now: datetime) -> str:
    who = re.sub(r"[^A-Za-z0-9._-]+", "_", actor or "todas").strip("._-") or "cuenta"
    return f"auditoria_{who[:60]}_{now:%Y%m%d-%H%M}.{extension}"


def _operation(event: AuditEvent) -> str | None:
    operation = event.details.get("operation") if event.details else None
    if isinstance(operation, str):
        return operation
    if event.action.startswith("wmls.") and event.action.count(".") >= 2:
        return event.action.split(".")[1]
    return None


def _event_dict(event: AuditEvent) -> dict[str, Any]:
    return {
        "id": event.id,
        "occurred_at": event.occurred_at.isoformat(),
        "actor_name": event.actor_name,
        "actor_id": event.actor_id,
        "channel": event.channel.value,
        "action": event.action,
        "operation": _operation(event),
        "object_type": event.object_type,
        "object_uid": event.object_uid,
        "result": event.result.value,
        "correlation_id": event.correlation_id,
        "duration_ms": event.duration_ms,
        "details": event.details or {},
    }


def _summary(events: list[AuditEvent]) -> dict[str, Any]:
    by_result = Counter(event.result.value for event in events)
    by_action = Counter(event.action for event in events)
    by_action_result = Counter(f"{event.action} → {event.result.value}" for event in events)
    problems: Counter[tuple[str, Any, str]] = Counter()
    for event in events:
        if event.result.value == "success":
            continue
        details = event.details or {}
        problems[
            (
                event.action,
                details.get("wmls_code"),
                str(details.get("message") or details.get("wmls_description") or ""),
            )
        ] += 1
    return {
        "total_events": len(events),
        "first_event_at": events[0].occurred_at.isoformat() if events else None,
        "last_event_at": events[-1].occurred_at.isoformat() if events else None,
        "by_result": dict(by_result),
        "by_action": dict(by_action.most_common()),
        "by_action_and_result": dict(by_action_result.most_common()),
        "denied_or_error_reasons": [
            {"action": action, "wmls_code": code, "message": message, "count": count}
            for (action, code, message), count in problems.most_common(50)
        ],
    }


def render_json(
    events: list[AuditEvent],
    *,
    filters: dict[str, Any],
    truncated: bool,
    max_events: int,
    generated_at: datetime,
    generated_by: str,
) -> bytes:
    document = {
        "format": "sentinel-audit-export",
        "format_version": EXPORT_FORMAT_VERSION,
        "readme": (
            "Eventos en orden cronológico (UTC). 'details' contiene los identificadores de "
            "la petición WMLS (uids, uid_well, opciones), el código WMLS y el mensaje del "
            "servidor. Nunca incluye XML ni secretos."
        ),
        "generated_at": generated_at.isoformat(),
        "generated_by": generated_by,
        "filters": {key: value for key, value in filters.items() if value is not None},
        "truncated": truncated,
        "max_events": max_events,
        "summary": _summary(events),
        "events": [_event_dict(event) for event in events],
    }
    return json.dumps(document, ensure_ascii=False, indent=2, default=str).encode("utf-8")


_SHOWN_KEYS = frozenset(
    {
        "operation",
        "uids",
        "uid_well",
        "uid_wells",
        "uid_wellbore",
        "uid_wellbores",
        "wmls_code",
        "wmls_description",
        "message",
        "supp_msg",
        "objects_returned",
        "options",
    }
)


def _other_details(details: dict[str, Any]) -> str:
    parts = []
    for key, value in details.items():
        if key in _SHOWN_KEYS:
            continue
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False, default=str)
        parts.append(f"{key}={value}")
    return "; ".join(parts)


_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")
_NUMBER = re.compile(r"^-?\d+(\.\d+)?$")


def _cell(value: Any) -> str:
    """Texto de celda; neutraliza fórmulas, porque los uids vienen de clientes externos."""
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        value = ", ".join(str(item) for item in value)
    text = str(value)
    if text.startswith(_FORMULA_START) and not _NUMBER.match(text):
        return "'" + text
    return text


def render_csv(events: list[AuditEvent], *, zone: tzinfo) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    header = list(CSV_COLUMNS)
    if events:
        header[0] = f"Fecha y hora ({_zone_label(zone, events[0].occurred_at)})"
    writer.writerow(header)
    for event in events:
        details = event.details or {}
        operation = _operation(event)
        writer.writerow(
            [
                _cell(event.occurred_at.astimezone(zone).strftime("%Y-%m-%d %H:%M:%S")),
                _cell(event.actor_name),
                _cell(CHANNEL_LABELS.get(event.channel.value, event.channel.value)),
                _cell(
                    f"{OPERATION_LABELS[operation]} ({operation})"
                    if operation in OPERATION_LABELS
                    else operation
                ),
                _cell(event.action),
                _cell(event.object_type),
                _cell(details.get("uids") or event.object_uid),
                _cell(details.get("uid_well") or details.get("uid_wells")),
                _cell(details.get("uid_wellbore") or details.get("uid_wellbores")),
                _cell(RESULT_LABELS.get(event.result.value, event.result.value)),
                _cell(details.get("wmls_code")),
                _cell(details.get("wmls_description")),
                _cell(details.get("message") or details.get("supp_msg")),
                _cell(details.get("objects_returned")),
                _cell(details.get("options")),
                _cell(event.duration_ms),
                _cell(_other_details(details)),
                _cell(event.correlation_id),
                _cell(event.id),
            ]
        )
    # BOM: Excel en Windows reconoce así el UTF-8 y muestra bien los acentos.
    return ("﻿" + buffer.getvalue()).encode("utf-8")
