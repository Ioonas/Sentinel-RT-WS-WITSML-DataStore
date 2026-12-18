"""Errores de aplicación WITSML con su código de retorno."""

from __future__ import annotations

from sentinel.shared.errors import AppError, ValidationError
from sentinel.witsml_application.domain.codes import WmlsCode, base_message


class WitsmlError(AppError):
    code = "witsml_error"
    http_status = 200  # WMLS comunica el error en Result, no en HTTP.
    # El servicio lo marca al registrarlo en la auditoría; el transporte no lo repite.
    audited: bool = False

    def __init__(self, wmls_code: WmlsCode, message: str | None = None) -> None:
        self.wmls_code = int(wmls_code)
        super().__init__(message or base_message(int(wmls_code)))


def as_witsml_error(error: WitsmlError | ValidationError, operation: str) -> WitsmlError:
    """Error WMLS de una petición rechazada.

    Un XML que no cumple el esquema llega como ``ValidationError``: en GetFromStore es
    -469 (consulta no conforme) y en las escrituras -409 (plantilla no conforme).
    """
    if isinstance(error, WitsmlError):
        return error
    code = (
        WmlsCode.QUERY_TEMPLATE_NONCONFORMING
        if operation == "GetFromStore"
        else WmlsCode.INPUT_TEMPLATE_NONCONFORMING
    )
    return WitsmlError(code, error.message)


def not_supported(object_type: str) -> WitsmlError:
    return WitsmlError(
        WmlsCode.OBJECT_NOT_SUPPORTED, f"Object '{object_type}' is not supported."
    )


def denied() -> WitsmlError:
    return WitsmlError(WmlsCode.INSUFFICIENT_RIGHTS)


_ACTION_TEXT = {"read": "lectura", "write": "escritura", "delete": "borrado"}


def rights_denied(
    reason: str | None,
    *,
    account: str,
    action: str,
    object_type: str,
    uid_well: str | None,
) -> WitsmlError:
    """-414 con el motivo concreto: pozo fuera de alcance o permiso faltante.

    El código no cambia; solo se añade una frase al mensaje estándar, igual que
    en el rechazo de borrado en cascada.
    """
    prefix = base_message(int(WmlsCode.INSUFFICIENT_RIGHTS))
    verb = _ACTION_TEXT.get(action, action)
    if reason == "scope":
        detail = (
            f"El pozo '{uid_well}' está fuera del alcance de la cuenta '{account}'; "
            "la cuenta solo opera sobre los pozos que tiene asignados o que creó."
        )
    else:
        detail = (
            f"La cuenta '{account}' no tiene permiso de {verb} "
            f"sobre objetos '{object_type}'."
        )
    return WitsmlError(WmlsCode.INSUFFICIENT_RIGHTS, f"{prefix} {detail}")


def missing_parent(object_type: str, uid: str) -> WitsmlError:
    return WitsmlError(
        WmlsCode.MISSING_PARENT, f"No existe el padre de {object_type} uid={uid}."
    )
