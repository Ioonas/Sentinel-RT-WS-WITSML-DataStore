# ADR 0009 — Interfaz administrativa como SPA estática con Vite

- Estado: aceptado
- Fecha: 2026-12-02
- Contexto: la interfaz (ADR 0005) corría sobre Next.js con un proceso Node
  residente solo para servir páginas. Medido en el mismo entorno: `next start`
  ocupa unos 197 MB de RSS en reposo, requiere 371 MB de `node_modules` y 90 MB
  de `.next`. La interfaz no usa renderizado en servidor, server actions ni
  route handlers: solo enrutado, un rewrite hacia la API y un middleware que
  comprueba la cookie de sesión.

## Decisión

- La interfaz es una SPA en React 19 con React Router 7 y Vite 7. Se compila a
  `frontend/dist/` como archivos estáticos.
- En producción la sirve nginx, que ya está delante del sistema. nginx reenvía
  `/admin-api/` y `/health` a la API (puerto 50100) y devuelve `index.html` para
  las rutas del cliente.
- La sesión se comprueba en dos niveles. nginx redirige según la presencia de la
  cookie `sentinel_session` (mismo criterio que el middleware anterior). La
  pantalla privada además consulta `GET /profile` antes de mostrar contenido y
  envía al inicio de sesión si responde 401. La autorización real sigue en la API.
- La URL de la API es relativa al origen; `SENTINEL_API_URL` solo se usa en
  desarrollo y en vista previa (proxy de Vite), no se hornea en el build.
- Los componentes, `api.ts`, hooks y estilos se conservan. El módulo
  `components/navigation.tsx` expone la misma API de enlace y navegación que
  usaban las páginas.

## Consecuencias

- Producción sin proceso Node: solo nginx y `dist/` (604 KB sin comprimir).
- Build de Vite en 1,7 s frente a `next build` en el mismo entorno.
- Sin nginx (por ejemplo, en desarrollo) la redirección de sesión ocurre tras la
  respuesta de la API, no antes de cargar el documento. Las pruebas E2E esperan
  esa redirección.
- Desaparecen las páginas renderizadas en servidor: la primera pantalla muestra
  un indicador de carga mientras se verifica la sesión.
- El ADR 0005 conserva su contexto histórico; su stack de build queda reemplazado
  por este ADR.
