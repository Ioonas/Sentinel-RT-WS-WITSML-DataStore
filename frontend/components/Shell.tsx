import { Link, usePathname, useRouter } from "@/components/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type SessionView } from "@/lib/api";
import { can } from "@/lib/permissions";
import { useSession } from "@/components/SessionGate";
import { Button } from "./ui";
import styles from "./Shell.module.css";

type NavItem = { href: string; label: string; permission?: string };

// Cada sección exige el permiso que el backend exige para leerla. "Resumen",
// "Configuración" y "Mi cuenta" no piden ninguno: sus widgets se filtran por permiso.
const NAV: NavItem[] = [
  { href: "/admin/overview", label: "Resumen" },
  { href: "/admin/server-configuration", label: "Configuración" },
  { href: "/admin/service-accounts", label: "Cuentas de servicio", permission: "admin.identities.write" },
  { href: "/admin/admin-users", label: "Usuarios", permission: "admin.identities.write" },
  { href: "/admin/access", label: "Roles y acceso", permission: "admin.roles.read" },
  { href: "/admin/objects", label: "Objetos WITSML", permission: "admin.objects.read" },
  { href: "/admin/audit", label: "Auditoría", permission: "admin.audit.read" },
  { href: "/admin/profile", label: "Mi cuenta" },
];

/** Secciones que ve una persona con acceso web vinculado: solo lectura de objetos. */
const LINKED_NAV_HREFS = new Set(["/admin/objects", "/admin/profile"]);

function allowedNav(session: SessionView | null | undefined): NavItem[] {
  if (!session) return [];
  const linked = Boolean(session.is_linked || session.linked_service_account);
  return NAV.filter(
    (item) =>
      (!linked || LINKED_NAV_HREFS.has(item.href)) &&
      (item.permission === undefined || can(session, item.permission)),
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const session = useSession();
  const items = allowedNav(session);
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
      router.replace(items[0]?.href ?? "/admin/profile");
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
          {items.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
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
        </nav>
        <div className={styles.footer}>
          <span className={styles.version}>v1.0.3 · WITSML 1.4.1.1</span>
          <Button variant="ghost" size="sm" onClick={logout}>
            Cerrar sesión
          </Button>
        </div>
      </aside>
      <main className={styles.main}>{children}</main>
    </div>
  );
}
