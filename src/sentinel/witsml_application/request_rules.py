"""Reglas "MUST [else error -NNN]" de la Store API 1.4.1 que no cubre el XSD.

Cada función recibe el XML ya parseado (o el texto de ``OptionsIn`` /
``CapabilitiesIn``) y lanza ``WitsmlError`` con el código del Apéndice A que
corresponde. Se ejecutan antes de la validación XSD para que el cliente reciba
el código específico y no el genérico -409.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator

from lxml import etree

from sentinel import API_VERSION, SCHEMA_VERSION
from sentinel.shared.errors import ValidationError
from sentinel.witsml_application.domain.codes import WmlsCode
from sentinel.witsml_application.domain.errors import WitsmlError
from sentinel.xml_schema import documents as xd
from sentinel.xml_schema.namespaces import API_NS, WITSML_NS
from sentinel.xml_schema.objects import OBJECT_SPECS, spec_for
from sentinel.xml_schema.parser import parse_xml

#: Rutas (desde el objeto) de los nodos con ``uid`` obligatorio en el esquema
#: write 1.4.1.1, calculadas de ``generated_write_schemas``. ``extensionNameValue``
#: lo tiene en cualquier nivel. Un mismo nombre puede ser referencia sin uid en
#: otra ruta (``trajectoryStation/location/wellCRS``), por eso se usan rutas.
UID_PATHS: dict[str, frozenset[str]] = {
    "well": frozenset(
        {
            "referencePoint",
            "referencePoint/location",
            "wellCRS",
            "wellCRS/mapProjection/parameter",
            "wellDatum",
            "wellDatum/horizontalLocation",
            "wellLocation",
        }
    ),
    "wellbore": frozenset(),
    "log": frozenset({"logCurveInfo", "logCurveInfo/axisDefinition", "logParam"}),
    "trajectory": frozenset({"trajectoryStation", "trajectoryStation/location"}),
    "mudLog": frozenset(
        {
            "geologyInterval",
            "geologyInterval/lithology",
            "geologyInterval/lithology/qualifier",
            "parameter",
        }
    ),
}

#: Elementos que guardan índices de objetos en crecimiento (-454, -455).
INDEX_ELEMENTS: dict[str, tuple[str, ...]] = {
    "log": ("startIndex", "endIndex", "minIndex", "maxIndex"),
    "mudLog": ("startMd", "endMd", "mdTop", "mdBottom"),
    "trajectory": ("mdMn", "mdMx", "md"),
}

#: Caracteres prohibidos en un mnemónico (-459).
BAD_MNEMONIC_CHARS = frozenset("'\"<>/\\&,")

_RANGE_DEPTH = ("startIndex", "endIndex")
_RANGE_TIME = ("startDateTimeIndex", "endDateTimeIndex")
_INTERVAL_RANGE_VALUES = frozenset({"minimum-point", "whole-interval", "any-part"})
_ROOT_VERSION = re.compile(
    rb"<(?![?!])[^>]*?\sversion\s*=\s*[\"']([^\"']*)[\"']", re.DOTALL
)
_FIRST_TAG = re.compile(rb"<(?![?!])[^>]*>", re.DOTALL)


def _fail(code: WmlsCode, detail: str) -> WitsmlError:
    return WitsmlError(code, detail)


def _plurals_for(object_type: str) -> frozenset[str]:
    spec = OBJECT_SPECS.get(object_type)
    if spec is None:
        return frozenset()
    if object_type == "trajectory":
        return frozenset({"trajectorys", "trajectories"})
    return frozenset({spec.plural})


_ALL_PLURALS = frozenset().union(*(_plurals_for(name) for name in OBJECT_SPECS))


# ----------------------------------------------------------------------
# Plantilla (todas las funciones de almacén)
# ----------------------------------------------------------------------
def check_template(root: etree._Element, object_type: str) -> None:
    """Raíz plural (-401), namespace (-403), version (-468) y tipo (-486).

    Se llama con la raíz tal como llegó, antes de ``ensure_namespace``.
    """
    name = xd.localname(root)
    if name not in _ALL_PLURALS:
        raise _fail(
            WmlsCode.MISSING_PLURAL_ROOT,
            f"La raíz de la plantilla es <{name}>; debe ser el contenedor plural "
            "del objeto (por ejemplo <wells>).",
        )
    if xd.namespace_of(root) != WITSML_NS:
        raise _fail(
            WmlsCode.MISSING_WITSML_NAMESPACE,
            f"La raíz <{name}> debe declarar el namespace por defecto {WITSML_NS}.",
        )
    if not (root.get("version") or "").strip():
        raise _fail(
            WmlsCode.MISSING_DATA_SCHEMA_VERSION,
            f"La raíz <{name}> debe incluir el atributo version (por ejemplo "
            f'version="{SCHEMA_VERSION}").',
        )
    expected = _plurals_for(object_type)
    if expected and name not in expected:
        raise _fail(
            WmlsCode.OBJECT_TYPES_DONT_MATCH,
            f"WMLtypeIn es '{object_type}' pero la plantilla contiene <{name}>.",
        )


def object_elements(root: etree._Element, object_type: str) -> list[etree._Element]:
    spec = spec_for(object_type)
    return [item for item in root if xd.localname(item) == spec.name]


def check_single_object(root: etree._Element, object_type: str) -> None:
    """DeleteFromStore borra un solo objeto por petición (-444, §6.5.4)."""
    count = len(object_elements(root, object_type))
    if count > 1:
        raise _fail(
            WmlsCode.MULTIPLE_OBJECTS,
            f"La plantilla trae {count} objetos <{object_type}>; "
            "DeleteFromStore borra uno por petición.",
        )


def template_version(text: str | None) -> str | None:
    """``version`` de la raíz plural sin parsear el documento completo."""
    if not text:
        return None
    head = text[:4096].encode("utf-8", "ignore")
    first = _FIRST_TAG.search(head)
    if first is None:
        return None
    match = _ROOT_VERSION.match(head, first.start())
    if match is None or match.end() > first.end():
        return None
    return match.group(1).decode("utf-8", "ignore").strip() or None


# ----------------------------------------------------------------------
# OptionsIn y CapabilitiesIn
# ----------------------------------------------------------------------
def check_options_encoding(options: str | None) -> None:
    """Pares ``clave=valor`` separados por ``;`` y sin espacios (-411, §6.1.7)."""
    if not options or not options.strip():
        return
    text = options.strip()
    if text.startswith("<"):
        return  # Formato XML de clientes antiguos.
    if any(char.isspace() for char in text):
        raise _fail(
            WmlsCode.PARAMETERS_NOT_ENCODED,
            "OptionsIn no puede contener espacios; use clave=valor separados por ';'.",
        )
    for part in re.split(r"[;&]", text):
        if not part:
            continue
        key, sep, _value = part.partition("=")
        if not sep or not key:
            raise _fail(
                WmlsCode.PARAMETERS_NOT_ENCODED,
                f"OptionsIn tiene un elemento mal codificado: '{part}'.",
            )


def check_store_options(operation: str, object_type: str, options: str | None) -> None:
    """Valores de keywords que el servidor no admite (-402, -441, -442, -1055)."""
    compression = xd.option_value(options, "compressionMethod")
    if compression is not None and compression.lower() != "none":
        raise _fail(
            WmlsCode.KEYWORD_NOT_SUPPORTED_BY_SERVER,
            f"compressionMethod={compression}: el servidor no admite compresión "
            "del cliente (no se publica en su capServer).",
        )
    if operation == "WMLS_GetFromStore":
        max_nodes = xd.option_value(options, "maxReturnNodes")
        if max_nodes is not None and not (max_nodes.isdigit() and int(max_nodes) > 0):
            raise _fail(
                WmlsCode.INVALID_MAX_RETURN_NODES,
                f"maxReturnNodes debe ser un entero mayor que cero: {max_nodes}.",
            )
        interval = xd.option_value(options, "intervalRangeInclusion")
        if interval is not None:
            if object_type != "mudLog":
                raise _fail(
                    WmlsCode.INVALID_OPTION_FOR_MUDLOG,
                    "intervalRangeInclusion solo aplica a mudLog (Store API §6.6.2.1).",
                )
            if interval.lower() not in _INTERVAL_RANGE_VALUES:
                raise _fail(
                    WmlsCode.INVALID_KEYWORD_VALUE,
                    f"intervalRangeInclusion no admite el valor '{interval}'.",
                )
    if operation == "WMLS_DeleteFromStore":
        cascaded = xd.option_value(options, "cascadedDelete")
        if cascaded is not None and cascaded.lower() not in ("true", "false"):
            raise _fail(
                WmlsCode.INVALID_KEYWORD_VALUE,
                f"cascadedDelete debe ser true o false: {cascaded}.",
            )


def _version_key(value: str) -> tuple[int, ...] | None:
    try:
        return tuple(int(part) for part in value.split("."))
    except ValueError:
        return None


def check_capabilities(capabilities: str | None, version: str | None) -> None:
    """``CapabilitiesIn`` del cliente (-466, -467, -465, -404, -473, §4.2.3)."""
    if not capabilities or not capabilities.strip():
        return
    try:
        root = parse_xml(capabilities)
    except ValidationError as exc:
        raise _fail(
            WmlsCode.CAPABILITIES_NONCONFORMING, f"CapabilitiesIn no es XML válido: {exc}"
        ) from exc
    clients = [item for item in root if xd.localname(item) == "capClient"]
    if (
        xd.localname(root) != "capClients"
        or xd.namespace_of(root) != API_NS
        or len(clients) != 1
        or not (root.get("version") or "").strip()
        or clients[0].get("apiVers") is None
    ):
        raise _fail(
            WmlsCode.CAPABILITIES_NONCONFORMING,
            "CapabilitiesIn debe ser <capClients version=\"1.4.1\"> en el namespace "
            f"{API_NS} con un único <capClient apiVers=\"...\">.",
        )
    api = (root.get("version") or "").strip()
    if api != API_VERSION:
        raise _fail(
            WmlsCode.API_VERSION_NOT_SUPPORTED,
            f"El servidor solo admite la API {API_VERSION}; el cliente envió {api}.",
        )
    client_api = (clients[0].get("apiVers") or "").strip()
    if client_api != api:
        raise _fail(
            WmlsCode.API_VERSION_NOT_MATCH,
            f"capClient apiVers={client_api} no coincide con la versión de la API {api}.",
        )
    raw = xd.text_of(clients[0], "schemaVersion")
    if not raw:
        return
    versions = [item.strip() for item in raw.split(",") if item.strip()]
    keys = [_version_key(item) for item in versions]
    if all(key is not None for key in keys) and keys != sorted(keys):  # type: ignore[type-var]
        raise _fail(
            WmlsCode.INVALID_CLIENT_SCHEMA_VERSION,
            f"schemaVersion debe ir de la versión más antigua a la más nueva: {raw}.",
        )
    if version and version not in versions:
        raise _fail(
            WmlsCode.SCHEMA_VERSION_NOT_MATCH,
            f"La plantilla usa version={version}, que no está en el schemaVersion "
            f"del cliente ({raw}).",
        )


# ----------------------------------------------------------------------
# Utilidades de recorrido
# ----------------------------------------------------------------------
def _elements(element: etree._Element) -> Iterator[etree._Element]:
    for item in element:
        if isinstance(item.tag, str):
            yield item


#: Contenedores de contenido libre (xsd:any): sus nodos no siguen las reglas WITSML.
_FREE_CONTENT = frozenset({"customData", "extensionAny"})


def _descendants(element: etree._Element) -> Iterator[etree._Element]:
    for item in _elements(element):
        yield item
        if xd.localname(item) not in _FREE_CONTENT:
            yield from _descendants(item)


def _is_empty(element: etree._Element) -> bool:
    return not (element.text or "").strip() and next(_elements(element), None) is None


def _schema_path(item: etree._Element, top: etree._Element) -> str:
    names: list[str] = []
    current: etree._Element | None = item
    while current is not None and current is not top:
        names.append(xd.localname(current))
        current = current.getparent()
    return "/".join(reversed(names))


def requires_uid(item: etree._Element, top: etree._Element, object_type: str) -> bool:
    """El nodo ``item`` del objeto ``top`` tiene uid obligatorio en el esquema."""
    if xd.localname(item) == "extensionNameValue":
        return True
    return _schema_path(item, top) in UID_PATHS.get(object_type, frozenset())


def _uid_key(value: str | None) -> str:
    return (value or "").strip().lower()


def _path(element: etree._Element, top: etree._Element) -> str:
    names: list[str] = []
    current: etree._Element | None = element
    while current is not None and current is not top:
        uid = current.get("uid")
        names.append(xd.localname(current) + (f"[uid={uid}]" if uid else ""))
        current = current.getparent()
    return "/".join(reversed(names))


def _mnemonic_list(log_data: etree._Element) -> list[str] | None:
    raw = xd.text_of(log_data, "mnemonicList")
    if xd.child(log_data, "mnemonicList") is None:
        return None
    return [item.strip() for item in (raw or "").split(",")] if raw else []


def _duplicates(values: Iterable[str]) -> list[str]:
    seen: set[str] = set()
    repeated: list[str] = []
    for value in values:
        key = value.lower()
        if key in seen and value not in repeated:
            repeated.append(value)
        seen.add(key)
    return repeated


# ----------------------------------------------------------------------
# AddToStore y UpdateInStore
# ----------------------------------------------------------------------
def _check_child_uids(
    element: etree._Element, object_type: str, *, missing: WmlsCode
) -> None:
    """uid de los nodos hijos: presentes (``missing``) y únicos (-464)."""
    for item in _descendants(element):
        if requires_uid(item, element, object_type) and not (item.get("uid") or "").strip():
            raise _fail(
                missing,
                f"El nodo {_path(item, element)} debe indicar su uid.",
            )
    for parent in [element, *_descendants(element)]:
        if xd.localname(parent) in _FREE_CONTENT:
            continue
        seen: dict[tuple[str, str], etree._Element] = {}
        for item in _elements(parent):
            name = xd.localname(item)
            if not requires_uid(item, element, object_type):
                continue
            key = (name, _uid_key(item.get("uid")))
            if key in seen:
                raise _fail(
                    WmlsCode.CHILD_UID_NOT_UNIQUE,
                    f"El uid '{item.get('uid')}' se repite en <{name}> dentro de "
                    f"{_path(parent, element) or xd.localname(element)}.",
                )
            seen[key] = item


def _check_index_consistency(element: etree._Element, object_type: str) -> None:
    """Índices de un objeto en crecimiento en una unidad y un datum (-454, -455)."""
    names = INDEX_ELEMENTS.get(object_type)
    if not names:
        return
    items = [item for item in _descendants(element) if xd.localname(item) in names]
    uoms = {item.get("uom").strip() for item in items if (item.get("uom") or "").strip()}
    if len(uoms) > 1:
        raise _fail(
            WmlsCode.INDEX_UOM_NOT_SAME,
            "Los índices del objeto usan unidades distintas: " + ", ".join(sorted(uoms)) + ".",
        )
    datums = {
        item.get("datum").strip() for item in items if (item.get("datum") or "").strip()
    }
    if len(datums) > 1:
        raise _fail(
            WmlsCode.WELL_DATUM_NOT_SAME,
            "Los índices del objeto apuntan a datums distintos: "
            + ", ".join(sorted(datums))
            + ".",
        )


def _check_log_columns(element: etree._Element) -> None:
    """Mnemónicos y filas de un log en alta o actualización."""
    mnemonics = [
        (xd.text_of(item, "mnemonic") or "").strip()
        for item in xd.children(element, "logCurveInfo")
    ]
    mnemonics = [item for item in mnemonics if item]
    repeated = _duplicates(mnemonics)
    if repeated:
        raise _fail(
            WmlsCode.DUPLICATE_COLUMN_IDENTIFIERS,
            "logCurveInfo repite el mnemónico: " + ", ".join(repeated) + ".",
        )
    for log_data in xd.children(element, "logData"):
        columns = _mnemonic_list(log_data)
        has_rows = any((item.text or "").strip() for item in xd.children(log_data, "data"))
        if columns is None or not any(columns):
            if has_rows:
                raise _fail(
                    WmlsCode.MISSING_COLUMN_IDENTIFIERS,
                    "logData trae filas de datos sin mnemonicList.",
                )
            continue
        mnemonics.extend(columns)
        index_curve = (xd.text_of(element, "indexCurve") or "").strip()
        if index_curve and index_curve in columns and columns[0] != index_curve:
            raise _fail(
                WmlsCode.INDEX_NOT_FIRST,
                f"La curva índice '{index_curve}' debe ir primero en mnemonicList.",
            )
        for data in xd.children(log_data, "data"):
            for line in (data.text or "").strip().splitlines():
                if line.strip() and len(line.split(",")) != len(columns):
                    raise _fail(
                        WmlsCode.ROW_DATA_COUNT,
                        f"La fila '{line.strip()[:60]}' trae {len(line.split(','))} "
                        f"valores para {len(columns)} mnemónicos.",
                    )
    for mnemonic in mnemonics:
        bad = sorted(set(mnemonic) & BAD_MNEMONIC_CHARS)
        if bad:
            raise _fail(
                WmlsCode.BAD_COLUMN_IDENTIFIER,
                f"El mnemónico '{mnemonic}' contiene caracteres no permitidos: "
                + " ".join(bad)
                + ".",
            )


def check_add_object(element: etree._Element, object_type: str) -> None:
    """Reglas de un objeto de XMLin en AddToStore (§6.4.4)."""
    parents = {
        "wellbore": ("uidWell",),
        "log": ("uidWell", "uidWellbore"),
        "mudLog": ("uidWell", "uidWellbore"),
        "trajectory": ("uidWell", "uidWellbore"),
    }.get(object_type, ())
    for name in parents:
        if not (element.get(name) or "").strip():
            raise _fail(
                WmlsCode.MISSING_PARENTAGE_UID,
                f"<{object_type}> debe indicar {name}.",
            )
    _check_child_uids(element, object_type, missing=WmlsCode.MISSING_PARENTAGE_UID)
    _check_index_consistency(element, object_type)
    if object_type == "log":
        _check_log_columns(element)


def check_update_object(element: etree._Element, object_type: str) -> None:
    """Reglas de un objeto de XMLin en UpdateInStore (§6.7.4)."""
    for item in _descendants(element):
        if (item.get("uom") or "").strip() and _is_empty(item):
            raise _fail(
                WmlsCode.MISSING_MEASURE_FOR_UOM,
                f"{_path(item, element)} trae uom sin valor.",
            )
    _check_child_uids(element, object_type, missing=WmlsCode.MISSING_ELEMENT_UID_FOR_UPDATE)
    for item in _descendants(element):
        attributes = {key: value for key, value in item.attrib.items() if key != "uid"}
        if _is_empty(item) and not attributes:
            raise _fail(
                WmlsCode.EMPTY_NEW_ELEMENTS,
                f"{_path(item, element)} está vacío; UpdateInStore no admite "
                "elementos vacíos (para borrar use DeleteFromStore).",
            )
        empty_attributes = [key for key, value in attributes.items() if not value.strip()]
        if empty_attributes:
            raise _fail(
                WmlsCode.EMPTY_NEW_ELEMENTS,
                f"{_path(item, element)} trae atributos vacíos: "
                + ", ".join(empty_attributes)
                + ".",
            )
    _check_index_consistency(element, object_type)
    if object_type == "log":
        _check_log_columns(element)


def check_log_update_columns(
    element: etree._Element, existing_mnemonics: Iterable[str], index_curve: str
) -> None:
    """Curva nueva junto con una existente (-480) o con rango estructural (-436)."""
    existing = {item.lower() for item in existing_mnemonics}
    columns: list[str] = []
    for log_data in xd.children(element, "logData"):
        columns.extend(item for item in (_mnemonic_list(log_data) or []) if item)
    declared = [
        (xd.text_of(item, "mnemonic") or "").strip()
        for item in xd.children(element, "logCurveInfo")
    ]
    new = [
        item for item in [*columns, *declared] if item and item.lower() not in existing
    ]
    if not new:
        return
    updated = [
        item
        for item in columns
        if item.lower() in existing and item.lower() != index_curve.lower()
    ]
    if updated:
        raise _fail(
            WmlsCode.ADDING_UPDATING_CURVE,
            f"No se puede agregar la curva {', '.join(dict.fromkeys(new))} y a la vez "
            f"actualizar {', '.join(updated)}.",
        )
    if any(xd.child(element, name) is not None for name in (*_RANGE_DEPTH, *_RANGE_TIME)):
        raise _fail(
            WmlsCode.INDEX_RANGE_SPECIFIED,
            "Al agregar una curva nueva no se puede indicar startIndex/endIndex.",
        )


# ----------------------------------------------------------------------
# DeleteFromStore
# ----------------------------------------------------------------------
def check_delete_object(element: etree._Element, object_type: str) -> None:
    """Reglas de la plantilla de borrado que no dependen de lo guardado (§6.5.4.1)."""
    for name in ("uid", "uidWell", "uidWellbore"):
        value = element.get(name)
        if value is not None and not value.strip():
            raise _fail(
                WmlsCode.EMPTY_UID,
                f"<{object_type}> trae {name} vacío; un uid no se puede borrar.",
            )
    for item in _descendants(element):
        if item.get("uom") is not None and not item.get("uom", "").strip():
            raise _fail(
                WmlsCode.EMPTY_UOM,
                f"{_path(item, element)} trae uom vacío; la unidad no se puede borrar.",
            )
        name = xd.localname(item)
        # Una curva se puede señalar por su mnemónico (column-identifier).
        by_mnemonic = name == "logCurveInfo" and (xd.text_of(item, "mnemonic") or "").strip()
        needs_uid = requires_uid(item, element, object_type)
        if needs_uid and not (item.get("uid") or "").strip() and not by_mnemonic:
            raise _fail(
                WmlsCode.MISSING_ELEMENT_UID_FOR_DELETE,
                f"{_path(item, element)} debe indicar el uid del nodo a borrar.",
            )
    if object_type == "log":
        for log_data in xd.children(element, "logData"):
            if xd.child(log_data, "mnemonicList") is not None:
                raise _fail(
                    WmlsCode.COLUMN_IDENTIFIER_SPECIFIED,
                    "En DeleteFromStore la curva se indica en logCurveInfo, no en "
                    "mnemonicList.",
                )
            raise _fail(
                WmlsCode.EMPTY_NON_RECURRING,
                "logData no se puede borrar vacío; indique las curvas en logCurveInfo.",
            )


#: Nodos que el borrado ya trata de forma propia por tipo de objeto.
_DELETE_HANDLED: dict[str, frozenset[str]] = {
    "log": frozenset({"logCurveInfo", "logData", *_RANGE_DEPTH, *_RANGE_TIME}),
    "mudLog": frozenset({"geologyInterval", "parameter"}),
    "trajectory": frozenset({"trajectoryStation"}),
}


def requests_subnode_deletion(element: etree._Element, object_type: str) -> bool:
    """La plantilla pide borrar nodos o atributos, no el objeto completo."""
    handled = _DELETE_HANDLED.get(object_type, frozenset())
    for item in _elements(element):
        if xd.localname(item) in handled:
            continue
        for node in [item, *_descendants(item)]:
            attributes = {k: v for k, v in node.attrib.items() if k != "uid"}
            if _is_empty(node) and not attributes:
                return True
            if any(not value for value in attributes.values()):
                return True
    return False


def delete_subnodes(
    stored: etree._Element, template: etree._Element, object_type: str
) -> list[str]:
    """Quita de ``stored`` los nodos vacíos de la plantilla (§6.5.4.1).

    Devuelve la ruta de cada nodo eliminado. Un contenedor no recurrente sin uid
    no se puede borrar vacío (-419).
    """
    handled = _DELETE_HANDLED.get(object_type, frozenset())
    removed: list[str] = []
    _delete_children(stored, template, handled, removed, stored)
    return removed


def _delete_children(
    stored: etree._Element,
    template: etree._Element,
    skip: frozenset[str],
    removed: list[str],
    top: etree._Element,
) -> None:
    for item in _elements(template):
        name = xd.localname(item)
        if name in skip:
            continue
        uid = (item.get("uid") or "").strip()
        matches = [node for node in _elements(stored) if xd.localname(node) == name]
        if uid:
            matches = [node for node in matches if _uid_key(node.get("uid")) == uid.lower()]
        attributes = {k: v for k, v in item.attrib.items() if k != "uid"}
        if _is_empty(item) and not attributes:
            for node in matches:
                if not uid and next(_elements(node), None) is not None:
                    raise _fail(
                        WmlsCode.EMPTY_NON_RECURRING,
                        f"{_path(node, top)} es un contenedor sin uid; borre sus "
                        "elementos uno a uno.",
                    )
                removed.append(_path(node, top))
                stored.remove(node)
            continue
        if next(_elements(item), None) is not None:
            for node in matches[:1] if not uid else matches:
                _delete_children(node, item, frozenset(), removed, top)


# ----------------------------------------------------------------------
# GetFromStore
# ----------------------------------------------------------------------
def _leaf_items(node: etree._Element) -> dict[str, bool]:
    """Elementos simples y atributos de un nodo, con True si traen valor."""
    items = {f"@{key}": bool(value.strip()) for key, value in node.attrib.items()}
    for item in _elements(node):
        if next(_elements(item), None) is None:
            items[xd.localname(item)] = bool((item.text or "").strip())
    return items


def _check_recurring(element: etree._Element) -> None:
    """Criterios simétricos en nodos recurrentes (-438) y sin vacíos (-439)."""
    for parent in [element, *_descendants(element)]:
        if xd.localname(parent) in _FREE_CONTENT:
            continue
        groups: dict[str, list[etree._Element]] = {}
        for item in _elements(parent):
            groups.setdefault(xd.localname(item), []).append(item)
        for name, nodes in groups.items():
            if len(nodes) < 2 or name == "data":
                continue
            items = [_leaf_items(node) for node in nodes]
            valued = {key for item in items for key, has in item.items() if has}
            for item in items:
                empty = [key for key in valued if item.get(key) is False]
                if empty:
                    raise _fail(
                        WmlsCode.RECURRING_ITEMS_EMPTY,
                        f"<{name}> repite el criterio {', '.join(empty)} con un valor "
                        "vacío; en nodos recurrentes no se admiten criterios vacíos.",
                    )
            sets = {frozenset(k for k, has in item.items() if has) for item in items}
            if len(sets) > 1:
                raise _fail(
                    WmlsCode.RECURRING_ITEMS_INCONSISTENT,
                    f"Los nodos <{name}> deben usar los mismos criterios de selección.",
                )


def _check_log_query(element: etree._Element) -> None:
    log_data = xd.children(element, "logData")
    if len(log_data) > 1:
        raise _fail(
            WmlsCode.RECURRING_LOG_DATA,
            "La consulta solo admite una sección logData por log.",
        )
    curves = xd.children(element, "logCurveInfo")
    for curve in curves:
        if xd.child(curve, "mnemonic") is None:
            raise _fail(
                WmlsCode.MISSING_MNEMONIC,
                "Cada logCurveInfo de la consulta debe incluir <mnemonic>.",
            )
    header = [
        (xd.text_of(curve, "mnemonic") or "").strip() for curve in curves
    ]
    header = [item for item in header if item]
    columns: list[str] = []
    if log_data:
        listed = _mnemonic_list(log_data[0])
        if listed is None:
            raise _fail(
                WmlsCode.MISSING_MNEMONIC_LIST,
                "La sección logData de la consulta debe incluir <mnemonicList>.",
            )
        columns = [item for item in listed if item]
    repeated = _duplicates(header) or _duplicates(columns)
    if repeated:
        raise _fail(
            WmlsCode.DUPLICATE_MNEMONICS,
            "La consulta repite el mnemónico: " + ", ".join(repeated) + ".",
        )
    if header and columns and {h.lower() for h in header} != {c.lower() for c in columns}:
        raise _fail(
            WmlsCode.COLUMN_IDENTIFIERS_NOT_SAME,
            "logCurveInfo y mnemonicList deben pedir los mismos mnemónicos.",
        )
    depth = any((xd.text_of(element, name) or "").strip() for name in _RANGE_DEPTH)
    time = any((xd.text_of(element, name) or "").strip() for name in _RANGE_TIME)
    if depth and time:
        raise _fail(
            WmlsCode.MIXED_STRUCTURAL_INDICES,
            "La consulta mezcla un rango de profundidad y uno de fecha y hora.",
        )


def check_query(root: etree._Element, object_type: str, return_elements: str) -> None:
    """Reglas de ``QueryIn`` en GetFromStore (§4.1.5, §6.6.2.1 y §6.6.4)."""
    if object_type not in OBJECT_SPECS:
        return
    for element in object_elements(root, object_type):
        if return_elements == "data-only" and not (element.get("uid") or "").strip():
            raise _fail(
                WmlsCode.MISSING_GROWING_SUBSET,
                "Con returnElements=data-only cada consulta debe indicar el uid de un "
                f"único {object_type}.",
            )
        _check_recurring(element)
        if object_type == "log":
            _check_log_query(element)
