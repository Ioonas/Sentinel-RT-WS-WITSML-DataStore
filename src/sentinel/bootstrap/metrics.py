"""Consumo de recursos de un proceso, medido por el propio proceso.

Cada servicio se mide a sí mismo dentro de su heartbeat y guarda el resultado en su fila
de ``service_status``. Así la API administrativa no consulta procesos ajenos: solo lee
tres filas. Medir el propio proceso con psutil cuesta microsegundos (lee contadores del
sistema operativo, sin esperar), y aun así se muestrea como mucho cada
``SAMPLE_EVERY_SECONDS``; entre muestras el heartbeat reutiliza la última.

El historial es corto y vive en la misma fila (``HISTORY_POINTS`` muestras, unos
minutos): alcanza para ver una tendencia en el panel sin una tabla de series de tiempo.
"""

from __future__ import annotations

import logging
import os
import socket
import time
from collections import deque
from typing import Any

try:  # psutil es opcional: sin él, el panel muestra el estado pero no el consumo.
    import psutil
except ImportError:  # pragma: no cover - depende del entorno
    psutil = None  # type: ignore[assignment]

logger = logging.getLogger(__name__)

SAMPLE_EVERY_SECONDS = 10.0
HISTORY_POINTS = 30  # 30 × 10 s = 5 minutos
SUPERVISED_ENV = "SENTINEL_SUPERVISED"


def is_supervised() -> bool:
    """El supervisor marca a sus hijos; sin él, un reinicio detendría el proceso."""
    return os.environ.get(SUPERVISED_ENV) == "1"


class ProcessSampler:
    """Toma muestras del proceso actual y del equipo; seguro de llamar en cada heartbeat."""

    def __init__(
        self,
        *,
        every: float = SAMPLE_EVERY_SECONDS,
        history: int = HISTORY_POINTS,
        clock: Any = time.monotonic,
        wall: Any = time.time,
        disk_path: str | None = None,
    ) -> None:
        self._every = every
        self._clock = clock
        self._wall = wall
        self._history: deque[list[float]] = deque(maxlen=history)
        self._last_at: float | None = None
        self._last: dict[str, Any] | None = None
        self._disk_path = disk_path or os.path.abspath(os.sep)
        self._process = None
        self._cpus = 1
        self._failed = False
        if psutil is not None:
            try:
                self._process = psutil.Process()
                self._cpus = psutil.cpu_count() or 1
                # La primera lectura de cpu_percent solo fija el punto de partida.
                self._process.cpu_percent(None)
                psutil.cpu_percent(None)
            except Exception:  # noqa: BLE001 - nunca debe tumbar el proceso
                logger.warning("No se pudo iniciar la medición de recursos")
                self._process = None

    @property
    def available(self) -> bool:
        return self._process is not None

    def snapshot(self) -> dict[str, Any] | None:
        """Última muestra; toma una nueva si ya pasó el intervalo."""
        now = self._clock()
        recent = self._last_at is not None and now - self._last_at < self._every
        if self._last is not None and recent:
            return self._last
        self._last_at = now
        self._last = self._sample()
        return self._last

    def _sample(self) -> dict[str, Any] | None:
        base: dict[str, Any] = {"supervised": is_supervised()}
        if self._process is None:
            return base | {"available": False}
        try:
            proc = self._process
            with proc.oneshot():
                # psutil da el % sobre un núcleo; se normaliza a la capacidad del equipo.
                cpu = round(proc.cpu_percent(None) / self._cpus, 1)
                rss = int(proc.memory_info().rss)
                threads = int(proc.num_threads())
                handles = _handles(proc)
            memory = psutil.virtual_memory()
            disk = psutil.disk_usage(self._disk_path)
            host = {
                "hostname": socket.gethostname(),
                "cpu_percent": round(float(psutil.cpu_percent(None)), 1),
                "cpu_count": self._cpus,
                "memory_total": int(memory.total),
                "memory_used": int(memory.total - memory.available),
                "disk_path": self._disk_path,
                "disk_total": int(disk.total),
                "disk_used": int(disk.used),
            }
        except Exception:  # noqa: BLE001 - un fallo de medición no afecta al servicio
            if not self._failed:
                logger.warning("No se pudo medir el consumo del proceso", exc_info=True)
                self._failed = True
            return base | {"available": False}
        self._history.append([round(self._wall(), 0), cpu, rss])
        return base | {
            "available": True,
            "cpu_percent": cpu,
            "rss_bytes": rss,
            "threads": threads,
            "handles": handles,
            "history": list(self._history),
            "host": host,
        }


def _handles(proc: Any) -> int | None:
    """Handles abiertos en Windows; descriptores de archivo en Linux."""
    for attr in ("num_handles", "num_fds"):
        method = getattr(proc, attr, None)
        if method is not None:
            try:
                return int(method())
            except Exception:  # noqa: BLE001
                return None
    return None
