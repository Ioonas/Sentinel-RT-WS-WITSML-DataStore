"""Inventario administrativo de objetos WITSML (solo metadatos)."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal

from lxml import etree

from sentinel.identity_access.domain import Principal
from sentinel.shared.errors import ConflictError, NotFoundError, ValidationError
from sentinel.witsml_application.domain.models import (
    ChangeLogRecord,
    LogRecord,
    MudLogRecord,
    StoredObject,
    TrajectoryRecord,
)
from sentinel.witsml_application.editable import SENSITIVE_FIELDS as SENSITIVE_EDIT_FIELDS
from sentinel.witsml_application.editable import (
    WELL_EDITABLE,
    WELLBORE_EDITABLE,
    apply_change,
    editable_for,
    read_values,
)
from sentinel.witsml_application.ports import (
    ChangeLogRepositoryPort,
    ListFilter,
    LogRepositoryPort,
    MudLogRepositoryPort,
    ObjectAssignmentPort,
    TrajectoryRepositoryPort,
    WellboreRepositoryPort,
    WellRepositoryPort,
)
from sentinel.xml_schema import documents as xd
from sentinel.xml_schema.objects import SUPPORTED_TYPES, spec_for
from sentinel.xml_schema.parser import parse_xml, serialize


@dataclass(frozen=True)
class ObjectSummary:
    object_type: str
    uid: str
    uid_well: str | None
    uid_wellbore: str | None
    name: str | None
    created_at: datetime
    changed_at: datetime
    growing: bool
    owner_id: str | None = None


@dataclass(frozen=True)
class ObjectRef:
    uid: str
    name: str | None


@dataclass(frozen=True)
class CurveSummary:
    mnemonic: str
    unit: str | None
    is_index: bool
    description: str | None


@dataclass(frozen=True)
class ObjectOverview:
    """Todo lo que el panel muestra de un objeto en una sola consulta."""

    summary: ObjectSummary
    well: ObjectRef | None
    wellbore: ObjectRef | None
    children: list[ObjectSummary]
    children_truncated: bool
    facts: dict[str, str]
    curves: list[CurveSummary]
    # Campos editables del objeto; "" cuando el dato no está en el XML.
    editable: dict[str, str]


# Campos que se leen del XML de pozos y pozos laterales para el detalle (son documentos pequeños).
_WELL_XML_FACTS = ("timeZone", "state", "operatorDiv", "dTimSpud")
_WELLBORE_XML_FACTS = ("number", "typeWellbore", "shape", "isActive", "dTimKickoff")
OVERVIEW_CHILDREN_LIMIT = 500
OVERVIEW_CURVES_LIMIT = 200


# Campos editables: el nombre no pide reautenticación; los sensibles sí. Todo cambio pide
# motivo y queda en la auditoría. La tabla por tipo vive en ``editable``.
EDITABLE_FIELDS: frozenset[str] = frozenset(WELL_EDITABLE) | frozenset(WELLBORE_EDITABLE)
SENSITIVE_FIELDS: frozenset[str] = SENSITIVE_EDIT_FIELDS


class InventoryService:
    def __init__(
        self,
        *,
        wells: WellRepositoryPort,
        wellbores: WellboreRepositoryPort,
        logs: LogRepositoryPort,
        mud_logs: MudLogRepositoryPort,
        trajectories: TrajectoryRepositoryPort,
        change_log: ChangeLogRepositoryPort,
        assignments: ObjectAssignmentPort | None = None,
    ) -> None:
        self._assignments = assignments
        self._wells = wells
        self._wellbores = wellbores
        self._logs = logs
        self._mud_logs = mud_logs
        self._trajectories = trajectories
        self._change_log = change_log

    async def search(
        self,
        object_type: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        name: str | None = None,
        uid: str | None = None,
        contains: str | None = None,
        owner_id: str | None = None,
        owner_unassigned: bool = False,
        growing: bool | None = None,
        newest_first: bool = False,
        allowed_wells: frozenset[str] | None = None,
        limit: int = 200,
        principal: Principal | None = None,
    ) -> list[ObjectSummary]:
        if object_type not in SUPPORTED_TYPES:
            raise NotFoundError("Tipo de objeto no soportado.")
        repo = self._repository(object_type)
        records = await repo.list(
            ListFilter(
                uid=uid,
                uid_well=uid_well,
                uid_wellbore=uid_wellbore,
                name=name,
                contains=contains.strip() if contains and contains.strip() else None,
                owner_id=owner_id,
                owner_unassigned=owner_unassigned,
                growing=growing,
                newest_first=newest_first,
                allowed_wells=allowed_wells,
                limit=limit,
            )
        )
        return [self._summary(object_type, record) for record in records]

    async def get(
        self,
        object_type: str,
        uid: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        principal: Principal | None = None,
    ) -> ObjectSummary:
        record = await self._get(object_type, uid, uid_well, uid_wellbore)
        if record is None or not await self._visible(principal, object_type, record):
            raise NotFoundError("Objeto no encontrado.")
        return self._summary(object_type, record)

    async def overview(
        self,
        object_type: str,
        uid: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        principal: Principal | None = None,
    ) -> ObjectOverview:
        record = await self._get(object_type, uid, uid_well, uid_wellbore)
        if record is None or not await self._visible(principal, object_type, record):
            raise NotFoundError("Objeto no encontrado.")

        well_ref: ObjectRef | None = None
        wellbore_ref: ObjectRef | None = None
        if object_type != "well" and record.uid_well:
            parent = await self._wells.get(record.uid_well)
            well_ref = ObjectRef(record.uid_well, parent.name if parent else None)
        if object_type not in ("well", "wellbore") and record.uid_wellbore:
            parent_wb = await self._wellbores.get(record.uid_wellbore, record.uid_well)
            wellbore_ref = ObjectRef(record.uid_wellbore, parent_wb.name if parent_wb else None)

        children = await self._children(object_type, record)
        truncated = len(children) > OVERVIEW_CHILDREN_LIMIT

        facts = {
            key: str(value)
            for key, value in (record.fields or {}).items()
            if key != "name" and value not in (None, "")
        }
        curves: list[CurveSummary] = []
        if object_type in ("well", "wellbore"):
            element = parse_xml(record.xml)
            for key in _WELL_XML_FACTS if object_type == "well" else _WELLBORE_XML_FACTS:
                value = xd.text_of(element, key)
                if value:
                    facts[key] = value
        elif isinstance(record, LogRecord):
            facts["indexType"] = record.index_type
            facts["indexCurve"] = record.index_curve
            facts["direction"] = record.direction
            start, end = record.start_index, record.end_index
            if start is not None:
                facts["startIndex"] = _fact_value(start, record.index_uom)
            if end is not None:
                facts["endIndex"] = _fact_value(end, record.index_uom)
            facts["curveCount"] = str(len(record.curves))
            curves = [
                CurveSummary(curve.mnemonic, curve.unit, curve.is_index, curve.description)
                for curve in sorted(record.curves, key=lambda item: item.ordering)
            ][:OVERVIEW_CURVES_LIMIT]
        elif isinstance(record, TrajectoryRecord | MudLogRecord):
            if record.md_min is not None:
                facts["mdMin"] = _fact_value(record.md_min, record.md_uom)
            if record.md_max is not None:
                facts["mdMax"] = _fact_value(record.md_max, record.md_uom)

        return ObjectOverview(
            summary=self._summary(object_type, record),
            well=well_ref,
            wellbore=wellbore_ref,
            children=children[:OVERVIEW_CHILDREN_LIMIT],
            children_truncated=truncated,
            facts=facts,
            curves=curves,
            editable=self._editable_values(object_type, record),
        )

    def _editable_values(self, object_type: str, record: StoredObject) -> dict[str, str]:
        if object_type not in ("well", "wellbore"):
            return {}
        return read_values(parse_xml(record.xml), object_type)

    async def _children(self, object_type: str, record: StoredObject) -> list[ObjectSummary]:
        limit = OVERVIEW_CHILDREN_LIMIT + 1
        if object_type == "well":
            rows = await self._wellbores.list(ListFilter(uid_well=record.uid, limit=limit))
            return [self._summary("wellbore", row) for row in rows]
        if object_type == "wellbore":
            found: list[ObjectSummary] = []
            for child_type, repo in (
                ("log", self._logs),
                ("trajectory", self._trajectories),
                ("mudLog", self._mud_logs),
            ):
                rows = await repo.list(
                    ListFilter(uid_well=record.uid_well, uid_wellbore=record.uid, limit=limit)
                )
                found += [self._summary(child_type, row) for row in rows]
            return found
        return []

    async def dependencies(
        self,
        object_type: str,
        uid: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        principal: Principal | None = None,
    ) -> list[str]:
        record = await self._get(object_type, uid, uid_well, uid_wellbore)
        if record is None or not await self._visible(principal, object_type, record):
            raise NotFoundError("Objeto no encontrado.")
        if object_type == "well":
            children = await self._wellbores.list(ListFilter(uid_well=uid))
            return [f"wellbore:{child.uid}" for child in children]
        if object_type == "wellbore":
            result = [
                f"log:{child.uid}"
                for child in await self._logs.list(ListFilter(uid_well=uid_well, uid_wellbore=uid))
            ]
            result += [
                f"trajectory:{child.uid}"
                for child in await self._trajectories.list(
                    ListFilter(uid_well=uid_well, uid_wellbore=uid)
                )
            ]
            result += [
                f"mudLog:{child.uid}"
                for child in await self._mud_logs.list(
                    ListFilter(uid_well=uid_well, uid_wellbore=uid)
                )
            ]
            return result
        return []

    async def delete(
        self,
        object_type: str,
        uid: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        actor: str = "admin",
    ) -> None:
        record = await self._get(object_type, uid, uid_well, uid_wellbore)
        if record is None:
            raise NotFoundError("Objeto no encontrado.")
        dependencies = await self.dependencies(
            object_type, uid, uid_well=uid_well, uid_wellbore=uid_wellbore
        )
        if dependencies:
            raise ConflictError(
                "No se puede eliminar: el objeto tiene dependientes que deben "
                "eliminarse primero: " + ", ".join(dependencies) + "."
            )
        element = parse_xml(record.xml)
        xd.ensure_namespace(element)
        if object_type == "well":
            await self._wells.delete(uid)
        elif object_type == "wellbore":
            await self._wellbores.delete(uid, uid_well)
        elif object_type == "log":
            await self._logs.delete(uid, uid_well, uid_wellbore)
        elif object_type == "mudLog":
            await self._mud_logs.delete(uid, uid_well, uid_wellbore)
        else:
            await self._trajectories.delete(uid, uid_well, uid_wellbore)
        await self._change_log.add(
            ChangeLogRecord(
                uid=uid,
                object_type=object_type,
                change_type="delete",
                change_date=record.changed_at,
                uid_well=record.uid_well,
                uid_wellbore=record.uid_wellbore,
                name_object=xd.text_of(element, "name"),
                name_well=xd.text_of(element, "nameWell"),
                name_wellbore=xd.text_of(element, "nameWellbore"),
                owner_id=record.owner_id,
            )
        )

    async def update_fields(
        self,
        object_type: str,
        uid: str,
        changes: dict[str, str],
        *,
        changed_at: datetime,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        principal: Principal | None = None,
        actor: str = "admin",
        validate: Callable[[str, etree._Element], None] | None = None,
    ) -> ObjectSummary:
        """Cambia campos de un pozo o pozo lateral dentro del alcance del principal.

        Solo se aceptan los campos editables del tipo. Un valor vacío quita el elemento
        opcional; un valor nuevo se inserta en el orden del esquema. El XML resultante se
        valida antes de guardar.
        """
        if object_type not in ("well", "wellbore"):
            raise ValidationError(
                "La edición desde el panel solo aplica a pozos y pozos laterales."
            )
        allowed = set(editable_for(object_type))
        unknown = sorted(set(changes) - allowed)
        if unknown:
            raise ValidationError("Campo no editable: " + ", ".join(unknown) + ".")
        cleaned = {key: value.strip() for key, value in changes.items()}
        # El nombre es obligatorio en WITSML; los campos opcionales se quitan con "".
        if cleaned.get("name") == "":
            raise ValidationError("El nombre no puede quedar vacío.")
        record = await self._get(object_type, uid, uid_well, uid_wellbore)
        if record is None or not await self._visible(principal, object_type, record):
            raise NotFoundError("Objeto no encontrado.")
        element = parse_xml(record.xml)
        xd.ensure_namespace(element)
        for field, value in cleaned.items():
            apply_change(element, object_type, field, value)
        if validate is not None:
            # Lo que se guarda tiene que cumplir el XSD; si no, el cambio se rechaza.
            validate(object_type, element)
        fields = (
            xd.parse_well_fields(element)
            if object_type == "well"
            else xd.parse_wellbore_fields(element)
        )
        updated = replace(
            record,
            xml=serialize(element),
            name=xd.text_of(element, "name"),
            fields=fields,
            changed_at=changed_at,
        )
        await self._repository(object_type).update(updated)
        await self._change_log.add(
            ChangeLogRecord(
                uid=uid,
                object_type=object_type,
                change_type="update",
                change_date=changed_at,
                uid_well=updated.uid_well,
                uid_wellbore=updated.uid_wellbore,
                name_object=updated.name,
                name_well=xd.text_of(element, "nameWell"),
                name_wellbore=xd.text_of(element, "nameWellbore"),
                owner_id=updated.owner_id,
            )
        )
        return self._summary(object_type, updated)

    async def assign_owner(
        self,
        object_type: str,
        uid: str,
        *,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        owner_id: str,
        current_owner: str | None = None,
        match_current_owner: bool = False,
    ) -> int:
        """Asigna el objeto y sus descendientes a otra cuenta de servicio.

        ``current_owner`` indica de qué cuenta es el objeto (``None`` = sin asignar) cuando
        ``match_current_owner`` es verdadero. Lanza ``ConflictError`` si la cuenta destino
        ya tiene un objeto con ese uid o si el uid es ambiguo entre cuentas.
        """
        spec_for(object_type)
        if self._assignments is None:
            raise RuntimeError("Asignación de objetos no configurada.")
        moved = await self._assignments.assign(
            object_type,
            uid,
            uid_well,
            uid_wellbore,
            owner_id,
            current_owner=current_owner,
            match_current_owner=match_current_owner,
        )
        if moved == 0:
            raise NotFoundError("Objeto no encontrado.")
        return moved

    async def unknown_wells(self, uids: list[str]) -> list[str]:
        """Devuelve los uid de pozo que no existen en el inventario, sin repetir."""
        missing: list[str] = []
        for uid in dict.fromkeys(uids):
            if await self._wells.get(uid) is None:
                missing.append(uid)
        return missing

    def _repository(self, object_type: str):
        spec_for(object_type)
        return {
            "well": self._wells,
            "wellbore": self._wellbores,
            "log": self._logs,
            "mudLog": self._mud_logs,
            "trajectory": self._trajectories,
        }[object_type]

    async def _visible(
        self, principal: Principal | None, object_type: str, record: StoredObject
    ) -> bool:
        """Solo pozos dentro del alcance de la cuenta. La propiedad la filtra el repositorio."""
        if principal is None:
            return True
        readable = principal.readable_wells
        if readable is None:
            return True
        well = record.uid if object_type == "well" else record.uid_well
        return well in readable

    async def _get(
        self,
        object_type: str,
        uid: str,
        uid_well: str | None,
        uid_wellbore: str | None,
    ) -> StoredObject | None:
        if object_type == "well":
            return await self._wells.get(uid)
        if object_type == "wellbore":
            return await self._wellbores.get(uid, uid_well)
        if object_type == "log":
            return await self._logs.get(uid, uid_well, uid_wellbore)
        if object_type == "mudLog":
            return await self._mud_logs.get(uid, uid_well, uid_wellbore)
        if object_type == "trajectory":
            return await self._trajectories.get(uid, uid_well, uid_wellbore)
        raise NotFoundError("Tipo de objeto no soportado.")

    @staticmethod
    def _summary(object_type: str, record: StoredObject) -> ObjectSummary:
        return ObjectSummary(
            object_type=object_type,
            uid=record.uid,
            uid_well=record.uid_well,
            uid_wellbore=record.uid_wellbore,
            name=record.name,
            created_at=record.created_at,
            changed_at=record.changed_at,
            growing=record.growing,
            owner_id=record.owner_id,
        )


def _fact_value(value: object, uom: str | None) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    # Las columnas numéricas guardan muchos decimales: 40.000000000000000 se muestra como 40.
    text = format(value.normalize(), "f") if isinstance(value, Decimal) else str(value)
    return f"{text} {uom}" if uom else text
