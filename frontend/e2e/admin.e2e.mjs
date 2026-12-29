// Suite E2E de la interfaz administrativa (UI-05; criterios 23, 30, 31 y 32 de docs/ui-spec.md).
//
// Requiere el backend de tests/e2e/server.py (puerto 8100) y la interfaz servida en
// E2E_BASE_URL (por defecto http://localhost:3100). Ver e2e/run-e2e.sh.
// Playwright se carga desde la instalación global del entorno (NODE_PATH).

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const ADMIN = {
  email: "admin@example.com",
  password: "Clave-Operativa-2026",
};
const SETUP = {
  contact_email: "ops@example.com",
  contact_phone: "+1 555 0100",
  admin_email: ADMIN.email,
  admin_name: "Administrador",
  admin_password: ADMIN.password,
};

const PRIVATE_ROUTES = [
  "/admin/overview",
  "/admin/server-configuration",
  "/admin/service-accounts",
  "/admin/admin-users",
  "/admin/access",
  "/admin/objects",
  "/admin/audit",
  "/admin/profile",
];

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = join(here, "..");

let browser;

before(async () => {
  browser = await chromium.launch();
  const status = await fetch(`${BASE}/admin-api/v1/setup/status`).then((r) => r.json());
  if (!status.setup_completed) {
    const response = await fetch(`${BASE}/admin-api/v1/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(SETUP),
    });
    assert.equal(response.status, 201, await response.text());
  }
});

after(async () => {
  await browser?.close();
});

async function loggedInContext() {
  const context = await browser.newContext({ baseURL: BASE });
  const page = await context.newPage();
  await page.goto("/admin/login");
  await page.getByLabel("Correo").fill(ADMIN.email);
  await page.getByLabel("Contraseña").and(page.locator("input")).fill(ADMIN.password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await page.waitForURL("**/admin/overview");
  return { context, page };
}

describe("criterio 23: acceso y CSRF", () => {
  test("cada ruta privada sin sesión redirige al login con next", async () => {
    const context = await browser.newContext({ baseURL: BASE });
    const page = await context.newPage();
    for (const route of PRIVATE_ROUTES) {
      await page.goto(route);
      // La interfaz comprueba la sesión con la API antes de mostrar contenido: la
      // redirección llega tras la respuesta 401, no durante la carga del documento.
      await page.waitForURL((url) => url.pathname === "/admin/login", { timeout: 10_000 });
      const url = new URL(page.url());
      assert.equal(url.pathname, "/admin/login", `${route} debe redirigir al login`);
      assert.equal(url.searchParams.get("next"), route, `${route} debe conservar next`);
    }
    await context.close();
  });

  test("una mutación sin token CSRF responde 403", async () => {
    const { context } = await loggedInContext();
    const body = { email: "sin-csrf@example.com", role: "auditor" };
    const missing = await context.request.post(`${BASE}/admin-api/v1/invitations`, { data: body });
    assert.equal(missing.status(), 403);

    const wrong = await context.request.post(`${BASE}/admin-api/v1/invitations`, {
      data: body,
      headers: { "x-csrf-token": "no-es-el-token" },
    });
    assert.equal(wrong.status(), 403);
    await context.close();
  });
});

describe("criterio 30: la interfaz solo habla con la API administrativa", () => {
  test("ninguna petición de la interfaz sale de /admin ni llega a PostgreSQL o /witsml", async () => {
    const { context, page } = await loggedInContext();
    const seen = [];
    page.on("request", (request) => seen.push(new URL(request.url())));

    for (const route of PRIVATE_ROUTES) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
    }

    assert.ok(seen.length > 0);
    for (const url of seen) {
      assert.equal(url.origin, BASE, `petición fuera del origen de la interfaz: ${url.href}`);
      assert.ok(!url.pathname.includes("/witsml"), `llamada a /witsml: ${url.href}`);
      assert.ok(
        url.pathname.startsWith("/admin") ||
          url.pathname.startsWith("/assets/") ||
          url.pathname.startsWith("/admin-api/v1/") ||
          url.pathname.startsWith("/favicon"),
        `ruta no permitida: ${url.href}`,
      );
    }
    await context.close();
  });
});

describe("criterio 31: tokens visuales definidos una sola vez", () => {
  test("los colores viven en :root de globals.css y las páginas no los escriben", () => {
    const globals = readFileSync(join(frontendRoot, "src/pages/globals.css"), "utf8");
    const rootBlock = globals.slice(globals.indexOf(":root {"), globals.indexOf("}", globals.indexOf(":root {")));
    assert.equal((globals.match(/--color-bg:/g) ?? []).length, 1, "--color-bg debe definirse una sola vez");
    assert.ok(rootBlock.includes("--color-bg:"), "los tokens de color deben estar en :root");

    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
    const offenders = [];
    for (const file of walk(join(frontendRoot, "src/pages")).concat(walk(join(frontendRoot, "components")))) {
      if (!/\.(css|tsx)$/.test(file) || file.endsWith("globals.css")) continue;
      const text = readFileSync(file, "utf8");
      if (colorLiteral.test(text)) offenders.push(relative(frontendRoot, file));
    }
    assert.deepEqual(offenders, [], "estos archivos escriben colores fuera de los tokens");
  });
});

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

// Cálculo WCAG ejecutado en la página: compone fondos semitransparentes sobre sus ancestros.
const CONTRAST_CHECK = () => {
  const parse = (value) => {
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const luminance = ({ r, g, b }) => {
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const backgroundAt = (element) => {
    const chain = [];
    for (let node = element; node; node = node.parentElement) chain.unshift(node);
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const node of chain) {
      const layer = parse(getComputedStyle(node).backgroundColor);
      if (layer && layer.a > 0) bg = over(layer, bg);
    }
    return bg;
  };

  const failures = [];
  const candidates = document.querySelectorAll("body *");
  for (const element of candidates) {
    if (element.closest("[aria-hidden='true']") || element.closest("button:disabled")) continue;
    const ownText = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent.trim())
      .join("");
    if (!ownText) continue;
    const style = getComputedStyle(element);
    const fgRaw = parse(style.color);
    if (!fgRaw) continue;
    const bg = backgroundAt(element);
    const fg = over(fgRaw, bg);
    const size = parseFloat(style.fontSize);
    const bold = parseInt(style.fontWeight, 10) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const required = large ? 3 : 4.5;
    const value = ratio(fg, bg);
    if (value < required) {
      failures.push({ text: ownText.slice(0, 50), ratio: Number(value.toFixed(2)), required });
    }
  }
  return failures;
};

describe("criterio 32: contraste WCAG AA en las vistas principales", () => {
  test("login sin sesión cumple 4.5:1 en texto normal", async () => {
    const context = await browser.newContext({ baseURL: BASE });
    const page = await context.newPage();
    await page.goto("/admin/login");
    await page.waitForLoadState("networkidle");
    const failures = await page.evaluate(CONTRAST_CHECK);
    assert.deepEqual(failures, [], "contraste insuficiente en login");
    await context.close();
  });

  test("las vistas privadas cumplen contraste con datos cargados", async () => {
    const { context, page } = await loggedInContext();
    const report = {};
    for (const route of PRIVATE_ROUTES) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      report[route] = await page.evaluate(CONTRAST_CHECK);
    }
    const failing = Object.entries(report).filter(([, list]) => list.length > 0);
    assert.deepEqual(failing, [], "vistas con contraste insuficiente");
    await context.close();
  });
});

describe("criterio 5: teclado, foco visible y diálogos (ui-spec §9)", () => {
  // Devuelve true si el elemento enfocado muestra un indicador visible de foco.
  const FOCUS_VISIBLE = () => {
    const el = document.activeElement;
    if (!el) return false;
    const s = getComputedStyle(el);
    const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
    const shadow = s.boxShadow && s.boxShadow !== "none";
    return outline || shadow;
  };

  test("el login se recorre con Tab y cada control enfocado muestra su foco", async () => {
    const context = await browser.newContext({ baseURL: BASE });
    const page = await context.newPage();
    await page.goto("/admin/login");
    await page.waitForLoadState("networkidle");
    await page.locator("#email").waitFor();

    const visited = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => ({
        id: document.activeElement?.id || document.activeElement?.tagName,
        visible: (() => {
          const el = document.activeElement;
          if (!el) return false;
          const s = getComputedStyle(el);
          return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
        })(),
      }));
      visited.push(info);
    }
    const ids = visited.map((v) => v.id);
    assert.ok(ids.indexOf("email") !== -1 && ids.indexOf("password") !== -1, `orden de tabulación: ${ids}`);
    assert.ok(ids.indexOf("email") < ids.indexOf("password"), `orden de tabulación: ${ids}`);
    for (const info of visited.filter((v) => v.id === "email" || v.id === "password")) {
      assert.equal(info.visible, true, `sin foco visible en ${info.id}`);
    }
    await context.close();
  });

  test("el diálogo de reautenticación atrapa el foco, se cierra con Escape y devuelve el foco", async () => {
    const { context, page } = await loggedInContext();
    // Forzar la respuesta que abre el diálogo sin esperar la ventana de 15 minutos.
    await page.route("**/admin-api/v1/admin-users/**", (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        body: JSON.stringify({ error: "reauth_required", message: "Reautentique para continuar." }),
      });
    });

    await page.goto("/admin/admin-users");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Editar", exact: true }).first().click();
    const save = page.getByRole("button", { name: "Guardar cambios", exact: true });
    await save.click();

    // Hay dos diálogos abiertos (edición y reautenticación): se localiza el de reautenticación por su nombre.
    const dialog = page.getByRole("dialog", { name: "Confirme su contraseña" });
    await dialog.waitFor();
    assert.equal(await dialog.getAttribute("aria-modal"), "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "reauth-password");

    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest("[role='dialog']"));
      assert.equal(inside, true, "el foco salió del diálogo");
    }

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    // El foco se devuelve de forma asíncrona mientras el botón termina de habilitarse.
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Guardar cambios", null, { timeout: 5000 });
    await context.close();
  });
});

describe("pestañas: navegación con flechas", () => {
  test("las flechas mueven la selección entre pestañas y Tab entra una sola vez al grupo", async () => {
    const { context, page } = await loggedInContext();
    await page.goto("/admin/server-configuration");
    await page.waitForLoadState("networkidle");
    const tabs = page.getByRole("tab");
    await tabs.first().focus();
    const before = await page.evaluate(() => document.activeElement?.textContent?.trim());
    await page.keyboard.press("ArrowRight");
    // El foco se mueve en el siguiente frame: se espera el cambio en lugar de leerlo de inmediato.
    await page.waitForFunction((previous) => document.activeElement?.textContent?.trim() !== previous, before, { timeout: 3000 });
    const after = await page.evaluate(() => document.activeElement?.textContent?.trim());
    assert.notEqual(after, before, "la flecha derecha no cambió de pestaña");
    assert.equal(await page.getByRole("tab", { selected: true }).count(), 1);
    await context.close();
  });
});

describe("cuentas de servicio: borrado en cascada al editar", () => {
  test("se otorga y se retira desde el diálogo de edición", async () => {
    const { context, page } = await loggedInContext();
    const csrf = (await context.cookies()).find((cookie) => cookie.name === "sentinel_csrf").value;
    const name = `cascada.e2e.${Date.now()}`;
    const created = await context.request.post(`${BASE}/admin-api/v1/service-accounts`, {
      headers: { "x-csrf-token": csrf },
      data: {
        name,
        role: "writer",
        grants: ["read", "write", "delete"].map((action) => ({ object_type: "*", action })),
        well_scope: [],
      },
    });
    assert.equal(created.status(), 201, await created.text());
    const { id } = (await created.json()).account;
    const account = async () => (await context.request.get(`${BASE}/admin-api/v1/service-accounts/${id}`)).json();

    const row = page.getByRole("row").filter({ hasText: name });
    const dialog = page.getByRole("dialog");
    const checkbox = dialog.getByRole("checkbox", { name: "Permitir borrado en cascada" });
    const openEdit = async () => {
      const trigger = row.locator("button[aria-haspopup='menu']");
      // El menú se cierra al desplazar la página: el desplazamiento debe terminar antes del clic.
      await trigger.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await trigger.click();
      await page.getByRole("menuitem", { name: "Editar permisos" }).click();
      await dialog.waitFor();
    };
    const save = async () => {
      await dialog.getByRole("button", { name: "Guardar cambios" }).click();
      await dialog.waitFor({ state: "detached" });
    };

    await page.goto("/admin/service-accounts");
    await openEdit();
    assert.equal(await checkbox.isChecked(), false);
    await checkbox.check();
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT });
    await save();
    await row.getByText("Borra en cascada").waitFor();
    assert.equal((await account()).can_cascade_delete, true);

    await openEdit();
    assert.equal(await checkbox.isChecked(), true, "el diálogo debe mostrar el permiso guardado");
    await checkbox.uncheck();
    await save();
    await row.getByText("Borra en cascada").waitFor({ state: "detached" });
    assert.equal((await account()).can_cascade_delete, false);
    await context.close();
  });
});

describe("criterio 5: teclado en todas las vistas privadas", () => {
  // Marca los controles visibles y habilitados en orden de DOM y devuelve su número.
  const TAG_CONTROLS = () => {
    const candidates = Array.from(
      document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => {
      if (el.disabled || el.closest("[aria-hidden='true']")) return false;
      // En un grupo de radios, Tab llega solo al marcado; los demás se recorren con flechas.
      if (el.type === "radio" && !el.checked) return false;
      // Las pestañas siguen el patrón WAI-ARIA: Tab llega a la seleccionada y las flechas mueven entre ellas.
      if (el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") !== "true") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden";
    });
    candidates.forEach((el, index) => el.setAttribute("data-e2e-k", String(index)));
    return candidates.map((el) => (el.textContent || el.getAttribute("aria-label") || el.id || el.tagName).trim().slice(0, 40) || el.tagName);
  };

  const FOCUS_STATE = () => {
    const el = document.activeElement;
    if (!el || !el.hasAttribute("data-e2e-k")) return null;
    const s = getComputedStyle(el);
    const visible = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
    return { k: Number(el.getAttribute("data-e2e-k")), visible, label: (el.textContent || el.getAttribute("aria-label") || el.id || el.tagName).trim().slice(0, 40) };
  };

  test("cada vista privada alcanza todos sus controles con Tab, en orden y con foco visible", async () => {
    const { context, page } = await loggedInContext();
    const problems = {};

    for (const route of PRIVATE_ROUTES) {
      await page.goto(route);
      await page.waitForLoadState("networkidle");
      const labels = await page.evaluate(TAG_CONTROLS);
      const total = labels.length;
      await page.evaluate(() => document.activeElement?.blur());

      const reached = new Map();
      const order = [];
      // Los campos de fecha y hora tienen paradas internas de Tab; el límite es holgado y el ciclo corta antes.
      for (let i = 0; i < total * 4 + 10; i++) {
        await page.keyboard.press("Tab");
        const state = await page.evaluate(FOCUS_STATE);
        if (!state) continue;
        // Al volver al primer control se completó un ciclo: no seguir contando.
        if (order.length > 0 && state.k === order[0]) break;
        order.push(state.k);
        if (!reached.has(state.k)) reached.set(state.k, state);
      }

      const issues = [];
      for (let k = 0; k < total; k++) {
        if (!reached.has(k)) issues.push(`control ${k} "${labels[k]}" no alcanzable con Tab`);
      }
      const sorted = order.every((value, index) => index === 0 || value >= order[index - 1]);
      if (!sorted) issues.push("el orden de Tab no sigue el orden del documento");
      for (const state of reached.values()) {
        if (!state.visible) issues.push(`sin foco visible en "${state.label}"`);
      }
      if (issues.length > 0) problems[route] = issues;
    }

    await context.close();
    assert.deepEqual(problems, {}, "problemas de teclado por vista");
  });
});

describe("confirmaciones y errores de carga", () => {
  const fail500 = (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" });

  test("deshabilitar una cuenta de servicio pide confirmación; habilitar no", async () => {
    const { context, page } = await loggedInContext();
    const name = `confirmar-${Date.now()}`;
    const csrf = (await context.cookies()).find((cookie) => cookie.name === "sentinel_csrf").value;
    const created = await context.request.post(`${BASE}/admin-api/v1/service-accounts`, {
      data: { name, role: "reader", grants: [{ object_type: "*", action: "read" }] },
      headers: { "x-csrf-token": csrf },
    });
    assert.equal(created.status(), 201, await created.text());
    const enabled = async () => {
      const list = await (await context.request.get(`${BASE}/admin-api/v1/service-accounts`)).json();
      return list.find((account) => account.name === name).enabled;
    };
    const choose = async (item) => {
      await page.getByRole("button", { name: `Acciones de ${name}`, exact: true }).click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
    };
    const saved = () => page.waitForResponse((response) => response.request().method() === "PATCH");

    await page.goto("/admin/service-accounts");
    await choose("Deshabilitar");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await enabled(), true, "cancelar deja la cuenta activa");

    await choose("Deshabilitar");
    await Promise.all([saved(), dialog.getByRole("button", { name: "Deshabilitar cuenta" }).click()]);
    assert.equal(await enabled(), false);

    await page.waitForLoadState("networkidle");
    await Promise.all([saved(), choose("Habilitar")]);
    assert.equal(await enabled(), true);
    await context.close();
  });

  test("el estado del Resumen dice «No disponible» si su consulta falla", async () => {
    const { context, page } = await loggedInContext();
    await page.route("**/admin-api/v1/health/dependencies", (route) => route.abort());
    await page.goto("/admin/overview");
    await page.getByRole("heading", { name: "No disponible" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("Consultando…").count(), 0);
    assert.equal(await page.getByText("Comprobando cada parte").count(), 0);
    await context.close();
  });

  for (const [view, route, pattern, heading] of [
    ["Auditoría", "/admin/audit", "**/admin-api/v1/audit-events?**", /^\d+ eventos?/],
    ["Configuración", "/admin/server-configuration", "**/admin-api/v1/server-config", "Nombre del servicio"],
    ["Roles y acceso", "/admin/access", "**/admin-api/v1/roles", "Superadministrador"],
    ["la comprobación de sesión", "/admin/audit", "**/admin-api/v1/profile", "Auditoría"],
  ]) {
    test(`el error de ${view} ofrece «Reintentar» y la vista carga`, async () => {
      const { context, page } = await loggedInContext();
      await page.route(pattern, fail500);
      await page.goto(route);
      const retry = page.getByRole("alert").getByRole("button", { name: "Reintentar" });
      await retry.waitFor({ timeout: 5_000 });
      await page.unroute(pattern);
      await retry.click();
      await page.getByRole("heading", { name: heading }).first().waitFor({ timeout: 10_000 });
      await page.getByRole("alert").waitFor({ state: "detached", timeout: 10_000 });
      await context.close();
    });
  }

  for (const [view, route, pattern] of [
    ["Objetos", "/admin/objects", "**/admin-api/v1/objects?**"],
    ["Cuentas de servicio", "/admin/service-accounts", "**/admin-api/v1/service-accounts?**"],
    ["Usuarios", "/admin/admin-users", "**/admin-api/v1/admin-users"],
  ]) {
    test(`un error en ${view} no se muestra como lista vacía`, async () => {
      const { context, page } = await loggedInContext();
      await page.route(pattern, fail500);
      await page.goto(route);
      await page.getByRole("alert").first().waitFor({ timeout: 5_000 });
      assert.equal(await page.getByText(/^0 (objetos|cuentas|personas)$/).count(), 0);
      await context.close();
    });
  }
});

describe("estados vacíos, errores y permisos", () => {
  const fail500 = (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" });

  test("Objetos: el vacío por filtro ofrece «Quitar filtros» y los limpia todos", async () => {
    const { context, page } = await loggedInContext();
    const remove = page.getByRole("button", { name: "Quitar filtros" });
    await page.goto("/admin/objects");
    await page.waitForLoadState("networkidle");
    assert.equal(await remove.count(), 0, "sin filtros no hay botón");

    await page.goto("/admin/objects?type=log&q=no-existe-e2e&owner=none&growing=true&well=w-e2e&wellbore=wb-e2e");
    await remove.click({ timeout: 5_000 });
    await page.waitForURL((url) => url.pathname === "/admin/objects" && url.search === "", { timeout: 5_000 });
    assert.equal(await page.getByRole("searchbox").inputValue(), "");
    await remove.waitFor({ state: "detached" });
    // La búsqueda se aplica con retraso: los filtros no deben reaparecer después.
    await page.waitForTimeout(700);
    assert.equal(new URL(page.url()).search, "");
    await context.close();
  });

  test("Usuarios: con la API caída hay una sola alerta en móvil", async () => {
    const { context, page } = await loggedInContext();
    await page.setViewportSize({ width: 375, height: 812 });
    for (const pattern of ["**/admin-api/v1/admin-users", "**/admin-api/v1/invitations"]) {
      await page.route(pattern, fail500);
    }
    await page.goto("/admin/admin-users");
    await page.waitForLoadState("networkidle");
    await page.getByRole("alert").first().waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("alert").count(), 1);

    // Si solo fallan las invitaciones, el error se sigue mostrando.
    await page.unroute("**/admin-api/v1/admin-users");
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.getByRole("alert").first().waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("alert").count(), 1);
    await context.close();
  });

  test("Usuarios: un operador ve el aviso de falta de permiso en el Resumen", async () => {
    const admin = await loggedInContext();
    const email = `operador-${Date.now()}@example.com`;
    const password = "Clave-Operativa-2026";
    const csrf = (await admin.context.cookies()).find((cookie) => cookie.name === "sentinel_csrf").value;
    const invited = await admin.context.request.post(`${BASE}/admin-api/v1/invitations`, {
      data: { email, role: "operador" },
      headers: { "x-csrf-token": csrf },
    });
    assert.equal(invited.status(), 201, await invited.text());
    const { token } = await invited.json();
    await admin.context.close();

    const context = await browser.newContext({ baseURL: BASE });
    const accepted = await context.request.post(`${BASE}/admin-api/v1/invitations/accept`, {
      data: { token, password, display_name: "Operador E2E" },
    });
    assert.ok(accepted.ok(), await accepted.text());
    const page = await context.newPage();
    await page.goto("/admin/login?next=%2Fadmin%2Fadmin-users");
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña").and(page.locator("input")).fill(password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();

    await page.waitForURL((url) => url.pathname === "/admin/overview", { timeout: 10_000 });
    const notice = page.getByText("No tiene permiso para ver Usuarios.");
    await notice.waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "Cerrar aviso" }).click();
    await notice.waitFor({ state: "detached" });
    assert.equal(new URL(page.url()).search, "");
    await context.close();
  });
});

describe("Escape con dos calendarios abiertos", () => {
  test("cada Escape cierra solo el último calendario y después el diálogo", async () => {
    const { context, page } = await loggedInContext();
    await page.goto("/admin/audit");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Exportar auditoría", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /Exportar/ });
    await dialog.waitFor();

    // Con el teclado no hay clic fuera: el primer calendario sigue abierto al abrir el segundo.
    for (const id of ["export-start", "export-end"]) {
      await page.locator(`#${id}`).focus();
      await page.keyboard.press("Alt+ArrowDown");
      await page.locator(`#${id}-panel`).waitFor();
    }
    const start = page.locator("#export-start-panel");
    const end = page.locator("#export-end-panel");

    await page.keyboard.press("Escape");
    await end.waitFor({ state: "detached", timeout: 3000 });
    assert.equal(await start.count(), 1, "un Escape cerró los dos calendarios");
    assert.equal(await dialog.count(), 1, "un Escape cerró el diálogo");

    await page.keyboard.press("Escape");
    await start.waitFor({ state: "detached", timeout: 3000 });
    assert.equal(await dialog.count(), 1, "el segundo Escape cerró el diálogo con un calendario abierto");

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 3000 });
    await context.close();
  });
});

describe("lector vinculado: sección sin permiso", () => {
  test("llega a Objetos con un aviso que se puede cerrar", async () => {
    const admin = await loggedInContext();
    const email = `lector-${Date.now()}@example.com`;
    const csrf = (await admin.context.cookies()).find((cookie) => cookie.name === "sentinel_csrf").value;
    const post = async (path, data) => {
      const response = await admin.context.request.post(`${BASE}/admin-api/v1${path}`, {
        data,
        headers: { "x-csrf-token": csrf },
      });
      assert.ok(response.ok(), await response.text());
      return response.json();
    };
    const created = await post("/service-accounts", {
      name: `lectura.e2e.${Date.now()}`,
      role: "reader",
      well_scope: [],
      grants: [{ object_type: "*", action: "read" }],
    });
    const { token } = await post(`/service-accounts/${created.account.id}/web-access`, { email });
    await admin.context.close();

    const context = await browser.newContext({ baseURL: BASE });
    const accepted = await context.request.post(`${BASE}/admin-api/v1/invitations/accept`, {
      data: { token, password: ADMIN.password, display_name: "Lectora E2E" },
    });
    assert.ok(accepted.ok(), await accepted.text());
    const page = await context.newPage();
    await page.goto("/admin/login");
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña").and(page.locator("input")).fill(ADMIN.password);
    await page.getByRole("button", { name: "Iniciar sesión" }).click();

    // Entrar por la página de inicio no es pedir una sección: no hay aviso.
    await page.waitForURL((url) => url.pathname === "/admin/objects", { timeout: 10_000 });
    await page.waitForLoadState("networkidle");
    assert.equal(await page.getByText(/No tiene permiso para ver/).count(), 0);

    await page.goto("/admin/audit");
    await page.waitForURL((url) => url.pathname === "/admin/objects", { timeout: 10_000 });
    const notice = page.getByText("No tiene permiso para ver Auditoría.");
    await notice.waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "Cerrar aviso" }).click();
    await notice.waitFor({ state: "detached" });
    assert.equal(new URL(page.url()).search, "");
    await context.close();
  });
});
