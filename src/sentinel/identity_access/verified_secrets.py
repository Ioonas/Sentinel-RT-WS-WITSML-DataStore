"""Secretos de cuentas de servicio ya verificados con Argon2, por un tiempo corto.

Argon2id es costoso a propósito (64 MiB y 3 pasadas por verificación). Un cliente
WITSML que escribe cada segundo pagaba ese costo en cada petición, y la verificación
ocupaba la mayor parte de la CPU de la API WITSML.

Qué se guarda: un HMAC-SHA256 del par (hash guardado, secreto presentado) con una
clave aleatoria del proceso, nunca el secreto. La entrada solo coincide mientras el
hash guardado no cambie, así que rotar o reemplazar la credencial la invalida sin
más. Solo se recuerdan verificaciones exitosas; un secreto incorrecto pasa siempre
por Argon2 y por el conteo de intentos fallidos. El estado de la cuenta
(habilitada, retirada, bloqueada) se revisa en cada petición, antes de consultar
esta caché.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from collections import OrderedDict
from datetime import datetime, timedelta
from threading import Lock

VERIFIED_SECRET_TTL = timedelta(minutes=10)
MAX_ENTRIES = 1024


class VerifiedSecretCache:
    def __init__(
        self, *, ttl: timedelta = VERIFIED_SECRET_TTL, max_entries: int = MAX_ENTRIES
    ) -> None:
        self._key = secrets.token_bytes(32)
        self._ttl = ttl
        self._max = max_entries
        self._entries: OrderedDict[bytes, datetime] = OrderedDict()
        self._lock = Lock()

    def _digest(self, secret: str, hashed: str) -> bytes:
        message = hashed.encode("utf-8") + b"\0" + secret.encode("utf-8")
        return hmac.new(self._key, message, hashlib.sha256).digest()

    def contains(self, secret: str, hashed: str, now: datetime) -> bool:
        digest = self._digest(secret, hashed)
        with self._lock:
            expires = self._entries.get(digest)
            if expires is None:
                return False
            if expires <= now:
                del self._entries[digest]
                return False
            return True

    def remember(self, secret: str, hashed: str, now: datetime) -> None:
        digest = self._digest(secret, hashed)
        with self._lock:
            self._entries[digest] = now + self._ttl
            self._entries.move_to_end(digest)
            while len(self._entries) > self._max:
                self._entries.popitem(last=False)
