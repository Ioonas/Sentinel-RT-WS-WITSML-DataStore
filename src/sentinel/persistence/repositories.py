"""Implementaciones SQLAlchemy de los puertos de persistencia."""

from __future__ import annotations

from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from sentinel.audit_config.domain import (
    IDENTITY_KIND_CHANNELS,
    SERVICE_NAMES,
    AuditActorSummary,
    AuditChannel,
    AuditEvent,
    AuditResult,
    MailJob,
    ServerConfig,
    ServiceRecord,
)
from sentinel.identity_access.domain import Grant, HumanRole, ServiceRole, WitsmlAction
from sentinel.identity_access.ports import (
    AdminUserRecord,
    InvitationRecord,
    PasswordResetRecord,
    ServiceAccountRecord,
    SessionRecord,
)
from sentinel.persistence.scoping import (
    OBJECT_TYPES,
    OWNER_SCOPE_KEY,
    UNASSIGNED_SCOPE,
    identity_key,
)
from sentinel.persistence.tables import (
    AdminSessionRow,
    AdminUserRow,
    AuditEventRow,
    ChangeLogRow,
    InvitationRow,
    LogCurveRow,
    LogRow,
    LogSampleRow,
    MailOutboxRow,
    MudLogRow,
    PasswordResetRow,
    ServerConfigRow,
    ServiceAccountRow,
    ServiceStatusRow,
    TrajectoryRow,
    TrajectoryStationRow,
    WellboreRow,
    WellRow,
)
from sentinel.shared.errors import ConflictError
from sentinel.witsml_application.domain.models import (
    ChangeLogRecord,
    LogCurve,
    LogRecord,
    LogSample,
    MudLogRecord,
    TrajectoryRecord,
    TrajectoryStation,
    WellboreRecord,
    WellRecord,
)
from sentinel.witsml_application.ports import ListFilter

# Tamaño de lote para listas IN (el protocolo de PostgreSQL admite 32 767 parámetros).
_IN_CHUNK = 5000


def _apply_common(row: Any, record: Any) -> None:
    row.uid = record.uid
    row.uid_well = record.uid_well
    row.uid_wellbore = record.uid_wellbore
    row.name = record.name
    row.xml = record.xml
    row.fields = record.fields
    row.d_tim_creation = record.created_at
    row.d_tim_last_change = record.changed_at
    row.growing_until = record.growing_until


def _to_well(row: WellRow) -> WellRecord:
    return WellRecord(
        uid=row.uid,
        uid_well=row.uid_well,
        uid_wellbore=row.uid_wellbore,
        name=row.name,
        xml=row.xml,
        fields=row.fields or {},
        created_at=row.d_tim_creation,
        changed_at=row.d_tim_last_change,
        growing_until=row.growing_until,
        db_id=row.id,
        owner_id=row.owner_id,
    )


def _to_wellbore(row: WellboreRow) -> WellboreRecord:
    return WellboreRecord(
        uid=row.uid,
        uid_well=row.uid_well,
        uid_wellbore=row.uid_wellbore,
        name=row.name,
        xml=row.xml,
        fields=row.fields or {},
        created_at=row.d_tim_creation,
        changed_at=row.d_tim_last_change,
        growing_until=row.growing_until,
        db_id=row.id,
        owner_id=row.owner_id,
    )


def _to_log(row: LogRow) -> LogRecord:
    return LogRecord(
        uid=row.uid,
        uid_well=row.uid_well,
        uid_wellbore=row.uid_wellbore,
        name=row.name,
        xml=row.xml,
        fields=row.fields or {},
        created_at=row.d_tim_creation,
        changed_at=row.d_tim_last_change,
        growing_until=row.growing_until,
        db_id=row.id,
        owner_id=row.owner_id,
        index_type=row.index_type,
        index_curve=row.index_curve,
        direction=row.direction,
        start_index_time=row.start_index_time,
        start_index_value=row.start_index_value,
        end_index_time=row.end_index_time,
        end_index_value=row.end_index_value,
        index_uom=row.index_uom,
        curves=[
            LogCurve(
                mnemonic=curve.mnemonic,
                unit=curve.unit,
                curve_type=curve.curve_type,
                is_index=curve.is_index,
                description=curve.description,
                uid=curve.curve_uid,
                ordering=curve.ordering,
            )
            for curve in row.curves
        ],
    )


def _to_trajectory(row: TrajectoryRow) -> TrajectoryRecord:
    return TrajectoryRecord(
        uid=row.uid,
        uid_well=row.uid_well,
        uid_wellbore=row.uid_wellbore,
        name=row.name,
        xml=row.xml,
        fields=row.fields or {},
        created_at=row.d_tim_creation,
        changed_at=row.d_tim_last_change,
        growing_until=row.growing_until,
        db_id=row.id,
        owner_id=row.owner_id,
        md_min=row.md_min,
        md_max=row.md_max,
        md_uom=row.md_uom,
    )


def _to_mudlog(row: MudLogRow) -> MudLogRecord:
    return MudLogRecord(
        uid=row.uid,
        uid_well=row.uid_well,
        uid_wellbore=row.uid_wellbore,
        name=row.name,
        xml=row.xml,
        fields=row.fields or {},
        created_at=row.d_tim_creation,
        changed_at=row.d_tim_last_change,
        growing_until=row.growing_until,
        db_id=row.id,
        owner_id=row.owner_id,
        md_min=row.md_min,
        md_max=row.md_max,
        md_uom=row.md_uom,
    )


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _list_order(model: Any, filters: ListFilter) -> Any:
    if filters.newest_first:
        return (model.d_tim_last_change.desc(), model.id.desc())
    return (model.id,)


def _apply_text_filters(stmt: Any, model: Any, filters: ListFilter) -> Any:
    if filters.uid:
        stmt = stmt.where(func.lower(model.uid) == filters.uid.lower())
    if filters.uid_well:
        stmt = stmt.where(func.lower(model.uid_well) == filters.uid_well.lower())
    if filters.uid_wellbore:
        stmt = stmt.where(
            func.lower(model.uid_wellbore) == filters.uid_wellbore.lower()
        )
    if filters.name:
        stmt = stmt.where(func.lower(model.name) == filters.name.lower())
    for key, value in filters.text_filters.items():
        if key == "name":
            continue
        stmt = stmt.where(func.lower(model.fields[key].astext) == value.lower())
    if filters.created_after is not None:
        stmt = stmt.where(model.d_tim_creation > filters.created_after)
    if filters.changed_after is not None:
        stmt = stmt.where(model.d_tim_last_change > filters.changed_after)
    if filters.contains:
        pattern = "%" + _escape_like(filters.contains.lower()) + "%"
        stmt = stmt.where(
            or_(
                func.lower(model.uid).like(pattern, escape="\\"),
                func.lower(model.name).like(pattern, escape="\\"),
            )
        )
    if filters.owner_unassigned:
        stmt = stmt.where(model.owner_id.is_(None))
    elif filters.owner_id:
        stmt = stmt.where(model.owner_id == filters.owner_id)
    if filters.growing is True:
        stmt = stmt.where(model.growing_until.is_not(None))
    elif filters.growing is False:
        stmt = stmt.where(model.growing_until.is_(None))
    if filters.allowed_wells is not None:
        if model is WellRow:
            stmt = stmt.where(
                func.lower(model.uid).in_(
                    {value.lower() for value in filters.allowed_wells}
                )
            )
        else:
            stmt = stmt.where(
                func.lower(model.uid_well).in_(
                    {value.lower() for value in filters.allowed_wells}
                )
            )
    return stmt


class SqlAlchemyWellRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(
        self, uid: str, uid_well: str | None = None, *, for_update: bool = False
    ) -> WellRecord | None:
        stmt = select(WellRow).where(func.lower(WellRow.uid) == uid.lower())
        if for_update:
            stmt = stmt.with_for_update()
        row = await self._session.scalar(stmt)
        return _to_well(row) if row else None

    async def list(self, filters: ListFilter) -> list[WellRecord]:
        stmt = _apply_text_filters(select(WellRow), WellRow, filters)
        stmt = stmt.order_by(*_list_order(WellRow, filters))
        if filters.limit:
            stmt = stmt.limit(filters.limit)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_well(row) for row in rows]

    async def add(self, record: WellRecord) -> None:
        row = WellRow()
        _apply_common(row, record)
        self._session.add(row)
        await self._session.flush()

    async def update(self, record: WellRecord) -> None:
        row = await self._session.get(WellRow, record.db_id)
        if row is None:
            raise LookupError("well no encontrado para actualizar")
        _apply_common(row, record)

    async def delete(self, uid: str) -> None:
        await self._session.execute(
            delete(WellRow).where(func.lower(WellRow.uid) == uid.lower())
        )

    async def has_children(self, uid: str) -> bool:
        exists = await self._session.scalar(
            select(WellboreRow.id)
            .where(func.lower(WellboreRow.uid_well) == uid.lower())
            .limit(1)
        )
        return exists is not None


class SqlAlchemyWellboreRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(
        self, uid: str, uid_well: str | None = None, *, for_update: bool = False
    ) -> WellboreRecord | None:
        stmt = select(WellboreRow).where(func.lower(WellboreRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(WellboreRow.uid_well) == uid_well.lower())
        if for_update:
            stmt = stmt.with_for_update()
        row = await self._session.scalar(stmt)
        return _to_wellbore(row) if row else None

    async def list(self, filters: ListFilter) -> list[WellboreRecord]:
        stmt = _apply_text_filters(select(WellboreRow), WellboreRow, filters)
        stmt = stmt.order_by(*_list_order(WellboreRow, filters))
        if filters.limit:
            stmt = stmt.limit(filters.limit)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_wellbore(row) for row in rows]

    async def add(self, record: WellboreRecord) -> None:
        row = WellboreRow()
        _apply_common(row, record)
        self._session.add(row)
        await self._session.flush()

    async def update(self, record: WellboreRecord) -> None:
        row = await self._session.get(WellboreRow, record.db_id)
        if row is None:
            raise LookupError("wellbore no encontrado para actualizar")
        _apply_common(row, record)

    async def delete(self, uid: str, uid_well: str | None = None) -> None:
        stmt = delete(WellboreRow).where(func.lower(WellboreRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(WellboreRow.uid_well) == uid_well.lower())
        await self._session.execute(stmt)

    async def has_children(self, uid: str, uid_well: str | None = None) -> bool:
        for model in (LogRow, TrajectoryRow, MudLogRow):
            stmt = select(model.id).where(
                func.lower(model.uid_wellbore) == uid.lower()
            )
            if uid_well:
                stmt = stmt.where(func.lower(model.uid_well) == uid_well.lower())
            if await self._session.scalar(stmt.limit(1)) is not None:
                return True
        return False


class SqlAlchemyLogRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(
        self,
        uid: str,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        *,
        for_update: bool = False,
    ) -> LogRecord | None:
        stmt = (
            select(LogRow)
            .options(selectinload(LogRow.curves))
            .where(func.lower(LogRow.uid) == uid.lower())
        )
        if uid_well:
            stmt = stmt.where(func.lower(LogRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(func.lower(LogRow.uid_wellbore) == uid_wellbore.lower())
        if for_update:
            stmt = stmt.with_for_update()
        row = await self._session.scalar(stmt)
        return _to_log(row) if row else None

    async def list(self, filters: ListFilter) -> list[LogRecord]:
        stmt = (
            select(LogRow)
            .options(selectinload(LogRow.curves))
            .where(True)
        )
        stmt = _apply_text_filters(stmt, LogRow, filters)
        stmt = stmt.order_by(*_list_order(LogRow, filters))
        if filters.limit:
            stmt = stmt.limit(filters.limit)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_log(row) for row in rows]

    async def add(self, record: LogRecord) -> None:
        row = LogRow(
            index_type=record.index_type,
            index_curve=record.index_curve,
            direction=record.direction,
            start_index_time=record.start_index_time,
            start_index_value=record.start_index_value,
            end_index_time=record.end_index_time,
            end_index_value=record.end_index_value,
            index_uom=record.index_uom,
        )
        _apply_common(row, record)
        self._session.add(row)
        await self._session.flush()
        record.db_id = row.id
        await self._insert_curves(row.id, record.curves)

    async def update(self, record: LogRecord) -> None:
        row = await self._session.get(LogRow, record.db_id)
        if row is None:
            raise LookupError("log no encontrado para actualizar")
        _apply_common(row, record)
        row.index_type = record.index_type
        row.index_curve = record.index_curve
        row.direction = record.direction
        row.start_index_time = record.start_index_time
        row.start_index_value = record.start_index_value
        row.end_index_time = record.end_index_time
        row.end_index_value = record.end_index_value
        row.index_uom = record.index_uom

    async def delete(
        self, uid: str, uid_well: str | None = None, uid_wellbore: str | None = None
    ) -> None:
        stmt = select(LogRow.id).where(func.lower(LogRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(LogRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(func.lower(LogRow.uid_wellbore) == uid_wellbore.lower())
        log_id = await self._session.scalar(stmt)
        if log_id is None:
            return
        await self._session.execute(delete(LogSampleRow).where(LogSampleRow.log_id == log_id))
        await self._session.execute(delete(LogCurveRow).where(LogCurveRow.log_id == log_id))
        await self._session.execute(delete(LogRow).where(LogRow.id == log_id))

    async def _log_id(self, log_uid: str) -> int | None:
        return await self._session.scalar(
            select(LogRow.id).where(func.lower(LogRow.uid) == log_uid.lower())
        )

    def _range_conditions(
        self,
        stmt: Any,
        start: datetime | Decimal | None,
        end: datetime | Decimal | None,
        decreasing: bool = False,
    ) -> Any:
        """Filtra filas por rango de índice (Store API, consulta de subconjunto).

        Con ambos extremos el rango es cerrado. Con uno solo, el rango queda
        abierto hacia el otro lado en el sentido del log: ``startIndex`` sin
        ``endIndex`` pide desde ese índice hasta el final, y ``endIndex`` sin
        ``startIndex`` desde el principio hasta ese índice. En un log
        decreciente "hacia el final" significa hacia índices menores.
        """
        if start is None and end is None:
            return stmt
        column = (
            LogSampleRow.index_time
            if isinstance(start, datetime) or isinstance(end, datetime)
            else LogSampleRow.index_value
        )
        if start is not None and end is not None:
            lo, hi = self._ordered(start, end)
            return stmt.where(column >= lo).where(column <= hi)
        if start is not None:
            return stmt.where(column <= start if decreasing else column >= start)
        return stmt.where(column >= end if decreasing else column <= end)

    async def list_samples(
        self,
        log_uid: str,
        *,
        start: datetime | Decimal | None = None,
        end: datetime | Decimal | None = None,
        decreasing: bool = False,
        latest: int | None = None,
        limit: int | None = None,
    ) -> list[LogSample]:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return []
        stmt = select(LogSampleRow).where(LogSampleRow.log_id == log_id)
        if latest is not None:
            stmt = stmt.order_by(LogSampleRow.sample_order.desc()).limit(latest)
            rows = list((await self._session.scalars(stmt)).all())
            rows.reverse()
            return [self._to_sample(row) for row in rows]
        stmt = self._range_conditions(stmt, start, end, decreasing)
        stmt = stmt.order_by(LogSampleRow.sample_order)
        if limit is not None:
            stmt = stmt.limit(limit)
        rows = (await self._session.scalars(stmt)).all()
        return [self._to_sample(row) for row in rows]

    async def count_samples(
        self,
        log_uid: str,
        *,
        start: datetime | Decimal | None = None,
        end: datetime | Decimal | None = None,
        decreasing: bool = False,
    ) -> int:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return 0
        stmt = select(func.count(LogSampleRow.id)).where(
            LogSampleRow.log_id == log_id
        )
        stmt = self._range_conditions(stmt, start, end, decreasing)
        return int(await self._session.scalar(stmt) or 0)

    async def sample_range(
        self, log_uid: str
    ) -> tuple[datetime | Decimal | None, datetime | Decimal | None]:
        index_type = await self._session.scalar(
            select(LogRow.index_type).where(
                func.lower(LogRow.uid) == log_uid.lower()
            )
        )
        if index_type is None:
            return None, None
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return None, None
        low_column = (
            LogSampleRow.index_time if index_type == "time" else LogSampleRow.index_value
        )
        stmt = select(func.min(low_column), func.max(low_column)).where(
            LogSampleRow.log_id == log_id
        )
        result = (await self._session.execute(stmt)).one()
        low, high = result[0], result[1]
        if low is None or high is None:
            return None, None
        return low, high

    async def delete_samples(
        self,
        log_uid: str,
        *,
        start: datetime | Decimal | None = None,
        end: datetime | Decimal | None = None,
        decreasing: bool = False,
    ) -> int:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return 0
        stmt = delete(LogSampleRow).where(LogSampleRow.log_id == log_id)
        stmt = self._range_conditions(stmt, start, end, decreasing)
        result = await self._session.execute(stmt)
        await self._session.flush()
        return int(result.rowcount or 0)

    async def remove_curve_values(
        self,
        log_uid: str,
        mnemonic: str,
        *,
        start: datetime | Decimal | None = None,
        end: datetime | Decimal | None = None,
        decreasing: bool = False,
    ) -> int:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return 0
        stmt = select(LogSampleRow).where(LogSampleRow.log_id == log_id)
        stmt = self._range_conditions(stmt, start, end, decreasing)
        rows = (await self._session.scalars(stmt)).all()
        changed = 0
        for row in rows:
            values = dict(row.values or {})
            if mnemonic in values:
                values.pop(mnemonic)
                row.values = values
                changed += 1
        await self._session.flush()
        return changed

    async def remove_curve_ranges(
        self,
        log_uid: str,
        ranges: dict[str, tuple[datetime | Decimal, datetime | Decimal]],
    ) -> int:
        """Quita el valor de cada curva dentro de su rango, con una sola lectura.

        Equivale a llamar ``remove_curve_values`` por curva, pero lee una vez las
        filas del rango que cubre a todas las curvas (en un append al final del
        log, ninguna) en lugar de una consulta por curva.
        """
        if not ranges:
            return 0
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return 0
        lows = [low for low, _ in ranges.values()]
        highs = [high for _, high in ranges.values()]
        stmt = select(LogSampleRow).where(LogSampleRow.log_id == log_id)
        stmt = self._range_conditions(stmt, min(lows), max(highs))
        changed = 0
        for row in (await self._session.scalars(stmt)).all():
            index = row.index_time if row.index_time is not None else row.index_value
            values = dict(row.values or {})
            removed = False
            for mnemonic, (low, high) in ranges.items():
                if mnemonic in values and low <= index <= high:
                    values.pop(mnemonic)
                    removed = True
            if removed:
                row.values = values
                changed += 1
        await self._session.flush()
        return changed

    async def upsert_samples(
        self, log_uid: str, samples: list[LogSample], index_type: str
    ) -> tuple[int, int]:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            raise LookupError("log no encontrado para muestras")
        # Solo se leen las filas con los índices que llegan y el último orden: agregar
        # una fila cuesta lo mismo con diez filas previas que con cien mil.
        column = LogSampleRow.index_time if index_type == "time" else LogSampleRow.index_value
        keys = list(
            {
                key
                for sample in samples
                if (key := sample.index_time if index_type == "time" else sample.index_value)
                is not None
            }
        )
        existing: dict[Any, LogSampleRow] = {}
        for start in range(0, len(keys), _IN_CHUNK):
            chunk = keys[start : start + _IN_CHUNK]
            rows = await self._session.scalars(
                select(LogSampleRow)
                .where(LogSampleRow.log_id == log_id)
                .where(column.in_(chunk))
            )
            for row in rows:
                existing[row.index_time if index_type == "time" else row.index_value] = row
        last_order = await self._session.scalar(
            select(func.max(LogSampleRow.sample_order)).where(LogSampleRow.log_id == log_id)
        )
        next_order = 0 if last_order is None else last_order + 1
        inserted = 0
        updated = 0
        for sample in samples:
            key = sample.index_time if index_type == "time" else sample.index_value
            current = existing.get(key)
            if current is not None:
                merged = dict(current.values or {})
                # Un valor vacío no borra el dato previamente almacenado.
                merged.update(
                    {
                        mnemonic: value
                        for mnemonic, value in sample.values.items()
                        if value not in (None, "")
                    }
                )
                current.values = merged
                updated += 1
                continue
            row = LogSampleRow(
                log_id=log_id,
                sample_order=next_order,
                index_time=sample.index_time,
                index_value=sample.index_value,
                values=sample.values,
            )
            self._session.add(row)
            existing[key] = row
            next_order += 1
            inserted += 1
        await self._session.flush()
        return inserted, updated

    async def replace_curves(self, log_uid: str, curves: list[LogCurve]) -> None:
        log_id = await self._log_id(log_uid)
        if log_id is None:
            return
        await self._session.execute(delete(LogCurveRow).where(LogCurveRow.log_id == log_id))
        await self._insert_curves(log_id, curves)
        await self._session.flush()

    async def _insert_curves(self, log_id: int, curves: list[LogCurve]) -> None:
        for curve in curves:
            self._session.add(
                LogCurveRow(
                    log_id=log_id,
                    mnemonic=curve.mnemonic,
                    unit=curve.unit,
                    curve_type=curve.curve_type,
                    is_index=curve.is_index,
                    description=curve.description,
                    curve_uid=curve.uid,
                    ordering=curve.ordering,
                )
            )
        await self._session.flush()

    @staticmethod
    def _to_sample(row: LogSampleRow) -> LogSample:
        return LogSample(
            order=row.sample_order,
            index_time=row.index_time,
            index_value=row.index_value,
            values=row.values or {},
        )

    @staticmethod
    def _ordered(
        start: datetime | Decimal | None, end: datetime | Decimal | None
    ) -> tuple[Any, Any]:
        values = [value for value in (start, end) if value is not None]
        if not values:
            return None, None
        return min(values), max(values)


class SqlAlchemyTrajectoryRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(
        self,
        uid: str,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        *,
        for_update: bool = False,
    ) -> TrajectoryRecord | None:
        stmt = select(TrajectoryRow).where(
            func.lower(TrajectoryRow.uid) == uid.lower()
        )
        if uid_well:
            stmt = stmt.where(func.lower(TrajectoryRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(
                func.lower(TrajectoryRow.uid_wellbore) == uid_wellbore.lower()
            )
        if for_update:
            stmt = stmt.with_for_update()
        row = await self._session.scalar(stmt)
        return _to_trajectory(row) if row else None

    async def list(self, filters: ListFilter) -> list[TrajectoryRecord]:
        stmt = _apply_text_filters(select(TrajectoryRow), TrajectoryRow, filters)
        stmt = stmt.order_by(*_list_order(TrajectoryRow, filters))
        if filters.limit:
            stmt = stmt.limit(filters.limit)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_trajectory(row) for row in rows]

    async def add(self, record: TrajectoryRecord) -> None:
        row = TrajectoryRow(
            md_min=record.md_min,
            md_max=record.md_max,
            md_uom=record.md_uom,
        )
        _apply_common(row, record)
        self._session.add(row)
        await self._session.flush()
        record.db_id = row.id

    async def update(self, record: TrajectoryRecord) -> None:
        row = await self._session.get(TrajectoryRow, record.db_id)
        if row is None:
            raise LookupError("trajectory no encontrado para actualizar")
        _apply_common(row, record)
        row.md_min = record.md_min
        row.md_max = record.md_max
        row.md_uom = record.md_uom

    async def delete(
        self, uid: str, uid_well: str | None = None, uid_wellbore: str | None = None
    ) -> None:
        stmt = select(TrajectoryRow.id).where(
            func.lower(TrajectoryRow.uid) == uid.lower()
        )
        if uid_well:
            stmt = stmt.where(func.lower(TrajectoryRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(
                func.lower(TrajectoryRow.uid_wellbore) == uid_wellbore.lower()
            )
        trajectory_id = await self._session.scalar(stmt)
        if trajectory_id is None:
            return
        await self._session.execute(
            delete(TrajectoryStationRow).where(
                TrajectoryStationRow.trajectory_id == trajectory_id
            )
        )
        await self._session.execute(
            delete(TrajectoryRow).where(TrajectoryRow.id == trajectory_id)
        )

    async def list_stations(
        self,
        trajectory_uid: str,
        *,
        md_min: Decimal | None = None,
        md_max: Decimal | None = None,
    ) -> list[TrajectoryStation]:
        trajectory_id = await self._session.scalar(
            select(TrajectoryRow.id).where(
                func.lower(TrajectoryRow.uid) == trajectory_uid.lower()
            )
        )
        if trajectory_id is None:
            return []
        stmt = select(TrajectoryStationRow).where(
            TrajectoryStationRow.trajectory_id == trajectory_id
        )
        if md_min is not None:
            stmt = stmt.where(TrajectoryStationRow.md >= md_min)
        if md_max is not None:
            stmt = stmt.where(TrajectoryStationRow.md <= md_max)
        stmt = stmt.order_by(TrajectoryStationRow.station_order)
        rows = (await self._session.scalars(stmt)).all()
        return [
            TrajectoryStation(
                order=row.station_order,
                md=row.md,
                incl=row.incl,
                azi=row.azi,
                tvd=row.tvd,
                xml=row.xml,
            )
            for row in rows
        ]

    async def replace_stations(
        self, trajectory_uid: str, stations: list[TrajectoryStation]
    ) -> None:
        trajectory_id = await self._session.scalar(
            select(TrajectoryRow.id).where(
                func.lower(TrajectoryRow.uid) == trajectory_uid.lower()
            )
        )
        if trajectory_id is None:
            return
        # Se compara posición por posición y solo se escribe lo que cambió: agregar
        # una estación al final es un INSERT, no reescribir toda la trayectoria.
        rows = (
            await self._session.scalars(
                select(TrajectoryStationRow).where(
                    TrajectoryStationRow.trajectory_id == trajectory_id
                )
            )
        ).all()
        by_order = {row.station_order: row for row in rows}
        for order, station in enumerate(stations):
            fields = {
                "md": station.md,
                "incl": station.incl,
                "azi": station.azi,
                "tvd": station.tvd,
                "xml": station.xml,
            }
            row = by_order.pop(order, None)
            if row is None:
                self._session.add(
                    TrajectoryStationRow(
                        trajectory_id=trajectory_id, station_order=order, **fields
                    )
                )
                continue
            for name, value in fields.items():
                if getattr(row, name) != value:
                    setattr(row, name, value)
        for row in by_order.values():
            await self._session.delete(row)
        await self._session.flush()


class SqlAlchemyMudLogRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(
        self,
        uid: str,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        *,
        for_update: bool = False,
    ) -> MudLogRecord | None:
        stmt = select(MudLogRow).where(func.lower(MudLogRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(MudLogRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(
                func.lower(MudLogRow.uid_wellbore) == uid_wellbore.lower()
            )
        if for_update:
            stmt = stmt.with_for_update()
        row = await self._session.scalar(stmt)
        return _to_mudlog(row) if row else None

    async def list(self, filters: ListFilter) -> list[MudLogRecord]:
        stmt = _apply_text_filters(select(MudLogRow), MudLogRow, filters)
        stmt = stmt.order_by(*_list_order(MudLogRow, filters))
        if filters.limit:
            stmt = stmt.limit(filters.limit)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_mudlog(row) for row in rows]

    async def add(self, record: MudLogRecord) -> None:
        row = MudLogRow(
            md_min=record.md_min,
            md_max=record.md_max,
            md_uom=record.md_uom,
        )
        _apply_common(row, record)
        self._session.add(row)
        await self._session.flush()
        record.db_id = row.id

    async def update(self, record: MudLogRecord) -> None:
        row = await self._session.get(MudLogRow, record.db_id)
        if row is None:
            raise LookupError("mudLog no encontrado para actualizar")
        _apply_common(row, record)
        row.md_min = record.md_min
        row.md_max = record.md_max
        row.md_uom = record.md_uom

    async def delete(
        self, uid: str, uid_well: str | None = None, uid_wellbore: str | None = None
    ) -> None:
        stmt = delete(MudLogRow).where(func.lower(MudLogRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(MudLogRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(
                func.lower(MudLogRow.uid_wellbore) == uid_wellbore.lower()
            )
        await self._session.execute(stmt)


class SqlAlchemyChangeLogRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add(self, record: ChangeLogRecord) -> None:
        self._session.add(
            ChangeLogRow(
                uid=record.uid,
                object_type=record.object_type,
                change_type=record.change_type,
                change_date=record.change_date,
                uid_well=record.uid_well,
                uid_wellbore=record.uid_wellbore,
                name_object=record.name_object,
                name_well=record.name_well,
                name_wellbore=record.name_wellbore,
                change_info=record.change_info,
                mnemonics=record.mnemonics,
                start_index=record.start_index,
                end_index=record.end_index,
                owner_id=record.owner_id,
            )
        )
        await self._session.flush()

    async def search(
        self,
        *,
        object_type: str | None = None,
        uid: str | None = None,
        uid_well: str | None = None,
        uid_wellbore: str | None = None,
        change_type: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        allowed_wells: frozenset[str] | None = None,
        limit: int = 1000,
    ) -> list[ChangeLogRecord]:
        stmt = select(ChangeLogRow)
        if object_type:
            stmt = stmt.where(ChangeLogRow.object_type == object_type)
        if uid:
            stmt = stmt.where(func.lower(ChangeLogRow.uid) == uid.lower())
        if uid_well:
            stmt = stmt.where(func.lower(ChangeLogRow.uid_well) == uid_well.lower())
        if uid_wellbore:
            stmt = stmt.where(
                func.lower(ChangeLogRow.uid_wellbore) == uid_wellbore.lower()
            )
        if change_type:
            stmt = stmt.where(ChangeLogRow.change_type == change_type)
        if start:
            stmt = stmt.where(ChangeLogRow.change_date >= start)
        if end:
            stmt = stmt.where(ChangeLogRow.change_date <= end)
        if allowed_wells is not None:
            stmt = stmt.where(
                func.lower(ChangeLogRow.uid_well).in_(
                    {value.lower() for value in allowed_wells}
                )
            )
        stmt = stmt.order_by(ChangeLogRow.change_date, ChangeLogRow.id).limit(limit)
        rows = (await self._session.scalars(stmt)).all()
        return [
            ChangeLogRecord(
                uid=row.uid,
                object_type=row.object_type,
                change_type=row.change_type,
                change_date=row.change_date,
                uid_well=row.uid_well,
                uid_wellbore=row.uid_wellbore,
                name_object=row.name_object,
                name_well=row.name_well,
                name_wellbore=row.name_wellbore,
                change_info=row.change_info,
                mnemonics=row.mnemonics,
                start_index=row.start_index,
                end_index=row.end_index,
            )
            for row in rows
        ]


class SqlAlchemyAuditRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add(self, event: AuditEvent) -> None:
        self._session.add(
            AuditEventRow(
                occurred_at=event.occurred_at,
                actor_id=event.actor_id,
                actor_name=event.actor_name,
                channel=event.channel.value,
                action=event.action,
                object_type=event.object_type,
                object_uid=event.object_uid,
                result=event.result.value,
                correlation_id=event.correlation_id,
                duration_ms=event.duration_ms,
                details=event.details,
            )
        )
        await self._session.flush()

    async def search(
        self,
        *,
        limit: int = 50,
        cursor: int | None = None,
        after_id: int | None = None,
        actor: str | None = None,
        action: str | None = None,
        object_type: str | None = None,
        object_uid: str | None = None,
        result: str | None = None,
        correlation_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        identity_kind: str | None = None,
    ) -> tuple[list[AuditEvent], int | None]:
        stmt = select(AuditEventRow)
        if identity_kind:
            channels = IDENTITY_KIND_CHANNELS.get(identity_kind)
            if channels is None:
                return [], None
            stmt = stmt.where(AuditEventRow.channel.in_(channels))
        if cursor is not None:
            stmt = stmt.where(AuditEventRow.id < cursor)
        if after_id is not None:
            # Refresco incremental: solo lo posterior al último evento visto.
            # Recorre la llave primaria desde after_id, así que casi siempre es barato.
            stmt = stmt.where(AuditEventRow.id > after_id)
        if actor:
            stmt = stmt.where(AuditEventRow.actor_name == actor)
        if action:
            # Una acción completa ("wmls.GetFromStore.log") o solo su operación
            # ("wmls.GetFromStore"), que abarca todos los tipos de objeto.
            prefix = action.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            stmt = stmt.where(
                or_(
                    AuditEventRow.action == action,
                    AuditEventRow.action.like(f"{prefix}.%", escape="\\"),
                )
            )
        if object_type:
            stmt = stmt.where(AuditEventRow.object_type == object_type)
        if object_uid:
            stmt = stmt.where(AuditEventRow.object_uid == object_uid)
        if result:
            stmt = stmt.where(AuditEventRow.result == result)
        if correlation_id:
            stmt = stmt.where(AuditEventRow.correlation_id == correlation_id)
        if start:
            stmt = stmt.where(AuditEventRow.occurred_at >= start)
        if end:
            stmt = stmt.where(AuditEventRow.occurred_at <= end)
        stmt = stmt.order_by(AuditEventRow.id.desc()).limit(limit + 1)
        rows = (await self._session.scalars(stmt)).all()
        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            next_cursor = rows[-1].id
        return [self._to_event(row) for row in rows], next_cursor

    async def actors(self, limit: int = 500) -> list[AuditActorSummary]:
        stmt = (
            select(
                AuditEventRow.actor_name,
                func.array_agg(func.distinct(AuditEventRow.channel)),
                func.count(AuditEventRow.id),
                func.max(AuditEventRow.occurred_at),
            )
            .group_by(AuditEventRow.actor_name)
            .order_by(func.max(AuditEventRow.occurred_at).desc())
            .limit(limit)
        )
        rows = (await self._session.execute(stmt)).all()
        return [
            AuditActorSummary(
                actor_name=name,
                channels=tuple(sorted(channels or ())),
                events=int(count),
                last_event_at=last,
            )
            for name, channels, count, last in rows
        ]

    async def actions(self, limit: int = 500) -> list[tuple[str, int]]:
        """Acciones registradas y cuántos eventos tiene cada una."""
        stmt = (
            select(AuditEventRow.action, func.count(AuditEventRow.id))
            .group_by(AuditEventRow.action)
            .order_by(AuditEventRow.action)
            .limit(limit)
        )
        rows = (await self._session.execute(stmt)).all()
        return [(action, int(count)) for action, count in rows]

    @staticmethod
    def _to_event(row: AuditEventRow) -> AuditEvent:
        return AuditEvent(
            id=row.id,
            occurred_at=row.occurred_at,
            actor_id=row.actor_id,
            actor_name=row.actor_name,
            channel=AuditChannel(row.channel),
            action=row.action,
            object_type=row.object_type,
            object_uid=row.object_uid,
            result=AuditResult(row.result),
            correlation_id=row.correlation_id,
            duration_ms=row.duration_ms,
            details=row.details or {},
        )


class SqlAlchemyConfigRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self) -> ServerConfig | None:
        row = await self._session.get(ServerConfigRow, 1)
        return self._to_config(row) if row else None

    async def save(self, config: ServerConfig) -> None:
        row = await self._session.get(ServerConfigRow, 1)
        if row is None:
            row = ServerConfigRow(id=1)
            self._session.add(row)
        for field in (
            "contact_name",
            "contact_email",
            "contact_phone",
            "description",
            "product_name",
            "vendor",
            "version",
            "schema_version",
            "api_version",
            "setup_completed",
            "max_data_nodes",
            "max_data_points",
            "growing_timeout_seconds",
            "change_detection_seconds",
            "max_request_latest_values",
            "cascaded_delete",
            "support_uom_conversion",
            "mail_from",
            "mail_max_attempts",
            "mail_backoff_base_seconds",
            "updated_at",
            "updated_by",
        ):
            setattr(row, field, getattr(config, field))
        await self._session.flush()

    @staticmethod
    def _to_config(row: ServerConfigRow) -> ServerConfig:
        return ServerConfig(
            contact_name=row.contact_name,
            contact_email=row.contact_email,
            contact_phone=row.contact_phone,
            description=row.description,
            product_name=row.product_name,
            vendor=row.vendor,
            version=row.version,
            schema_version=row.schema_version,
            api_version=row.api_version,
            setup_completed=row.setup_completed,
            max_data_nodes=row.max_data_nodes,
            max_data_points=row.max_data_points,
            growing_timeout_seconds=row.growing_timeout_seconds,
            change_detection_seconds=row.change_detection_seconds,
            max_request_latest_values=row.max_request_latest_values,
            cascaded_delete=row.cascaded_delete,
            support_uom_conversion=row.support_uom_conversion,
            mail_from=row.mail_from,
            mail_max_attempts=row.mail_max_attempts,
            mail_backoff_base_seconds=row.mail_backoff_base_seconds,
            updated_at=row.updated_at,
            updated_by=row.updated_by,
        )


class SqlAlchemyServiceControl:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def _ensure_rows(self) -> None:
        for name in SERVICE_NAMES:
            if await self._session.get(ServiceStatusRow, name) is None:
                self._session.add(ServiceStatusRow(name=name, requested_generation=0))
        await self._session.flush()

    async def list_services(self) -> list[ServiceRecord]:
        await self._ensure_rows()
        stmt = select(ServiceStatusRow).order_by(ServiceStatusRow.name)
        rows = (await self._session.scalars(stmt)).all()
        return [_to_service(row) for row in rows]

    async def get_service(self, name: str) -> ServiceRecord | None:
        row = await self._session.get(ServiceStatusRow, name)
        return _to_service(row) if row else None

    async def request_restart(
        self, names: list[str], actor: str, now: datetime
    ) -> list[ServiceRecord]:
        await self._ensure_rows()
        records: list[ServiceRecord] = []
        for name in names:
            row = await self._session.get(ServiceStatusRow, name)
            if row is None:
                row = ServiceStatusRow(
                    name=name, requested_generation=0, state="stopped", in_flight=0
                )
                self._session.add(row)
            row.requested_generation += 1
            row.requested_at = now
            row.requested_by = actor
            await self._session.flush()
            records.append(_to_service(row))
        return records

    async def heartbeat(
        self,
        name: str,
        *,
        pid: int,
        state: str,
        in_flight: int,
        started_at: datetime | None,
        now: datetime,
        last_error: str | None,
        metrics: dict[str, Any] | None = None,
    ) -> None:
        row = await self._session.get(ServiceStatusRow, name)
        if row is None:
            row = ServiceStatusRow(name=name, requested_generation=0)
            self._session.add(row)
        row.pid = pid
        row.state = state
        row.in_flight = in_flight
        row.started_at = started_at or row.started_at
        row.heartbeat_at = now
        row.last_error = last_error
        if metrics is not None:
            row.metrics = metrics
        await self._session.flush()


def _to_service(row: ServiceStatusRow) -> ServiceRecord:
    return ServiceRecord(
        name=row.name,
        requested_generation=row.requested_generation,
        requested_at=row.requested_at,
        requested_by=row.requested_by,
        pid=row.pid,
        state=row.state,
        in_flight=row.in_flight,
        started_at=row.started_at,
        heartbeat_at=row.heartbeat_at,
        last_error=row.last_error,
        metrics=row.metrics,
    )


class SqlAlchemyIdentityRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get_service_account_by_name(
        self, name: str
    ) -> ServiceAccountRecord | None:
        row = await self._session.scalar(
            select(ServiceAccountRow).where(ServiceAccountRow.name == name)
        )
        return self._to_service(row) if row else None

    async def get_service_account(self, account_id: str) -> ServiceAccountRecord | None:
        row = await self._session.get(ServiceAccountRow, account_id)
        return self._to_service(row) if row else None

    async def list_service_accounts(self) -> list[ServiceAccountRecord]:
        rows = (await self._session.scalars(select(ServiceAccountRow))).all()
        return [self._to_service(row) for row in rows]

    async def save_service_account(self, account: ServiceAccountRecord) -> None:
        row = await self._session.get(ServiceAccountRow, account.id)
        if row is None:
            row = ServiceAccountRow(id=account.id)
            self._session.add(row)
        row.name = account.name
        row.role = account.role.value
        row.enabled = account.enabled
        row.credential_hash = account.credential_hash
        row.grants = [grant.to_dict() for grant in account.grants]
        row.well_scope = sorted(account.well_scope) if account.well_scope is not None else None
        row.created_at = account.created_at
        row.rotated_at = account.rotated_at
        row.last_used_at = account.last_used_at
        row.failed_attempts = account.failed_attempts
        row.locked_until = account.locked_until
        row.can_cascade_delete = account.can_cascade_delete
        row.replaced_by_id = account.replaced_by_id
        row.replacement_expires_at = account.replacement_expires_at
        row.archived_at = account.archived_at
        await self._session.flush()

    async def delete_service_account(self, account_id: str) -> None:
        await self._session.execute(
            delete(ServiceAccountRow).where(ServiceAccountRow.id == account_id)
        )

    async def get_admin_user_by_email(self, email: str) -> AdminUserRecord | None:
        row = await self._session.scalar(
            select(AdminUserRow).where(func.lower(AdminUserRow.email) == email.lower())
        )
        return self._to_admin(row) if row else None

    async def get_admin_user(self, user_id: str) -> AdminUserRecord | None:
        row = await self._session.get(AdminUserRow, user_id)
        return self._to_admin(row) if row else None

    async def list_admin_users(self) -> list[AdminUserRecord]:
        rows = (await self._session.scalars(select(AdminUserRow))).all()
        return [self._to_admin(row) for row in rows]

    async def list_admin_users_linked_to(self, account_id: str) -> list[AdminUserRecord]:
        rows = (
            await self._session.scalars(
                select(AdminUserRow).where(AdminUserRow.linked_service_account_id == account_id)
            )
        ).all()
        return [self._to_admin(row) for row in rows]

    async def save_admin_user(self, user: AdminUserRecord) -> None:
        row = await self._session.get(AdminUserRow, user.id)
        if row is None:
            row = AdminUserRow(id=user.id)
            self._session.add(row)
        row.email = user.email
        row.display_name = user.display_name
        row.role = user.role.value
        row.password_hash = user.password_hash
        row.enabled = user.enabled
        row.permissions = sorted(user.permissions)
        row.must_change_password = user.must_change_password
        row.created_at = user.created_at
        row.last_login_at = user.last_login_at
        row.failed_attempts = user.failed_attempts
        row.locked_until = user.locked_until
        row.linked_service_account_id = user.linked_service_account_id
        await self._session.flush()

    async def count_admin_users(self) -> int:
        return int(
            (await self._session.scalar(select(func.count()).select_from(AdminUserRow)))
            or 0
        )

    async def update_session_authenticated_at(self, token_hash: str, at: datetime) -> None:
        row = await self._session.get(AdminSessionRow, token_hash)
        if row is not None:
            row.authenticated_at = at
            await self._session.flush()

    async def save_session(self, session: SessionRecord) -> None:
        self._session.add(
            AdminSessionRow(
                token_hash=session.token_hash,
                user_id=session.user_id,
                csrf_token=session.csrf_token,
                created_at=session.created_at,
                expires_at=session.expires_at,
                authenticated_at=session.authenticated_at,
            )
        )
        await self._session.flush()

    async def get_session(self, token_hash: str) -> SessionRecord | None:
        row = await self._session.get(AdminSessionRow, token_hash)
        if row is None:
            return None
        return SessionRecord(
            token_hash=row.token_hash,
            user_id=row.user_id,
            csrf_token=row.csrf_token,
            created_at=row.created_at,
            expires_at=row.expires_at,
            authenticated_at=row.authenticated_at,
            revoked_at=row.revoked_at,
        )

    async def revoke_session(self, token_hash: str, revoked_at: datetime) -> None:
        await self._session.execute(
            update(AdminSessionRow)
            .where(AdminSessionRow.token_hash == token_hash)
            .values(revoked_at=revoked_at)
        )

    async def delete_admin_user(self, user_id: str) -> None:
        # Las sesiones y los restablecimientos pendientes referencian al usuario (RESTRICT).
        for row_type in (PasswordResetRow, AdminSessionRow):
            await self._session.execute(delete(row_type).where(row_type.user_id == user_id))
        await self._session.execute(delete(AdminUserRow).where(AdminUserRow.id == user_id))
        await self._session.flush()

    async def revoke_user_sessions(self, user_id: str, revoked_at: datetime) -> None:
        await self._session.execute(
            update(AdminSessionRow)
            .where(AdminSessionRow.user_id == user_id, AdminSessionRow.revoked_at.is_(None))
            .values(revoked_at=revoked_at)
        )

    async def list_user_sessions(self, user_id: str, now: datetime) -> list[SessionRecord]:
        rows = (
            await self._session.scalars(
                select(AdminSessionRow)
                .where(
                    AdminSessionRow.user_id == user_id,
                    AdminSessionRow.revoked_at.is_(None),
                    AdminSessionRow.expires_at > now,
                )
                .order_by(AdminSessionRow.authenticated_at.desc())
            )
        ).all()
        return [
            SessionRecord(
                token_hash=row.token_hash,
                user_id=row.user_id,
                csrf_token=row.csrf_token,
                created_at=row.created_at,
                expires_at=row.expires_at,
                authenticated_at=row.authenticated_at,
                revoked_at=row.revoked_at,
            )
            for row in rows
        ]

    async def revoke_other_user_sessions(
        self, user_id: str, keep_token_hash: str, revoked_at: datetime
    ) -> int:
        result = await self._session.execute(
            update(AdminSessionRow)
            .where(
                AdminSessionRow.user_id == user_id,
                AdminSessionRow.revoked_at.is_(None),
                # Solo sesiones activas: las vencidas no se cuentan ni se "cierran".
                AdminSessionRow.expires_at > revoked_at,
                AdminSessionRow.token_hash != keep_token_hash,
            )
            .values(revoked_at=revoked_at)
        )
        return int(result.rowcount or 0)

    async def save_invitation(self, invitation: InvitationRecord) -> None:
        self._session.add(
            InvitationRow(
                id=invitation.id,
                email=invitation.email,
                role=invitation.role.value,
                token_hash=invitation.token_hash,
                permissions=sorted(invitation.permissions),
                expires_at=invitation.expires_at,
                created_by=invitation.created_by,
                created_at=invitation.created_at,
                linked_service_account_id=invitation.linked_service_account_id,
            )
        )
        await self._session.flush()

    async def get_invitation_by_token_hash(
        self, token_hash: str
    ) -> InvitationRecord | None:
        row = await self._session.scalar(
            select(InvitationRow).where(InvitationRow.token_hash == token_hash)
        )
        if row is None:
            return None
        return InvitationRecord(
            id=row.id,
            email=row.email,
            role=HumanRole(row.role),
            token_hash=row.token_hash,
            expires_at=row.expires_at,
            created_by=row.created_by,
            permissions=frozenset(row.permissions or ()),
            accepted_at=row.accepted_at,
            created_at=row.created_at,
            revoked_at=row.revoked_at,
            linked_service_account_id=row.linked_service_account_id,
        )

    async def get_invitation(self, invitation_id: str) -> InvitationRecord | None:
        row = await self._session.get(InvitationRow, invitation_id)
        if row is None:
            return None
        return _to_invitation(row)

    async def list_pending_invitations(self) -> list[InvitationRecord]:
        # Incluye vencidas: son las que el administrador puede reenviar.
        rows = await self._session.scalars(
            select(InvitationRow)
            .where(
                InvitationRow.accepted_at.is_(None),
                InvitationRow.revoked_at.is_(None),
            )
            .order_by(InvitationRow.created_at.desc())
        )
        return [_to_invitation(row) for row in rows]

    async def list_invitations_for_email(self, email: str) -> list[InvitationRecord]:
        """Todas las del correo, incluidas canceladas y aceptadas; la más reciente primero."""
        rows = await self._session.scalars(
            select(InvitationRow)
            .where(InvitationRow.email == email)
            .order_by(InvitationRow.created_at.desc())
        )
        return [_to_invitation(row) for row in rows]

    async def mark_invitation_accepted(
        self, invitation_id: str, accepted_at: datetime
    ) -> None:
        await self._session.execute(
            update(InvitationRow)
            .where(InvitationRow.id == invitation_id)
            .values(accepted_at=accepted_at)
        )

    async def mark_invitation_revoked(
        self, invitation_id: str, revoked_at: datetime
    ) -> None:
        await self._session.execute(
            update(InvitationRow)
            .where(InvitationRow.id == invitation_id)
            .values(revoked_at=revoked_at)
        )

    async def save_password_reset(self, reset: PasswordResetRecord) -> None:
        self._session.add(
            PasswordResetRow(
                token_hash=reset.token_hash,
                user_id=reset.user_id,
                created_at=reset.created_at,
                expires_at=reset.expires_at,
            )
        )
        await self._session.flush()

    async def get_password_reset(
        self, token_hash: str
    ) -> PasswordResetRecord | None:
        row = await self._session.get(PasswordResetRow, token_hash)
        if row is None:
            return None
        return PasswordResetRecord(
            token_hash=row.token_hash,
            user_id=row.user_id,
            expires_at=row.expires_at,
            created_at=row.created_at,
            used_at=row.used_at,
        )

    async def mark_password_reset_used(
        self, token_hash: str, used_at: datetime
    ) -> None:
        await self._session.execute(
            update(PasswordResetRow)
            .where(PasswordResetRow.token_hash == token_hash)
            .values(used_at=used_at)
        )

    @staticmethod
    def _to_service(row: ServiceAccountRow) -> ServiceAccountRecord:
        return ServiceAccountRecord(
            id=row.id,
            name=row.name,
            role=ServiceRole(row.role),
            enabled=row.enabled,
            credential_hash=row.credential_hash,
            grants=tuple(
                Grant(
                    object_type=grant["object_type"],
                    action=WitsmlAction(grant["action"]),
                    uid_well=grant.get("uid_well"),
                )
                for grant in (row.grants or ())
            ),
            well_scope=frozenset(row.well_scope) if row.well_scope is not None else None,
            created_at=row.created_at,
            last_used_at=row.last_used_at,
            rotated_at=row.rotated_at,
            failed_attempts=row.failed_attempts,
            locked_until=row.locked_until,
            can_cascade_delete=row.can_cascade_delete,
            replaced_by_id=row.replaced_by_id,
            replacement_expires_at=row.replacement_expires_at,
            archived_at=row.archived_at,
        )

    @staticmethod
    def _to_admin(row: AdminUserRow) -> AdminUserRecord:
        return AdminUserRecord(
            id=row.id,
            email=row.email,
            display_name=row.display_name,
            role=HumanRole(row.role),
            password_hash=row.password_hash,
            enabled=row.enabled,
            permissions=frozenset(row.permissions or ()),
            must_change_password=row.must_change_password,
            created_at=row.created_at,
            last_login_at=row.last_login_at,
            failed_attempts=row.failed_attempts,
            locked_until=row.locked_until,
            linked_service_account_id=row.linked_service_account_id,
        )


def _mail_job(row: MailOutboxRow) -> MailJob:
    return MailJob(
        id=row.id,
        kind=row.kind,
        recipient=row.recipient,
        subject=row.subject,
        body=row.body,
        status=row.status,
        attempts=row.attempts,
        next_attempt_at=row.next_attempt_at,
        last_error=row.last_error,
        created_at=row.created_at,
        locked_until=row.locked_until,
    )


class SqlAlchemyMailOutbox:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def enqueue(self, job: MailJob) -> None:
        self._session.add(
            MailOutboxRow(
                id=job.id,
                kind=job.kind,
                recipient=job.recipient,
                subject=job.subject,
                body=job.body,
                status=job.status,
                attempts=job.attempts,
                next_attempt_at=job.next_attempt_at,
                created_at=job.created_at,
                locked_until=job.locked_until,
            )
        )
        await self._session.flush()

    async def claim_pending(
        self,
        now: datetime,
        *,
        limit: int,
        lease: timedelta,
        max_attempts: int,
    ) -> list[MailJob]:
        """Reclama envíos pendientes o con arrendamiento vencido y los marca "sending".

        Un envío "sending" cuyo arrendamiento venció (proceso caído o transacción
        perdida) vuelve a tomarse. Si ya agotó sus intentos pasa a "failed" sin
        reenviarse. La reclamación se confirma antes de cualquier envío SMTP.
        """
        stmt = (
            select(MailOutboxRow)
            .where(
                or_(
                    and_(
                        MailOutboxRow.status == "pending",
                        or_(
                            MailOutboxRow.next_attempt_at.is_(None),
                            MailOutboxRow.next_attempt_at <= now,
                        ),
                    ),
                    and_(
                        MailOutboxRow.status == "sending",
                        or_(
                            MailOutboxRow.locked_until.is_(None),
                            MailOutboxRow.locked_until < now,
                        ),
                    ),
                )
            )
            .order_by(MailOutboxRow.created_at)
            .limit(limit)
            .with_for_update(skip_locked=True)
        )
        rows = (await self._session.scalars(stmt)).all()
        claimed: list[MailOutboxRow] = []
        for row in rows:
            if row.status == "sending" and row.attempts >= max_attempts:
                row.status = "failed"
                row.locked_until = None
                row.last_error = "lease_expired"
                continue
            row.status = "sending"
            row.attempts += 1
            row.locked_until = now + lease
            claimed.append(row)
        await self._session.flush()
        return [_mail_job(row) for row in claimed]

    async def mark_sent(self, job_id: str, sent_at: datetime) -> None:
        await self._session.execute(
            update(MailOutboxRow)
            .where(MailOutboxRow.id == job_id)
            .values(status="sent", sent_at=sent_at, last_error=None, locked_until=None)
        )

    async def mark_failed(
        self,
        job_id: str,
        error: str,
        next_attempt_at: datetime,
        max_attempts: int = 5,
        *,
        permanent: bool = False,
    ) -> None:
        row = await self._session.get(MailOutboxRow, job_id)
        if row is None:
            return
        row.last_error = error[:2000]
        row.locked_until = None
        if permanent or row.attempts >= max_attempts:
            row.status = "failed"
        else:
            row.status = "pending"
            row.next_attempt_at = next_attempt_at

    async def get_job(self, job_id: str) -> MailJob | None:
        row = await self._session.get(MailOutboxRow, job_id)
        return None if row is None else _mail_job(row)

    async def list_jobs(
        self,
        *,
        status: str | None,
        kind: str | None,
        before: datetime | None,
        limit: int,
    ) -> list[MailJob]:
        stmt = select(MailOutboxRow)
        if status is not None:
            stmt = stmt.where(MailOutboxRow.status == status)
        if kind is not None:
            stmt = stmt.where(MailOutboxRow.kind == kind)
        if before is not None:
            stmt = stmt.where(MailOutboxRow.created_at < before)
        stmt = stmt.order_by(MailOutboxRow.created_at.desc(), MailOutboxRow.id).limit(limit)
        rows = await self._session.scalars(stmt)
        return [_mail_job(row) for row in rows]

    async def retry_job(self, job_id: str, now: datetime) -> bool:
        # Condicional: un correo que ya está en "sending" o "sent" no se toca.
        result = await self._session.execute(
            update(MailOutboxRow)
            .where(
                MailOutboxRow.id == job_id,
                MailOutboxRow.status.in_(("pending", "failed")),
            )
            .values(status="pending", next_attempt_at=now)
        )
        return result.rowcount == 1

    async def pending_count(self) -> int:
        return int(
            (
                await self._session.scalar(
                    select(func.count())
                    .select_from(MailOutboxRow)
                    .where(MailOutboxRow.status.in_(("pending", "sending")))
                )
            )
            or 0
        )

    async def oldest_pending_at(self) -> datetime | None:
        return await self._session.scalar(
            select(func.min(MailOutboxRow.created_at)).where(
                MailOutboxRow.status.in_(("pending", "sending"))
            )
        )


_AMBIGUOUS_OWNER = (
    "Varias cuentas de servicio tienen un objeto con ese uid; indique la cuenta dueña."
)


def _same_owner(model: Any, owner_id: str | None) -> Any:
    """Condición de dueño; ``None`` significa sin asignar."""
    return model.owner_id.is_(None) if owner_id is None else model.owner_id == owner_id


class SqlAlchemyObjectAssignments:
    """Asigna un objeto y sus descendientes a otra cuenta de servicio (panel, sin alcance)."""

    _MODELS: dict[str, type] = {
        "well": WellRow,
        "wellbore": WellboreRow,
        "log": LogRow,
        "mudLog": MudLogRow,
        "trajectory": TrajectoryRow,
    }

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def assign(
        self,
        object_type: str,
        uid: str,
        uid_well: str | None,
        uid_wellbore: str | None,
        owner_id: str | None,
        *,
        current_owner: str | None = None,
        match_current_owner: bool = False,
    ) -> int:
        """Devuelve cuántos objetos cambiaron de dueño; 0 si no existe el objeto.

        Con ``match_current_owner`` solo se toma el objeto de ``current_owner`` (``None`` =
        sin asignar). Sin él, si varias cuentas tienen ese uid, lanza ``ConflictError``.
        Los descendientes que se mueven son siempre los de la misma cuenta que el objeto.
        """
        model = self._MODELS[object_type]
        stmt = select(model).where(func.lower(model.uid) == uid.lower())
        if object_type in ("wellbore", "log", "mudLog", "trajectory") and uid_well:
            stmt = stmt.where(func.lower(model.uid_well) == uid_well.lower())
        if object_type in ("log", "mudLog", "trajectory") and uid_wellbore:
            stmt = stmt.where(func.lower(model.uid_wellbore) == uid_wellbore.lower())
        if match_current_owner:
            stmt = stmt.where(_same_owner(model, current_owner))
        roots = list((await self._session.scalars(stmt.limit(2))).all())
        if not roots:
            return 0
        if len(roots) > 1:
            raise ConflictError(_AMBIGUOUS_OWNER)
        root = roots[0]

        targets = [root]
        if object_type == "well":
            for child in (WellboreRow, LogRow, MudLogRow, TrajectoryRow):
                targets += list(
                    (
                        await self._session.scalars(
                            select(child).where(
                                func.lower(child.uid_well) == root.uid.lower(),
                                _same_owner(child, root.owner_id),
                            )
                        )
                    ).all()
                )
        elif object_type == "wellbore":
            for child in (LogRow, MudLogRow, TrajectoryRow):
                targets += list(
                    (
                        await self._session.scalars(
                            select(child).where(
                                func.lower(child.uid_well) == (root.uid_well or "").lower(),
                                func.lower(child.uid_wellbore) == root.uid.lower(),
                                _same_owner(child, root.owner_id),
                            )
                        )
                    ).all()
                )

        for target in targets:
            well = target.uid if isinstance(target, WellRow) else target.uid_well
            key = identity_key(
                owner_id,
                OBJECT_TYPES[type(target)],
                target.uid,
                well,
                target.uid_wellbore,
            )
            clash = await self._session.scalar(
                select(type(target).id).where(type(target).identity_key == key)
            )
            if clash is not None:
                raise ConflictError(
                    f"La cuenta destino ya tiene un objeto {object_type} con uid "
                    f"'{target.uid}'."
                )

        for target in targets:
            target.owner_id = owner_id
        await self._session.flush()
        return len(targets)


    async def count_owned(self, owner_id: str) -> int:
        """Cuántos objetos WITSML pertenecen a la cuenta."""
        total = 0
        for model in self._MODELS.values():
            total += await self._session.scalar(
                select(func.count()).select_from(model).where(model.owner_id == owner_id)
            ) or 0
        return total

    async def release_owner(self, owner_id: str) -> int:
        """Deja sin asignar todos los objetos de la cuenta. Devuelve cuántos liberó.

        Lanza ``ConflictError`` si ya existe un objeto sin asignar con la misma identidad:
        hay que reasignar o borrar uno de los dos antes.
        """
        released = 0
        for object_type, model in self._MODELS.items():
            rows = list(
                (await self._session.scalars(select(model).where(model.owner_id == owner_id))).all()
            )
            if not rows:
                continue
            keys = {
                identity_key(
                    None,
                    object_type,
                    row.uid,
                    row.uid if object_type == "well" else row.uid_well,
                    row.uid_wellbore,
                ): row
                for row in rows
            }
            clash = await self._session.scalar(
                select(model.uid).where(model.identity_key.in_(list(keys))).limit(1)
            )
            if clash is not None:
                raise ConflictError(
                    f"Ya existe un {object_type} sin asignar con uid '{clash}'. "
                    "Reasígnelo o bórrelo antes de eliminar la cuenta."
                )
            for row in rows:
                row.owner_id = None
            released += len(rows)
        await self._session.execute(
            update(ChangeLogRow).where(ChangeLogRow.owner_id == owner_id).values(owner_id=None)
        )
        await self._session.flush()
        return released


class SqlAlchemyRepositories:
    """Contenedor de repositorios ligados a una sesión/transacción."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.wells = SqlAlchemyWellRepository(session)
        self.wellbores = SqlAlchemyWellboreRepository(session)
        self.logs = SqlAlchemyLogRepository(session)
        self.mud_logs = SqlAlchemyMudLogRepository(session)
        self.trajectories = SqlAlchemyTrajectoryRepository(session)
        self.change_log = SqlAlchemyChangeLogRepository(session)
        self.audit = SqlAlchemyAuditRepository(session)
        self.config = SqlAlchemyConfigRepository(session)
        self.identities = SqlAlchemyIdentityRepository(session)
        self.mail = SqlAlchemyMailOutbox(session)
        self.assignments = SqlAlchemyObjectAssignments(session)
        self.services = SqlAlchemyServiceControl(session)

    def bind_owner(self, owner_id: str | None) -> None:
        """Limita todas las lecturas y escrituras de objetos a una cuenta de servicio.

        Sin cuenta ligada (``None``) la sesión ve todos los objetos.
        """
        if owner_id is None:
            self.session.info.pop(OWNER_SCOPE_KEY, None)
        else:
            self.session.info[OWNER_SCOPE_KEY] = owner_id

    def bind_unassigned_owner(self) -> None:
        """Limita las lecturas y borrados a objetos sin cuenta dueña (no permite crear)."""
        self.session.info[OWNER_SCOPE_KEY] = UNASSIGNED_SCOPE

    async def ping(self) -> None:
        await self.session.execute(text("SELECT 1"))


def _to_invitation(row: InvitationRow) -> InvitationRecord:
    return InvitationRecord(
        id=row.id,
        email=row.email,
        role=HumanRole(row.role),
        token_hash=row.token_hash,
        expires_at=row.expires_at,
        created_by=row.created_by,
        permissions=frozenset(row.permissions or ()),
        accepted_at=row.accepted_at,
        created_at=row.created_at,
        revoked_at=row.revoked_at,
        linked_service_account_id=row.linked_service_account_id,
    )
