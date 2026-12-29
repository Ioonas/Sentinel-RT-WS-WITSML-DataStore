import { Link, usePathname, useRouter } from "@/components/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type SessionView } from "@/lib/api";
import { can } from "@/lib/permissions";
import { useSession } from "@/components/SessionGate";
import { roleLabel } from "@/lib/labels";
import { useSearchParams } from "react-router";
import { Alert, Button } from "./ui";
import styles from "./Shell.module.css";

type NavItem = { href: string; label: string; permission?: string };
type NavGroup = { label: string; items: NavItem[] };

// Cada sección exige el permiso que el backend exige para leerla. "Resumen",
// "Configuración" y "Mi cuenta" no piden ninguno: sus widgets se filtran por permiso.
// Se agrupan por tarea: lo que se consulta a diario, quién tiene acceso y el servidor.
const NAV_GROUPS: NavGroup[] = [
  {
    label: "Operación",
    items: [
      { href: "/admin/overview", label: "Resumen" },
      { href: "/admin/objects", label: "Objetos WITSML", permission: "admin.objects.read" },
      { href: "/admin/audit", label: "Auditoría", permission: "admin.audit.read" },
    ],
  },
  {
    label: "Acceso",
    items: [
      { href: "/admin/service-accounts", label: "Cuentas de servicio", permission: "admin.identities.write" },
      { href: "/admin/admin-users", label: "Usuarios", permission: "admin.identities.write" },
      { href: "/admin/access", label: "Roles y acceso", permission: "admin.roles.read" },
    ],
  },
  {
    label: "Servidor",
    items: [{ href: "/admin/server-configuration", label: "Configuración" }],
  },
];

const PROFILE: NavItem = { href: "/admin/profile", label: "Mi cuenta" };
const NAV: NavItem[] = [...NAV_GROUPS.flatMap((group) => group.items), PROFILE];

/** Secciones que ve una persona con acceso web vinculado: solo lectura de objetos. */
const LINKED_NAV_HREFS = new Set(["/admin/objects", "/admin/profile"]);

function isLinked(session: SessionView): boolean {
  return Boolean(session.is_linked || session.linked_service_account);
}

function isAllowed(session: SessionView, item: NavItem): boolean {
  return (
    (!isLinked(session) || LINKED_NAV_HREFS.has(item.href)) &&
    (item.permission === undefined || can(session, item.permission))
  );
}

function allowedNav(session: SessionView | null | undefined): NavItem[] {
  if (!session) return [];
  return NAV.filter((item) => isAllowed(session, item));
}

function allowedGroups(session: SessionView | null | undefined): NavGroup[] {
  if (!session) return [];
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => isAllowed(session, item)),
  })).filter((group) => group.items.length > 0);
}

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Aviso en la página de destino cuando Shell redirige desde una sección sin permiso. */
export function DeniedNotice() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const section = NAV.find((item) => item.href === `/admin/${params.get("denied")}`);
  // Quien sí puede abrir la sección no ve el aviso, aunque escriba el parámetro.
  if (!session || !section || isAllowed(session, section)) return null;

  function dismiss() {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("denied");
        return next;
      },
      { replace: true },
    );
  }

  return (
    <Alert tone="warn">
      No tiene permiso para ver {section.label}.{" "}
      <Button variant="ghost" size="sm" onClick={dismiss}>
        Cerrar aviso
      </Button>
    </Alert>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const session = useSession();
  const items = allowedNav(session);
  const groups = allowedGroups(session);
  const user = session?.user;
  const profileActive = isActive(pathname, PROFILE.href);
  const allowedHrefs = new Set(items.map((item) => item.href));
  // En pantallas angostas el menú se pliega tras un botón; al navegar se vuelve a cerrar.
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [pathname]);

  useEffect(() => {
    // Una ruta que la sesión no puede ver (incluida una escrita a mano en la URL) se lleva
    // a la primera sección permitida. El backend también rechaza la petición.
    if (!session) return;
    const isSection = NAV.some((item) => item.href === pathname);
    if (isSection && !allowedHrefs.has(pathname)) {
      const target = items[0]?.href ?? "/admin/profile";
      // La página de destino explica por qué no se abrió la sección: a quien tiene acceso vinculado,
      // cualquiera salvo Resumen (es la página de entrada, no la pidió); al resto, solo Usuarios.
      const explain = isLinked(session)
        ? pathname !== "/admin/overview"
        : pathname === "/admin/admin-users" && target === "/admin/overview";
      router.replace(explain ? `${target}?denied=${pathname.slice("/admin/".length)}` : target);
    }
  }, [session, pathname, router]);

  async function logout() {
    try {
      await api("/auth/sessions", { method: "DELETE" });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    } finally {
      router.push("/admin/login");
      router.refresh();
    }
  }

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar} data-open={menuOpen || undefined}>
        <div className={styles.top}>
          <Link href="/admin/overview" className={styles.brand}>
            <span className={styles.mark} aria-hidden="true" />
            <span>
              <strong>Sentinel</strong>
              <small>RT&amp;WS WITSML DataStore</small>
            </span>
          </Link>
          <button
            type="button"
            className={styles.menuButton}
            aria-expanded={menuOpen}
            aria-controls="admin-nav"
            onClick={() => setMenuOpen((value) => !value)}
          >
            {menuOpen ? "Cerrar menú" : "Menú"}
          </button>
        </div>
        <nav id="admin-nav" aria-label="Administración" className={styles.nav}>
          {groups.map((group) => (
            <div key={group.label} className={styles.navGroup}>
              {/* Con un solo grupo visible (acceso vinculado) el título no aporta nada. */}
              {groups.length > 1 ? <span className={styles.navGroupLabel}>{group.label}</span> : null}
              {group.items.map((item) => {
                const active = isActive(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={[styles.navItem, active ? styles.active : ""].join(" ")}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className={styles.footer}>
          {user ? (
            <Link
              href={PROFILE.href}
              aria-current={profileActive ? "page" : undefined}
              className={[styles.account, profileActive ? styles.accountActive : ""].join(" ")}
              title="Mi cuenta: datos, contraseña y sesiones"
            >
              <span className={styles.avatar} aria-hidden="true">
                {initials(user.display_name || user.email)}
              </span>
              <span className={styles.accountText}>
                <strong>{user.display_name || user.email}</strong>
                <small>{session?.linked_service_account ? `Lector de ${session.linked_service_account}` : roleLabel(user.role)}</small>
              </span>
            </Link>
          ) : null}
          <div className={styles.footerRow}>
            <Button variant="ghost" size="sm" onClick={logout}>
              Cerrar sesión
            </Button>
            <span className={styles.version}>v1.0.3</span>
          </div>
        </div>
      </aside>
      <main className={styles.main}>{children}</main>
    </div>
  );
}

/** Iniciales para el distintivo de la cuenta: "Valdemar Martínez" → "VM". */
function initials(name: string): string {
  const words = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}
