// Auditoría visual del panel (no forma parte de la suite E2E).
//
// Requiere base E2E recién reiniciada (python -m tests.e2e.reset), la API de tests/e2e/server.py
// en 8100 y la interfaz compilada servida en E2E_BASE_URL (por defecto http://localhost:3100).
// Uso: NODE_PATH=<playwright global> node e2e/visual-audit.mjs
// Variables: AUDIT_OUT, AUDIT_ROLES, AUDIT_ROUTES, AUDIT_WIDTHS, AUDIT_STATES (listas con comas).
// Las contraseñas se generan en memoria en cada corrida; no se escriben ni se imprimen.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const API = process.env.AUDIT_API_URL ?? "http://localhost:8100";
const OUT = process.env.AUDIT_OUT ?? "/tmp/review-panel/auditoria-visual";
const PASSWORD = `Av-${randomBytes(18).toString("base64url")}`;

const pick = (name, all) => {
  const value = process.env[name];
  return value ? all.filter((item) => value.split(",").includes(String(item.id ?? item))) : all;
};

const ROUTES = pick("AUDIT_ROUTES", [
  "overview",
  "objects",
  "audit",
  "server-configuration",
  "service-accounts",
  "admin-users",
  "access",
  "profile",
]);
const WIDTHS = pick("AUDIT_WIDTHS", [
  { id: "375", width: 375, height: 812, touch: true },
  { id: "768", width: 768, height: 1024, touch: true },
  { id: "1440", width: 1440, height: 900, touch: false },
]);
const STATES = pick("AUDIT_STATES", ["normal", "vacio", "error", "cargando"]);
const ROLES = pick("AUDIT_ROLES", [
  "superadministrador",
  "auditor",
  "operador",
  "administrador_seguridad",
  "administrador",
  "lector_vinculado",
]);

const emailOf = (role) => (role === "superadministrador" ? "admin@example.com" : `${role}@example.com`);
const SEVERITY = {
  desborde: "bloqueante",
  recorte: "bloqueante",
  superposicion: "bloqueante",
  consola: "bloqueante",
  peticion: "bloqueante",
  dialogo: "bloqueante",
  foco: "importante",
  objetivo: "importante",
  contraste: "importante",
};

const findings = [];
const cdpSessions = new WeakMap();
const redirects = [];
let pagesChecked = 0;
let overlaysChecked = 0;

// ---------- Siembra ----------

const WITSML = "http://www.witsml.org/schemas/1series";
const LONG = "Pozo Exploratorio Cuenca de Burgos 117-DL";

function soapEnvelope(operation, parameters) {
  const escape = (v) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = Object.entries(parameters)
    .map(([k, v]) => `<m:${k}>${escape(v)}</m:${k}>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://www.witsml.org/message/120"><s:Body><m:${operation}>${body}</m:${operation}></s:Body></s:Envelope>`;
}

async function call(context, method, path, data, expected = [200, 201, 202, 204]) {
  const csrf = (await context.cookies()).find((c) => c.name === "sentinel_csrf")?.value;
  const response = await context.request.fetch(`${BASE}/admin-api/v1${path}`, {
    method,
    data,
    headers: csrf ? { "x-csrf-token": csrf } : {},
  });
  if (!expected.includes(response.status())) {
    throw new Error(`${method} ${path} -> ${response.status()} ${(await response.text()).slice(0, 300)}`);
  }
  return response.status() === 204 ? null : response.json();
}

async function addToStore(secret, user, type, xml) {
  const response = await fetch(`${API}/witsml`, {
    method: "POST",
    headers: {
      "content-type": "text/xml; charset=utf-8",
      authorization: `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`,
      soapaction: '"http://www.witsml.org/action/120/Store.WMLS_AddToStore"',
    },
    body: soapEnvelope("WMLS_AddToStore", { WMLtypeIn: type, XMLin: xml }),
  });
  const text = await response.text();
  if (!/Result[^>]*>1</.test(text)) console.warn(`aviso: AddToStore ${type} no devolvió 1: ${text.slice(-300)}`);
}

async function seed(browser) {
  const admin = await browser.newContext({ baseURL: BASE });
  const status = await call(admin, "GET", "/setup/status");
  if (status.setup_completed) throw new Error("La base no está reiniciada: ejecute python -m tests.e2e.reset.");
  await call(admin, "POST", "/setup", {
    contact_email: "ops@example.com",
    contact_phone: "+52 55 5555 0100",
    admin_email: emailOf("superadministrador"),
    admin_name: "Administradora General de Operaciones",
    admin_password: PASSWORD,
  });
  await call(admin, "POST", "/auth/sessions", { email: emailOf("superadministrador"), password: PASSWORD });

  const accept = async (token, name) => {
    const guest = await browser.newContext({ baseURL: BASE });
    await call(guest, "POST", "/invitations/accept", { token, password: PASSWORD, display_name: name });
    await guest.close();
  };

  const writer = await call(admin, "POST", "/service-accounts", {
    name: "operadora.integracion-perforacion-direccional.produccion",
    role: "writer",
    can_cascade_delete: true,
    well_scope: [], // los pozos que cree quedan en su alcance (requisito del acceso web)
    grants: ["read", "write", "delete"].map((action) => ({ object_type: "*", action })),
  });
  const user = writer.account.name;
  const secret = writer.credential.secret;
  await addToStore(secret, user, "well",
    `<wells xmlns="${WITSML}" version="1.4.1.1"><well uid="w-burgos-117-exploratorio-direccional-000000001"><name>${LONG}</name><timeZone>-06:00</timeZone></well></wells>`);
  await addToStore(secret, user, "wellbore",
    `<wellbores xmlns="${WITSML}" version="1.4.1.1"><wellbore uid="wb-1" uidWell="w-burgos-117-exploratorio-direccional-000000001"><nameWell>${LONG}</nameWell><name>Lateral principal de alcance extendido ST-02</name></wellbore></wellbores>`);
  await addToStore(secret, user, "log",
    `<logs xmlns="${WITSML}" version="1.4.1.1"><log uid="log-1" uidWell="w-burgos-117-exploratorio-direccional-000000001" uidWellbore="wb-1"><nameWell>${LONG}</nameWell><nameWellbore>Lateral principal</nameWellbore><name>Registro_de_parametros_de_perforacion_en_tiempo_real_run_003</name><indexType>measured depth</indexType><startIndex uom="m">0</startIndex><endIndex uom="m">10</endIndex><indexCurve>MD</indexCurve><logCurveInfo uid="c1"><mnemonic>MD</mnemonic><unit>m</unit><typeLogData>double</typeLogData></logCurveInfo><logCurveInfo uid="c2"><mnemonic>ROP_PROMEDIO_5FT</mnemonic><unit>m/h</unit><curveDescription>Velocidad de penetración promedio cada cinco pies perforados</curveDescription><typeLogData>double</typeLogData></logCurveInfo><logData><mnemonicList>MD,ROP_PROMEDIO_5FT</mnemonicList><unitList>m,m/h</unitList><data>0,1</data><data>10,2</data></logData></log></logs>`);
  await addToStore(secret, user, "well",
    `<wells xmlns="${WITSML}" version="1.4.1.1"><well uid="w-2"><name>Tampico 8</name><timeZone>-06:00</timeZone></well></wells>`);

  await call(admin, "POST", "/service-accounts", {
    name: "lectura.monitoreo",
    role: "reader",
    grants: [{ object_type: "*", action: "read" }],
  });

  for (const role of ["auditor", "operador", "administrador_seguridad", "administrador"]) {
    const invited = await call(admin, "POST", "/invitations", { email: emailOf(role), role });
    await accept(invited.token, `Persona de prueba ${role.replace("_", " ")}`);
  }
  const linked = await call(admin, "POST", `/service-accounts/${writer.account.id}/web-access`, {
    email: emailOf("lector_vinculado"),
  });
  await accept(linked.token, "Lectora vinculada de la compañía operadora");
  await call(admin, "POST", "/invitations", {
    email: "coordinacion.de.perforacion.zona.norte@operadora-de-ejemplo.example.com",
    role: "auditor",
  });

  // Un rechazo y un error en la auditoría.
  await addToStore(secret, user, "well",
    `<wells xmlns="${WITSML}" version="1.4.1.1"><well uid="w-2"><name>Duplicado</name></well></wells>`);
  await admin.close();
}

// ---------- Comprobaciones dentro de la página ----------

function inspect({ touch, rootSelector }) {
  const out = [];
  const vw = window.innerWidth < screen.width ? window.innerWidth : Math.min(window.innerWidth, screen.width);
  const describe = (el) => {
    const text = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ");
    const cls = String(el.className?.baseVal ?? el.className ?? "").split(" ")[0];
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""} "${text.slice(0, 50)}"`;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  };
  const root = rootSelector ? [...document.querySelectorAll(rootSelector)].pop() : document.body;
  if (!root) return out;

  const doc = document.documentElement;
  if (!rootSelector && doc.scrollWidth > doc.clientWidth + 1) {
    const culprits = [...document.body.querySelectorAll("*")]
      .filter((el) => visible(el) && el.getBoundingClientRect().right > doc.clientWidth + 1)
      .filter((el) => !el.parentElement || el.parentElement.getBoundingClientRect().right <= doc.clientWidth + 1)
      .slice(0, 3)
      .map(describe);
    out.push({ check: "desborde", detail: `ancho ${doc.scrollWidth} > ${doc.clientWidth}; ${culprits.join(" | ")}` });
  }
  if (rootSelector) {
    const r = root.getBoundingClientRect();
    if (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > window.innerHeight + 1) {
      out.push({ check: "dialogo", detail: `se sale de la ventana: ${describe(root)}` });
    }
    if (root.scrollWidth > root.clientWidth + 1) {
      out.push({ check: "desborde", detail: `desborde horizontal en diálogo o menú: ${describe(root)}` });
    }
  }

  // Texto recortado.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.textContent.trim() || !el || seen.has(el) || !visible(el) || el.closest("option, select")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const text = range.getBoundingClientRect();
    for (let box = el; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      const clipX = style.overflowX === "hidden" || style.overflowX === "clip";
      const clipY = style.overflowY === "hidden" || style.overflowY === "clip";
      // Un contenedor con desplazamiento deja alcanzar el texto: no es recorte.
      if (/(auto|scroll)/.test(style.overflowX + style.overflowY)) break;
      if (!clipX && !clipY) continue;
      const r = box.getBoundingClientRect();
      if (r.width <= 1) break;
      if ((clipX && (text.right > r.right + 1 || text.left < r.left - 1)) || (clipY && text.bottom > r.bottom + 3)) {
        seen.add(el);
        if (!el.closest("[title]")) out.push({ check: "recorte", detail: describe(el) });
        break;
      }
    }
  }

  // Controles.
  const controls = [...root.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea")].filter(visible);
  const boxOf = (el) => {
    const label = (el.type === "checkbox" || el.type === "radio") && el.closest("label");
    return (label || el).getBoundingClientRect();
  };
  // Parte visible de la caja: descuenta lo que ocultan los contenedores con desplazamiento o recorte.
  const shownBox = (el) => {
    let { left, right, top, bottom } = el.getBoundingClientRect();
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflow === "visible") continue;
      const r = p.getBoundingClientRect();
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
      top = Math.max(top, r.top);
      bottom = Math.min(bottom, r.bottom);
    }
    return { left, right, top, bottom };
  };
  const boxes = controls.map(shownBox);
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i];
      const b = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      // Botón dentro de un campo por diseño (ojo, calendario): no cuenta si el campo le reserva espacio.
      const [field, button] = a.tagName === "INPUT" ? [a, b] : [b, a];
      if (
        field.tagName === "INPUT" &&
        button.tagName === "BUTTON" &&
        parseFloat(getComputedStyle(field).paddingRight) >= button.getBoundingClientRect().width
      ) continue;
      const w = Math.min(boxes[i].right, boxes[j].right) - Math.max(boxes[i].left, boxes[j].left);
      const h = Math.min(boxes[i].bottom, boxes[j].bottom) - Math.max(boxes[i].top, boxes[j].top);
      if (w > 1 && h > 1) out.push({ check: "superposicion", detail: `${describe(a)} con ${describe(b)} (${Math.round(w)}x${Math.round(h)})` });
    }
  }
  if (touch) {
    for (const el of controls) {
      // Exención WCAG: enlace en medio de una frase.
      if (el.tagName === "A" && getComputedStyle(el).display === "inline") {
        const own = el.textContent.trim().length;
        if (el.parentElement.textContent.trim().length > own + 10) continue;
      }
      const r = boxOf(el);
      if (r.width < 43.5 || r.height < 43.5) {
        out.push({ check: "objetivo", detail: `${describe(el)} ${Math.round(r.width)}x${Math.round(r.height)}` });
      }
    }
  }

  // Contraste (mismo cálculo que el criterio 32 de la suite E2E).
  const parse = (v) => {
    const m = v.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const lum = ({ r, g, b }) => {
    const c = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  for (const el of root.querySelectorAll("*")) {
    if (el.closest("[aria-hidden='true'], button:disabled, option") || !visible(el)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
    if (!own) continue;
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    if (!fg) continue;
    const chain = [];
    for (let n = el; n; n = n.parentElement) chain.unshift(n);
    let bg = { r: 13, g: 18, b: 22, a: 1 };
    for (const n of chain) {
      const layer = parse(getComputedStyle(n).backgroundColor);
      if (layer && layer.a > 0) bg = over(layer, bg);
    }
    const [hi, lo] = [lum(over(fg, bg)), lum(bg)].sort((x, y) => y - x);
    const ratio = (hi + 0.05) / (lo + 0.05);
    const size = parseFloat(style.fontSize);
    const need = size >= 24 || (parseInt(style.fontWeight, 10) >= 700 && size >= 18.66) ? 3 : 4.5;
    if (ratio < need) out.push({ check: "contraste", detail: `${describe(el)} ${ratio.toFixed(2)}:1` });
  }
  return out;
}

const focusVisible = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return "sin elemento enfocado";
  const s = getComputedStyle(el);
  const ok = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
  return ok ? null : `${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("aria-label") || el.id).trim().slice(0, 40)}"`;
};

// ---------- Recorrido ----------

const nextFrames = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** Abre con el teclado y espera a que la capa esté lista: un menú, hasta que tenga el foco. */
async function openWithKeyboard(page, trigger, selector) {
  // El menú de acciones se cierra al desplazar: el desplazamiento debe terminar antes de abrir.
  await trigger.first().scrollIntoViewIfNeeded();
  await nextFrames(page);
  await trigger.first().focus();
  await page.keyboard.press("Enter");
  await page.locator(selector).last().waitFor({ timeout: 4000 });
  if (selector === MENU) {
    await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 4000 });
  } else await page.waitForTimeout(250);
}

async function record(page, meta, extra = [], rootSelector) {
  const found = [...(await page.evaluate(inspect, { touch: meta.touch, rootSelector })), ...extra];
  const unique = [...new Map(found.map((f) => [`${f.check}|${f.detail}`, f])).values()];
  const name = [meta.role, meta.route, meta.width, meta.state].join("_").replace(/[^\w.-]+/g, "-");
  const shot = join(OUT, `${name}.png`);
  await page.screenshot({ path: shot, fullPage: !rootSelector, animations: "disabled" });
  const { touch, ...where } = meta;
  // Chromium pierde la emulación táctil tras una captura de página completa: se repone.
  if (touch) {
    // La sesión CDP se conserva: al soltarla se descarta lo que repuso.
    const cdp = cdpSessions.get(page) ?? (await page.context().newCDPSession(page));
    cdpSessions.set(page, cdp);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    if (!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))) throw new Error("se perdió la emulación táctil");
    // Reponerla emite un evento de desplazamiento: se deja llegar antes de seguir.
    await nextFrames(page);
  }
  for (const f of unique) findings.push({ ...where, ...f, severity: SEVERITY[f.check], screenshot: shot });
}

async function intercept(page, state) {
  if (state === "normal") return;
  await page.route("**/admin-api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" || path.endsWith("/profile")) return route.continue();
    if (state === "cargando") return; // se retiene hasta cerrar la página
    if (state === "error") return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    const response = await route.fetch();
    let body = await response.json().catch(() => null);
    if (Array.isArray(body)) body = path.endsWith("/roles") || path.endsWith("/permissions") ? body : [];
    else if (body?.items) body = { ...body, items: [], next_cursor: null };
    return route.fulfill({ response, json: body });
  });
}

async function openPage(context, state) {
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push({ check: "consola", detail: error.message.slice(0, 200) }));
  page.on("console", (message) => {
    if (message.type() !== "error" || message.text().startsWith("Failed to load resource")) return;
    problems.push({ check: "consola", detail: message.text().slice(0, 200) });
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400 || (state === "error" && status === 500)) return;
    // Aceptado: Configuración consulta los correos fallidos también en modo lectura y la API
    // lo niega a los roles sin ese permiso (se anota en el informe como observación).
    if (status === 403 && response.url().includes("/admin-api/v1/mail-outbox")) return;
    problems.push({ check: "peticion", detail: `${status} ${new URL(response.url()).pathname}` });
  });
  await intercept(page, state);
  return { page, problems };
}

async function settle(page, state) {
  if (state !== "cargando") await page.waitForLoadState("networkidle");
  await page.locator("main h1, main [aria-busy], main [role=status]").first().waitFor({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(state === "cargando" ? 900 : 250);
}

/** Abre un menú o diálogo, lo revisa y comprueba que Escape lo cierre. */
async function overlay(page, meta, name, trigger, selector) {
  if (!(await trigger.count()) || !(await trigger.first().isEnabled())) return false;
  const where = { ...meta, state: name };
  try {
    await openWithKeyboard(page, trigger, selector);
    overlaysChecked++;
    const extra = [];
    const focus = await page.evaluate(focusVisible);
    if (focus) extra.push({ check: "foco", detail: focus });
    await record(page, where, extra, selector);
    return true;
  } catch (error) {
    findings.push({ ...where, check: "dialogo", severity: "bloqueante", detail: `no abre: ${error.message.split("\n")[0]}`, screenshot: null });
    return false;
  }
}

async function closeOverlay(page, meta, name, selector, trigger) {
  // La captura en ancho táctil cierra el menú (evento de desplazamiento): se reabre para que
  // Escape se pruebe sobre un menú abierto y con el foco dentro.
  if (selector === MENU && !(await page.locator(selector).count())) await openWithKeyboard(page, trigger, selector);
  const before = await page.locator(selector).count();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  if ((await page.locator(selector).count()) >= before) {
    findings.push({ ...meta, touch: undefined, state: name, check: "dialogo", severity: "bloqueante", detail: "Escape no lo cierra", screenshot: null });
    await page.reload();
    await settle(page, "normal");
  }
}

const DIALOG = "[role=dialog], [role=alertdialog]";
const MENU = "[role=menu]";
const BUTTONS = {
  objects: [/^Dar de alta/, /^Crear/],
  audit: [/^Exportar auditoría$/, /^(Ver )?[Dd]etalle/],
  "service-accounts": [/^(Nueva|Crear) cuenta/],
  "admin-users": [/^Invitar/, /^Editar$/],
  "server-configuration": [],
};
const MENU_ITEMS = {
  objects: ["Ver detalle", "Cambiar cuenta dueña", "Eliminar"],
  "service-accounts": ["Editar permisos", "Acceso web", "Rotar credencial", "Revocar credencial", "Eliminar cuenta"],
  "admin-users": ["Cancelar invitación"],
};

async function interactions(page, meta) {
  const route = meta.route;
  if (route === "server-configuration") {
    const tabs = page.getByRole("tab");
    for (let i = 1; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(300);
      await record(page, { ...meta, state: `pestana-${i}` });
    }
    return;
  }
  // Menú de acciones y cada diálogo que abre (sin confirmar nada).
  const trigger = page.locator("main button[aria-haspopup=menu]");
  if (await trigger.count()) {
    if (await overlay(page, meta, "menu", trigger, MENU)) await closeOverlay(page, meta, "menu", MENU, trigger);
    for (const [index, item] of (MENU_ITEMS[route] ?? []).entries()) {
      const count = await trigger.count();
      let found = false;
      for (let i = 0; i < count && !found; i++) {
        await trigger.nth(i).scrollIntoViewIfNeeded();
        await page.waitForTimeout(80);
        await trigger.nth(i).click();
        const option = page.getByRole("menuitem", { name: item, exact: true });
        if (await option.count()) {
          found = true;
          const selector = item === "Ver detalle" ? "aside[aria-labelledby=object-drawer-title]" : DIALOG;
          if (await overlay(page, meta, `dialogo-menu-${index}`, option, selector)) {
            await closeOverlay(page, meta, `dialogo-menu-${index}`, selector);
          }
        } else await page.keyboard.press("Escape");
      }
    }
  }
  for (const [index, name] of (BUTTONS[route] ?? []).entries()) {
    const button = page.locator("main").getByRole("button", { name });
    if (await overlay(page, meta, `dialogo-${index}`, button, DIALOG)) await closeOverlay(page, meta, `dialogo-${index}`, DIALOG);
  }
  // Menú plegado en pantallas angostas.
  const menu = page.getByRole("button", { name: "Menú", exact: true });
  if (route === "profile" && (await menu.isVisible())) {
    await menu.click();
    await record(page, { ...meta, state: "navegacion" });
  }
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  await seed(browser);

  const sessions = [];
  for (const role of ROLES) {
    const login = await browser.newContext({ baseURL: BASE });
    await call(login, "POST", "/auth/sessions", { email: emailOf(role), password: PASSWORD });
    const storageState = await login.storageState();
    await login.close();
    sessions.push({ role, storageState });
  }

  // Los roles se recorren en paralelo: cada uno con sus propios contextos.
  await Promise.all(sessions.map(async ({ role, storageState }) => {

    for (const width of WIDTHS) {
      const context = await browser.newContext({
        baseURL: BASE,
        storageState,
        viewport: { width: width.width, height: width.height },
        hasTouch: width.touch,
        isMobile: width.touch,
        reducedMotion: "reduce",
      });
      for (const route of ROUTES) {
        let denied = false;
        for (const state of STATES) {
          if (denied) break;
          const meta = { role, route, width: width.id, state, touch: width.touch };
          const { page, problems } = await openPage(context, state);
          try {
            await page.goto(`/admin/${route}`);
            await settle(page, state);
            const landed = new URL(page.url()).pathname;
            if (landed !== `/admin/${route}`) {
              denied = true;
              redirects.push({ role, route, width: width.id, to: landed });
            }
            if (width.touch && !(await page.evaluate(() => matchMedia("(pointer: coarse)").matches))) {
              throw new Error("el navegador no emula pointer: coarse");
            }
            pagesChecked++;
            // Un rol denegado puede recibir 403; no es un hallazgo.
            await record(page, meta, problems.filter((p) => !(denied && p.detail.startsWith("403"))));
            if (state === "normal" && !denied) await interactions(page, meta);
          } catch (error) {
            findings.push({ role, route, width: width.id, state, check: "consola", severity: "bloqueante", detail: `fallo del recorrido: ${error.message.split("\n")[0]}`, screenshot: null });
          }
          await page.close();
        }
      }
      await context.close();
      console.log(`listo ${role} ${width.id}: ${findings.length} hallazgos acumulados`);
    }
  }));
  await browser.close();

  const count = (key) => findings.reduce((acc, f) => ({ ...acc, [f[key]]: (acc[f[key]] ?? 0) + 1 }), {});
  const summary = {
    pagesChecked,
    overlaysChecked,
    total: findings.length,
    bySeverity: count("severity"),
    byCheck: count("check"),
  };
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ summary, redirects, findings }, null, 2));
  console.log(JSON.stringify(summary));
  process.exitCode = findings.some((f) => f.severity === "bloqueante") ? 1 : 0;
}

await main();
