"""Campos que el panel puede editar en pozos y pozos laterales, según WITSML 1.4.1.1.

En WITSML 1.4.1.1 un elemento de texto no puede estar vacío (el XSD exige al menos un
carácter). Por eso "vacío" en el panel significa que el dato no está: quitar un valor
elimina el elemento opcional, y asignar uno a un dato ausente lo inserta en el orden
que fija el grupo ``grp_well`` del esquema, para que el XML siga siendo válido.
"""

from __future__ import annotations

from lxml import etree

from sentinel.xml_schema import documents as xd
from sentinel.xml_schema.namespaces import WITSML

# Orden de los elementos del grupo ``grp_well`` en el XSD 1.4.1.1 (xsd_schemas/grp_well.xsd).
WELL_GROUP_ORDER: tuple[str, ...] = (
    "nameLegal", "numLicense", "numGovt", "dTimLicense", "field", "country", "state",
    "county", "region", "district", "block", "timeZone", "operator", "operatorDiv",
    "pcInterest", "numAPI", "statusWell", "purposeWell", "fluidWell", "directionWell",
    "dTimSpud", "dTimPa", "wellheadElevation", "wellDatum", "groundElevation", "waterDepth",
    "wellLocation", "wellPublicLandSurveySystemLocation", "referencePoint", "wellCRS",
)

WELL_EDITABLE: tuple[str, ...] = ("name", "field", "country", "operator", "timeZone")
WELLBORE_EDITABLE: tuple[str, ...] = ("name",)
#: Campos que pueden cambiar la identificación del objeto en la red: piden reautenticación.
SENSITIVE_FIELDS: frozenset[str] = frozenset({"field", "country", "operator", "timeZone"})
DESCRIPTIVE_FIELDS: frozenset[str] = frozenset({"name"})


def editable_for(object_type: str) -> tuple[str, ...]:
    return WELL_EDITABLE if object_type == "well" else WELLBORE_EDITABLE


def group_order(object_type: str) -> tuple[str, ...]:
    return WELL_GROUP_ORDER if object_type == "well" else ()


def read_values(element: etree._Element, object_type: str) -> dict[str, str]:
    """Valor de cada campo editable; "" cuando el dato no está en el XML."""
    return {key: (xd.text_of(element, key) or "") for key in editable_for(object_type)}


def apply_change(element: etree._Element, object_type: str, field: str, value: str) -> None:
    """Asigna, quita o inserta un campo. ``value`` ya viene sin espacios."""
    current = xd.child(element, field)
    if value == "":
        if current is not None:
            element.remove(current)
        return
    if current is not None:
        current.text = value
        return
    _insert_in_order(element, field, value, group_order(object_type))


def _insert_in_order(
    element: etree._Element, name: str, value: str, order: tuple[str, ...]
) -> None:
    created = etree.Element(f"{WITSML}{name}")
    created.text = value
    if name not in order:
        # Sin orden conocido se coloca después de ``name``: el esquema lo aceptará o no.
        element.insert(_after_name(element), created)
        return
    rank = order.index(name)
    children = list(element)
    for index, child in enumerate(children):
        local = xd.localname(child)
        if local in order and order.index(local) > rank:
            element.insert(index, created)
            return
    position = _after_name(element)
    for index, child in enumerate(children):
        local = xd.localname(child)
        if local in order and order.index(local) < rank:
            position = index + 1
    element.insert(position, created)


def _after_name(element: etree._Element) -> int:
    for index, child in enumerate(element):
        if xd.localname(child) == "name":
            return index + 1
    return 0
