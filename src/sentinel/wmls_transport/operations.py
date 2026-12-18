"""Traducción de operaciones WMLS a casos de uso del núcleo."""

from __future__ import annotations

import time
import unicodedata

from sentinel import SCHEMA_VERSION
from sentinel.identity_access.domain import Principal
from sentinel.shared.errors import ValidationError
from sentinel.witsml_application import request_rules as rules
from sentinel.witsml_application.domain.codes import WmlsCode
from sentinel.witsml_application.domain.errors import WitsmlError, as_witsml_error
from sentinel.witsml_application.service import WitsmlStoreService
from sentinel.xml_schema.documents import option_names, option_value

SUPPORTED_OPERATIONS = frozenset(
    {
        "WMLS_GetVersion",
        "WMLS_GetCap",
        "WMLS_GetBaseMsg",
        "WMLS_GetFromStore",
        "WMLS_AddToStore",
        "WMLS_UpdateInStore",
        "WMLS_DeleteFromStore",
    }
)


#: Keywords de ``OptionsIn`` que reconoce cada función (Store API 1.4.1.1).
#: ``dataVersion`` solo es obligatorio en ``GetCap``; en las demás funciones se
#: tolera por compatibilidad y, si llega, se valida igual (ADR 0006).
OPTION_KEYWORDS: dict[str, frozenset[str]] = {
    "WMLS_GetCap": frozenset({"dataVersion"}),
    "WMLS_GetFromStore": frozenset(
        {
            "dataVersion",
            "returnElements",
            "maxReturnNodes",
            "requestLatestValues",
            "requestObjectSelectionCapability",
            "requestPrivateGroupOnly",
            "compressionMethod",
            "intervalRangeInclusion",
        }
    ),
    "WMLS_AddToStore": frozenset({"dataVersion", "compressionMethod"}),
    "WMLS_UpdateInStore": frozenset({"dataVersion", "compressionMethod"}),
    "WMLS_DeleteFromStore": frozenset({"dataVersion", "cascadedDelete"}),
}


async def execute(
    service: WitsmlStoreService,
    principal: Principal,
    operation: str,
    parameters: dict[str, str],
    correlation_id: str,
) -> dict[str, str | int]:
    started = time.perf_counter()
    try:
        fields = await _execute(service, principal, operation, parameters, correlation_id)
    except (WitsmlError, ValidationError) as caught:
        name = operation.removeprefix("WMLS_")
        exc = as_witsml_error(caught, name)
        if operation in STORE_OPERATIONS and not exc.audited:
            # Rechazos previos al servicio (opciones, dataVersion, WMLtypeIn o plantilla
            # vacíos): el servicio audita los suyos, estos se auditan aquí.
            await service.record_rejection(
                principal,
                operation=name,
                object_type=(parameters.get("WMLtypeIn") or "").strip() or None,
                request_xml=parameters.get("QueryIn") or parameters.get("XMLin"),
                options_xml=parameters.get("OptionsIn"),
                error=exc,
                correlation_id=correlation_id,
                started=started,
            )
        fields = _error_fields(operation, exc.wmls_code, exc.message)
    return _ascii_fields(fields)


STORE_OPERATIONS = frozenset(
    {"WMLS_GetFromStore", "WMLS_AddToStore", "WMLS_UpdateInStore", "WMLS_DeleteFromStore"}
)

#: Tamaño máximo de XMLin o QueryIn (-1006). El envelope SOAP admite hasta
#: 32 MiB en total (``parser._MAX_DOCUMENT_BYTES``).
MAX_TEMPLATE_BYTES = 16 * 1024 * 1024

#: Error de almacenamiento por operación (códigos -1001 a -1004).
STORAGE_ERROR_CODES = {
    "WMLS_AddToStore": WmlsCode.ERROR_ADDING,
    "WMLS_GetFromStore": WmlsCode.ERROR_READING,
    "WMLS_UpdateInStore": WmlsCode.ERROR_UPDATING,
    "WMLS_DeleteFromStore": WmlsCode.ERROR_DELETING,
}


def storage_error_fields(
    operation: str, *, timeout: bool, correlation_id: str
) -> dict[str, str | int] | None:
    """Respuesta WMLS ante un fallo de la base de datos, o ``None`` si no aplica.

    Un tiempo de espera agotado (bloqueo o consulta cancelada) es -1005; otro
    fallo es el error de almacenamiento de la operación (-1001 a -1004).
    """
    code = STORAGE_ERROR_CODES.get(operation)
    if code is None:
        return None
    if timeout:
        code = WmlsCode.TRANSACTION_TIMEOUT
    from sentinel.witsml_application.domain.codes import base_message

    message = (
        f"{base_message(int(code))} La operación no se aplicó; "
        f"correlación {correlation_id}."
    )
    return _ascii_fields(_error_fields(operation, int(code), message))


def _ascii_fields(fields: dict[str, str | int]) -> dict[str, str | int]:
    """Garantiza ``SuppMsgOut`` en ASCII.

    Los clientes WITSML heredados (Python 2) imprimen ``SuppMsgOut`` en la
    consola y fallan con ``UnicodeEncodeError`` ante cualquier carácter no
    ASCII. El resto de los campos (``XMLout``) conserva el texto original.
    """
    message = fields.get("SuppMsgOut")
    if isinstance(message, str) and not message.isascii():
        # NFKD separa la letra de su acento; se quitan los acentos (marcas Mn)
        # para que "está" quede "esta" y no "esta?". Lo que no tenga
        # equivalente ASCII sí se sustituye por "?".
        decomposed = unicodedata.normalize("NFKD", message)
        plain = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
        fields["SuppMsgOut"] = plain.encode("ascii", "replace").decode("ascii")
    return fields


async def _execute(
    service: WitsmlStoreService,
    principal: Principal,
    operation: str,
    parameters: dict[str, str],
    correlation_id: str,
) -> dict[str, str | int]:
    if operation == "WMLS_GetVersion":
        return {"Result": await service.get_version()}

    rules.check_options_encoding(parameters.get("OptionsIn", ""))
    _validate_option_keywords(operation, parameters.get("OptionsIn", ""))

    if operation == "WMLS_GetCap":
        _validate_data_version(parameters.get("OptionsIn", ""), required=True)
        return {
            "CapabilitiesOut": await service.get_capabilities(),
            "SuppMsgOut": "",
            "Result": int(WmlsCode.SUCCESS),
        }

    if operation == "WMLS_GetBaseMsg":
        raw = (
            parameters.get("ReturnValueIn")
            or parameters.get("ErrorCodeIn")
            or ""
        ).strip()
        if not raw:
            return _error_fields(
                operation, int(WmlsCode.INVALID_RETURN_VALUE), None
            )
        try:
            code = int(raw)
        except ValueError:
            return _error_fields(
                operation, int(WmlsCode.INVALID_RETURN_VALUE), None
            )
        return {"Result": await service.get_base_message(code)}

    _validate_data_version(parameters.get("OptionsIn", ""))
    object_type = (parameters.get("WMLtypeIn") or "").strip()
    if not object_type:
        raise WitsmlError(WmlsCode.MISSING_WMLTYPE)
    rules.check_store_options(operation, object_type, parameters.get("OptionsIn"))
    template = parameters.get("QueryIn") or parameters.get("XMLin") or ""
    if len(template.encode("utf-8")) > MAX_TEMPLATE_BYTES:
        raise WitsmlError(
            WmlsCode.MAX_DOCUMENT_SIZE_EXCEEDED,
            f"La plantilla supera el máximo de {MAX_TEMPLATE_BYTES // (1024 * 1024)} MiB; "
            "divida los datos en varias peticiones.",
        )
    rules.check_capabilities(
        parameters.get("CapabilitiesIn"), rules.template_version(template)
    )

    if operation == "WMLS_GetFromStore":
        query = parameters.get("QueryIn") or ""
        if not query.strip():
            raise WitsmlError(WmlsCode.MISSING_INPUT_TEMPLATE)
        result = await service.get_from_store(
            principal,
            object_type=object_type,
            query_xml=query,
            options_xml=parameters.get("OptionsIn"),
            correlation_id=correlation_id,
        )
        return {
            "XMLout": result.xml_out or "",
            "SuppMsgOut": result.supp_msg or "",
            "Result": result.code,
        }

    if operation == "WMLS_AddToStore":
        xml_in = parameters.get("XMLin") or ""
        if not xml_in.strip():
            raise WitsmlError(WmlsCode.MISSING_INPUT_TEMPLATE)
        result = await service.add_to_store(
            principal,
            object_type=object_type,
            xml_in=xml_in,
            options_xml=parameters.get("OptionsIn"),
            correlation_id=correlation_id,
        )
        return {"SuppMsgOut": result.supp_msg or "", "Result": result.code}

    if operation == "WMLS_UpdateInStore":
        xml_in = parameters.get("XMLin") or ""
        if not xml_in.strip():
            raise WitsmlError(WmlsCode.MISSING_INPUT_TEMPLATE)
        result = await service.update_in_store(
            principal,
            object_type=object_type,
            xml_in=xml_in,
            options_xml=parameters.get("OptionsIn"),
            correlation_id=correlation_id,
        )
        return {"SuppMsgOut": result.supp_msg or "", "Result": result.code}

    if operation == "WMLS_DeleteFromStore":
        query = parameters.get("QueryIn") or ""
        if not query.strip():
            raise WitsmlError(WmlsCode.MISSING_INPUT_TEMPLATE)
        result = await service.delete_from_store(
            principal,
            object_type=object_type,
            query_xml=query,
            options_xml=parameters.get("OptionsIn"),
            correlation_id=correlation_id,
        )
        return {"SuppMsgOut": result.supp_msg or "", "Result": result.code}

    raise WitsmlError(
        WmlsCode.QUERY_NOT_SUPPORTED, f"Unsupported operation: {operation}"
    )


def _validate_option_keywords(operation: str, options: str | None) -> None:
    """Rechaza con ``-440`` los keywords que la función no reconoce.

    Un keyword mal escrito (``returnElement``) o propio de otra función
    (``cascadedDelete`` en ``GetFromStore``) se ignoraba en silencio y el
    cliente recibía una respuesta distinta de la que pidió.
    """
    allowed = OPTION_KEYWORDS.get(operation)
    if allowed is None:
        return
    unknown = [name for name in option_names(options) if name not in allowed]
    if unknown:
        raise WitsmlError(
            WmlsCode.KEYWORD_NOT_SUPPORTED_BY_FUNCTION,
            f"{operation} no reconoce el keyword de OptionsIn: "
            + ", ".join(sorted(set(unknown)))
            + ". Keywords admitidos: "
            + ", ".join(sorted(allowed))
            + ".",
        )


def _validate_data_version(options: str, *, required: bool = False) -> None:
    normalized = _normalize_version(option_value(options, "dataVersion"))
    if normalized is None:
        if required:
            # Store API 1.4.1.1: GetCap exige dataVersion (-424).
            raise WitsmlError(WmlsCode.MISSING_DATA_VERSION)
        return
    if normalized != SCHEMA_VERSION:
        raise WitsmlError(
            WmlsCode.DATA_VERSION_NOT_SUPPORTED,
            f"Unsupported dataVersion: {normalized}.",
        )


def _normalize_version(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def _error_fields(
    operation: str, code: int, message: str | None
) -> dict[str, str | int]:
    from sentinel.witsml_application.domain.codes import base_message

    text = message or base_message(code)
    fields: dict[str, str | int] = {"Result": code}
    if operation == "WMLS_GetFromStore":
        fields["XMLout"] = ""
        fields["SuppMsgOut"] = text
    elif operation in ("WMLS_AddToStore", "WMLS_UpdateInStore", "WMLS_DeleteFromStore"):
        fields["SuppMsgOut"] = text
    else:
        fields["Result"] = code
    return fields
