const API_BASE = "/admin-api/v1";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)sentinel_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

/** Texto para errores que el servidor no explica (por ejemplo, un proxy o un fallo interno). */
function fallbackMessage(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return "El servidor no está disponible en este momento. Intente de nuevo en unos segundos.";
  }
  if (status >= 500) {
    return "El servidor tuvo un problema al responder. Intente de nuevo; si continúa, revise el registro de la API administrativa.";
  }
  if (status === 403) return "No tiene permiso para esta acción.";
  if (status === 404) return "No se encontró lo que buscaba.";
  if (status === 429) return "Demasiados intentos seguidos. Espere un momento y vuelva a intentarlo.";
  return `La solicitud no se pudo completar (código ${status}).`;
}

export async function api<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? "GET").toUpperCase();
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.set("x-csrf-token", csrfToken());
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    // Sin respuesta: red caída, servidor apagado o proxy sin destino.
    throw new ApiError(
      "No se pudo contactar al servidor. Revise su conexión o que la API administrativa esté en marcha.",
      0,
      "network",
    );
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const body = (payload ?? {}) as { message?: string; error?: string };
    throw new ApiError(
      body.message ?? fallbackMessage(response.status),
      response.status,
      body.error ?? "error",
    );
  }

  return payload as T;
}

export type LinkedAccountView = {
  name: string;
  role: string;
  enabled: boolean;
  archived: boolean;
  grants: Grant[];
  well_scope: string[] | null;
  last_used_at: string | null;
};

export type Grant = {
  object_type: string;
  action: "read" | "write" | "delete";
  uid_well?: string | null;
};

export type UserView = {
  id: string;
  email: string;
  display_name: string;
  role: string;
  permissions: string[];
  enabled: boolean;
  must_change_password: boolean;
  created_at: string | null;
  last_login_at: string | null;
};

export type SessionView = {
  user: UserView;
  expires_at: string | null;
  /** Solo acceso web vinculado: nombre de la cuenta de servicio cuyos datos se ven. */
  linked_service_account?: string | null;
  /** Solo acceso web vinculado: datos de la cuenta de servicio vinculada. */
  linked_account?: LinkedAccountView | null;
  /** Rol de lector vinculado: aplica la restricción aunque falte la cuenta de servicio. */
  is_linked?: boolean;
  /** Permisos efectivos de la sesión (ver lib/permissions.ts). */
  permissions: string[];
  is_superadmin: boolean;
};

export type WebAccessUserView = {
  id: string;
  email: string;
  display_name: string;
  enabled: boolean;
};

export type WebAccessInvitationView = {
  id: string;
  email: string;
  created_at: string | null;
  expires_at: string;
};

export type WebAccessListView = {
  users: WebAccessUserView[];
  invitations: WebAccessInvitationView[];
};

export type ProfileSessionView = {
  reference: string;
  created_at: string;
  authenticated_at: string;
  expires_at: string;
  current: boolean;
};

export type ServerConfigView = {
  contact_name: string;
  contact_email: string;
  contact_phone: string;
  description: string;
  product_name: string;
  vendor: string;
  version: string;
  schema_version: string;
  api_version: string;
  setup_completed: boolean;
  max_data_nodes: number;
  max_data_points: number;
  growing_timeout_seconds: number;
  change_detection_seconds: number;
  max_request_latest_values: number;
  cascaded_delete: boolean;
  support_uom_conversion: boolean;
  mail_from: string;
  mail_max_attempts: number;
  mail_backoff_base_seconds: number;
  updated_at: string | null;
  updated_by: string | null;
};

export type ServiceStatusView = {
  name: string;
  state: string;
  pid: number | null;
  in_flight: number;
  started_at: string | null;
  heartbeat_at: string | null;
  stale: boolean;
  requested_generation: number;
  requested_at: string | null;
  requested_by: string | null;
  last_error: string | null;
  resources?: ServiceResourcesView | null;
};

/** Consumo medido por el propio proceso en su último heartbeat. */
export type ServiceResourcesView = {
  available: boolean;
  supervised: boolean;
  cpu_percent: number | null;
  rss_bytes: number | null;
  threads: number | null;
  handles: number | null;
  hostname: string | null;
  /** [época unix en segundos, cpu %, memoria en bytes] */
  history: [number, number, number][];
};

export type HostResourcesView = {
  hostname: string;
  cpu_percent: number;
  cpu_count: number;
  memory_total: number;
  memory_used: number;
  disk_path: string;
  disk_total: number;
  disk_used: number;
  sampled_at: string | null;
  services: string[];
};

export type DatabaseResourcesView = {
  size_bytes: number;
  connections: number;
  max_connections: number;
  sampled_at: string;
};

export type ServerResourcesView = {
  services: ServiceStatusView[];
  hosts: HostResourcesView[];
  database: DatabaseResourcesView | null;
};

export type MailOutboxView = {
  id: string;
  kind: string;
  recipient: string;
  subject: string;
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string | null;
};

export type MailOutboxPage = { items: MailOutboxView[]; next_cursor: string | null };

export type ServiceAccountView = {
  id: string;
  name: string;
  role: string;
  enabled: boolean;
  grants: Grant[];
  well_scope: string[] | null;
  created_at: string | null;
  last_used_at: string | null;
  rotated_at: string | null;
  can_cascade_delete: boolean;
  replaced_by_id: string | null;
  replacement_expires_at: string | null;
  archived_at?: string | null;
  purge_at?: string | null;
};

export type CredentialView = { secret: string | null; message: string };

export type InvitationSummaryView = {
  id: string;
  email: string;
  role: string;
  created_by: string;
  created_at: string | null;
  expires_at: string;
};

export type InvitationView = {
  id: string;
  email: string;
  role: string;
  expires_at: string;
  token: string | null;
};

export type ObjectView = {
  object_type: string;
  uid: string;
  uid_well: string | null;
  uid_wellbore: string | null;
  name: string | null;
  created_at: string;
  changed_at: string;
  growing: boolean;
  /** Cuenta de servicio dueña; null = sin asignar (ninguna cuenta lo ve por WMLS). */
  owner_id: string | null;
};

export type ObjectRefView = { uid: string; name: string | null };

export type CurveView = {
  mnemonic: string;
  unit: string | null;
  is_index: boolean;
  description: string | null;
};

/** Detalle completo de un objeto: padres, dependientes, datos técnicos y curvas. */
export type ObjectOverviewView = {
  object: ObjectView;
  well: ObjectRefView | null;
  wellbore: ObjectRefView | null;
  children: ObjectView[];
  children_truncated: boolean;
  facts: Record<string, string>;
  editable: Record<string, string>;
  curves: CurveView[];
};

export type ObjectOwnerView = { id: string; name: string; enabled: boolean };

export type AuditEventView = {
  id: number;
  occurred_at: string;
  actor_id: string | null;
  actor_name: string;
  channel: string;
  action: string;
  object_type: string | null;
  object_uid: string | null;
  result: string;
  correlation_id: string;
  duration_ms: number | null;
  details: Record<string, unknown>;
};

export type AuditPage = { items: AuditEventView[]; next_cursor: number | null };

export type AuditActorView = {
  actor_name: string;
  channels: string[];
  events: number;
  last_event_at: string;
};

export type AuditActionView = { action: string; events: number };

export type RoleView = { name: string; permissions: string[] };
export type PermissionView = { name: string };
export type AccessView = {
  identity: string;
  kind: string;
  role: string;
  permissions: string[];
  grants: Grant[];
  /** Vista resumida: `identity` de una persona es su nombre, no su correo. */
  summary?: boolean;
};

export type DependencyHealth = {
  status: string;
  dependencies: Record<string, Record<string, unknown>>;
};

export type HealthView = { status: string };
export type MessageView = { message: string };

export type SetupStatus = { setup_completed: boolean };
export type ServiceAccountDeletionImpact = { name: string; owned_objects: number; linked_users: string[] };
export type ServiceAccountDeleted = { name: string; released_objects: number };
export type SetupMailCheck = { ready: boolean; message: string | null };
