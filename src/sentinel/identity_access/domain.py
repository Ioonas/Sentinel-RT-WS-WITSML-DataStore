"""Identidades, roles y permisos.

Reglas del spec (§5): se deniega por defecto, la autorización se valida en cada
operación y el alcance por pozo (``uidWell``) es opcional. Los roles humanos y
las cuentas de servicio son independientes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum


class PrincipalKind(StrEnum):
    HUMAN = "human"
    SERVICE = "service"
    SYSTEM = "system"


class WitsmlAction(StrEnum):
    READ = "read"
    WRITE = "write"
    DELETE = "delete"


class AdminPermission(StrEnum):
    CONFIG_WRITE = "admin.config.write"
    IDENTITY_WRITE = "admin.identities.write"
    AUDIT_READ = "admin.audit.read"
    OBJECTS_READ = "admin.objects.read"
    OBJECTS_WRITE = "admin.objects.write"
    OBJECTS_DELETE = "admin.objects.delete"
    # Edición de campos de pozos y pozos laterales dentro del alcance de la cuenta vinculada.
    OBJECTS_EDIT_SCOPED = "admin.objects.edit_scoped"
    # Alta de pozos y pozos laterales por la cuenta vinculada; el dueño es su cuenta.
    OBJECTS_CREATE_SCOPED = "admin.objects.create_scoped"
    OBJECTS_DELETE_SCOPED = "admin.objects.delete_scoped"
    HEALTH_READ = "admin.health.read"
    ROLES_READ = "admin.roles.read"
    INVITATIONS_RESEND = "admin.invitations.resend"


class HumanRole(StrEnum):
    SUPERADMIN = "superadministrador"
    ADMIN = "administrador"
    AUDITOR = "auditor"
    OPERATOR = "operador"
    SECURITY_ADMIN = "administrador_seguridad"
    # No se invita directamente: solo se asigna al vincular una cuenta de servicio.
    LINKED_READER = "lector_vinculado"


class ServiceRole(StrEnum):
    READER = "reader"
    WRITER = "writer"


ALL_ADMIN_PERMISSIONS: frozenset[str] = frozenset(p.value for p in AdminPermission)

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    HumanRole.SUPERADMIN.value: ALL_ADMIN_PERMISSIONS,
    HumanRole.AUDITOR.value: frozenset(
        {
            AdminPermission.AUDIT_READ.value,
            AdminPermission.OBJECTS_READ.value,
            AdminPermission.ROLES_READ.value,
        }
    ),
    HumanRole.OPERATOR.value: frozenset(
        {
            AdminPermission.OBJECTS_READ.value,
            AdminPermission.HEALTH_READ.value,
            AdminPermission.ROLES_READ.value,
        }
    ),
    HumanRole.SECURITY_ADMIN.value: frozenset(
        {
            AdminPermission.IDENTITY_WRITE.value,
            AdminPermission.ROLES_READ.value,
            AdminPermission.AUDIT_READ.value,
            AdminPermission.HEALTH_READ.value,
            AdminPermission.INVITATIONS_RESEND.value,
        }
    ),
    # El rol administrador solo recibe los permisos que un superadministrador le
    # delegue explícitamente (columna permissions del usuario).
    HumanRole.ADMIN.value: frozenset(),
    # Persona vinculada a una cuenta de servicio: solo lee objetos, y solo los del alcance
    # de esa cuenta (ver AdminUserRecord / IdentityService.human_principal).
    HumanRole.LINKED_READER.value: frozenset(
        {
            AdminPermission.OBJECTS_READ.value,
            AdminPermission.OBJECTS_EDIT_SCOPED.value,
            AdminPermission.OBJECTS_CREATE_SCOPED.value,
            AdminPermission.OBJECTS_DELETE_SCOPED.value,
        }
    ),
}

SUPPORTED_WITSML_OBJECTS: tuple[str, ...] = (
    "well",
    "wellbore",
    "log",
    "mudLog",
    "trajectory",
)


def _uid_key(value: str) -> str:
    """Clave de comparación de uids.

    El repositorio busca uids sin distinguir mayúsculas; el alcance y los grants
    deben comparar igual, o un pozo recién creado queda fuera de su propia cuenta.
    """
    return value.lower()


@dataclass(frozen=True)
class Grant:
    """Permiso WMLS por objeto y acción, opcionalmente acotado a un pozo."""

    object_type: str
    action: WitsmlAction
    uid_well: str | None = None

    def allows(self, action: WitsmlAction, object_type: str, uid_well: str | None) -> bool:
        if self.action != action:
            return False
        if self.object_type not in ("*", object_type):
            return False
        if self.uid_well is None:
            return True
        return uid_well is not None and _uid_key(self.uid_well) == _uid_key(uid_well)

    def to_dict(self) -> dict[str, str | None]:
        return {
            "object_type": self.object_type,
            "action": self.action.value,
            "uid_well": self.uid_well,
        }


@dataclass(frozen=True)
class Principal:
    """Identidad autenticada que ejecuta una operación."""

    id: str
    name: str
    kind: PrincipalKind
    role: str
    permissions: frozenset[str] = field(default_factory=frozenset)
    grants: tuple[Grant, ...] = ()
    well_scope: frozenset[str] | None = None
    # Solo cuentas de servicio con este indicador pueden borrar en cascada (WMLS -414 si no).
    can_cascade_delete: bool = False
    # Cuenta de servicio dueña de lo que crea (o cuenta vinculada, para lectura).
    owner_id: str | None = None

    @property
    def is_superadmin(self) -> bool:
        return self.kind == PrincipalKind.HUMAN and self.role == HumanRole.SUPERADMIN.value

    @property
    def is_system(self) -> bool:
        return self.kind == PrincipalKind.SYSTEM

    def has(self, permission: AdminPermission | str) -> bool:
        if self.is_superadmin:
            return True
        value = permission.value if isinstance(permission, AdminPermission) else permission
        return value in self.permissions

    def allows_witsml(self, action: WitsmlAction, object_type: str, uid_well: str | None) -> bool:
        if self.is_superadmin or self.is_system:
            return True
        if uid_well is None:
            # Consulta global: basta con tener la acción para el tipo; el
            # repositorio aplica el alcance por pozo al filtrar.
            return self.has_grant(action, object_type)
        if self.well_scope is not None and _uid_key(uid_well) not in {
            _uid_key(well) for well in self.well_scope
        }:
            return False
        return any(grant.allows(action, object_type, uid_well) for grant in self.grants)

    def witsml_denial(
        self, action: WitsmlAction, object_type: str, uid_well: str | None
    ) -> str | None:
        """Motivo por el que ``allows_witsml`` niega la acción, o ``None`` si la permite.

        ``"scope"``: el pozo está fuera del alcance de la cuenta.
        ``"grant"``: la cuenta no tiene la acción para ese tipo de objeto (o para
        ese pozo, si el permiso está limitado a pozos concretos).
        """
        if self.allows_witsml(action, object_type, uid_well):
            return None
        if (
            uid_well is not None
            and self.well_scope is not None
            and _uid_key(uid_well) not in {_uid_key(well) for well in self.well_scope}
        ):
            return "scope"
        return "grant"

    def has_grant(self, action: WitsmlAction, object_type: str) -> bool:
        if self.is_superadmin or self.is_system:
            return True
        return any(
            grant.action == action and grant.object_type in ("*", object_type)
            for grant in self.grants
        )

    def allows_create_well(self) -> bool:
        """Crear un pozo nuevo requiere escritura global sobre pozos, no acotada.

        El pozo aún no existe, así que no puede estar dentro del alcance de la cuenta;
        por eso no se usa ``allows_witsml`` para esta comprobación.
        """
        if self.is_superadmin or self.is_system:
            return True
        return any(
            grant.action == WitsmlAction.WRITE
            and grant.object_type in ("*", "well")
            and grant.uid_well is None
            for grant in self.grants
        )

    @property
    def readable_wells(self) -> frozenset[str] | None:
        """Pozos que el actor puede leer; ``None`` significa sin restricción."""
        if self.is_superadmin or self.is_system:
            return None
        if self.well_scope is not None:
            # Se devuelve la escritura del alcance; la comparación ignora mayúsculas.
            scope = {_uid_key(well): well for well in self.well_scope}
            scoped = {
                _uid_key(grant.uid_well) for grant in self.grants if grant.uid_well is not None
            }
            keys = scoped & scope.keys() if scoped else scope.keys()
            return frozenset(scope[key] for key in keys)
        if any(grant.uid_well is None for grant in self.grants):
            return None
        scoped = {grant.uid_well for grant in self.grants if grant.uid_well is not None}
        return frozenset(scoped) if scoped else None


def permissions_for_role(role: str, delegated: list[str] | None = None) -> frozenset[str]:
    if role == HumanRole.ADMIN.value:
        return frozenset(delegated or ())
    return ROLE_PERMISSIONS.get(role, frozenset())
