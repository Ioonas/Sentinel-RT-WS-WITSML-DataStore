import type { RoleView, SessionView } from "./api";

/**
 * Nombres sencillos y descripciones de los permisos administrativos.
 * Las vistas muestran estos textos; el nombre técnico solo se usa internamente.
 */
export type PermissionInfo = { label: string; description: string };

const PERMISSION_INFO: Record<string, PermissionInfo> = {
  "admin.config.write": {
    label: "Cambiar configuración",
    description: "Modificar los datos de contacto y la configuración general del servidor.",
  },
  "admin.identities.write": {
    label: "Gestionar usuarios y cuentas de servicio",
    description:
      "Invitar, editar, deshabilitar y revisar usuarios; crear, rotar, archivar y cerrar sesiones de cuentas de servicio.",
  },
  "admin.invitations.resend": {
    label: "Reenviar invitaciones",
    description: "Enviar un enlace nuevo de una invitación pendiente; el anterior deja de servir.",
  },
  "admin.audit.read": {
    label: "Ver auditoría",
    description: "Consultar el registro de acciones de usuarios y cuentas de servicio.",
  },
  "admin.objects.read": {
    label: "Ver pozos y datos cargados",
    description: "Consultar el inventario de pozos, sondeos, registros y trayectorias.",
  },
  "admin.objects.write": {
    label: "Crear pozos y sondeos",
    description: "Dar de alta pozos y pozos laterales directamente en el almacén.",
  },
  "admin.objects.delete": {
    label: "Borrar objetos",
    description: "Eliminar pozos, sondeos, registros o trayectorias. Pide motivo y confirmación.",
  },
  "admin.objects.edit_scoped": {
    label: "Editar pozos de su cuenta",
    description: "Cambiar datos de pozos y pozos laterales dentro del alcance de la cuenta vinculada. Pide motivo; los datos sensibles piden reautenticación.",
  },
  "admin.objects.create_scoped": {
    label: "Dar de alta pozos de su cuenta",
    description: "Crear pozos y pozos laterales a nombre de la cuenta vinculada, que queda como dueña.",
  },
  "admin.objects.delete_scoped": {
    label: "Eliminar objetos de su cuenta",
    description: "Borrar pozos y objetos dentro del alcance de la cuenta vinculada. Pide reautenticación, motivo y escribir el uid. No se pueden restaurar.",
  },
  "admin.health.read": {
    label: "Ver estado del servicio",
    description: "Consultar si la base de datos, el correo y las demás dependencias funcionan.",
  },
  "admin.roles.read": {
    label: "Ver roles y permisos",
    description: "Consultar qué puede hacer cada rol y qué permisos existen.",
  },
};

export function permissionInfo(name: string): PermissionInfo {
  return PERMISSION_INFO[name] ?? { label: name, description: "Permiso sin descripción." };
}

export function permissionLabel(name: string): string {
  return permissionInfo(name).label;
}

/**
 * Permiso efectivo de la sesión. El superadministrador lo tiene todo; el resto, solo
 * los permisos que le otorga su rol o su delegación. El backend siempre valida; esto
 * solo decide qué se muestra.
 */
export function can(session: SessionView | null | undefined, permission: string): boolean {
  if (!session) return false;
  return session.is_superadmin || session.permissions.includes(permission);
}

/**
 * Un rol solo se asigna (o su invitación se reenvía) si se tienen todos sus permisos. Si la
 * lista de roles no está disponible se ofrece igual y el servidor decide.
 */
export function canAssignRole(
  session: SessionView | null | undefined,
  roles: RoleView[] | null | undefined,
  role: string,
): boolean {
  const needed = roles?.find((item) => item.name === role)?.permissions ?? [];
  return needed.every((permission) => can(session, permission));
}
