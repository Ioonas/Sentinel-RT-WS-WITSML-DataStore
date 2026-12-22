# Expediente de certificación WITSML 1.4.1.1 — Sentinel RT&WS WITSML DataStore 1.0.3

Borrador conforme a la guía *WITSML Product Certification Program: Overview and
Process Guide* v1.3 (agosto 2023) y a la guía de instalación de la herramienta
v1.3. Los campos marcados como **[PENDIENTE]** deben completarse antes de
enviarlo. No se incluye ningún secreto ni credencial.

## 1. Solicitante y producto

| Campo | Valor |
| --- | --- |
| Producto | Sentinel RT&WS WITSML DataStore |
| Versión del producto | 1.0.3 |
| Versión de la API | WITSML Store API 1.4.1 (apiVers 1.4.1) |
| Versión de esquema | 1.4.1.1 |
| Fabricante (vendor) | Sentinel Real Time & Web Services |
| Contacto técnico | sentinel.witsml@sentinel.com.mx, +52 9932621105 (según `capServer/contact`) |
| Commit del código certificado | `220e964` (rama `mejora/auditoria-detalle-exportacion`) |
| Cambios posteriores | `640b2e3` y `6aa4008`: solo scripts y documentación de certificación, sin cambios en la API |
| Razón social del solicitante | [PENDIENTE] |
| Responsable de la certificación | [PENDIENTE] |

## 2. Herramienta de prueba

| Componente | Versión | Fuente |
| --- | --- | --- |
| Testing Tool | 1.1 según el nombre del paquete `wPCTT1.1-t1.0-s1.0`; la GUI no muestra la versión de la herramienta | Energistics |
| Testing Engine | 1.2.3 (mostrada en la GUI de la corrida del 19/12–20/12) | Energistics |
| Test Suite | 2.01 (mostrada en la GUI de la corrida del 19/12–20/12) · SHA-256 del zip descargado `21a409079389a74f1a0e8c219d54cf8e0ad29a953735b9010c1ab9fc897eae9d` | Energistics |
| Test Plan | 1.0 (mostrada en la GUI) · WITSML 1.4.1 Certification Test Plan.xlsx · SHA-256 `807865c555b357a341c3c022530fcb04b3096c1603afc3e51da39b4ce35a30c0` | Carpeta Docs |
| Guía de certificación | v1.3 · SHA-256 `9a69531614563fb951f4b5a3723b659a280ec91f3d0aea1ffa418062cfb4549d` | Carpeta Docs |
| Guía de la herramienta | v1.3 · SHA-256 `878c99fa4168f2c99d2b8a38d8fecff8388ae0397701954d7a058a3e32492122` | Carpeta Docs |

**Nota sobre las versiones.** El nombre del paquete (`wPCTT1.1-t1.0-s1.0`) no coincide
con las versiones que reporta la GUI (suite 2.01, motor 1.2.3, plan 1.0). El expediente
usa las de la GUI, que son las que reporta la herramienta en ejecución. Las corridas del
18/12 y del 19/12–20/12 se hicieron con esta herramienta. El archivo de credenciales
incluido en el zip no se usó ni se copió al expediente.

## 3. Entorno de prueba

| Elemento | Valor |
| --- | --- |
| Sistema operativo del servidor | Windows Server 2022 Datacenter, versión 21H2, build 20348.825 (captura de Configuración del equipo `vm32B38F7`, 21/12/2026) |
| Versión de Python | 3.14.10 del sistema (`py --version`), requerida por el proyecto (`requires-python >=3.14`) |
| Motor de base de datos | PostgreSQL 16 |
| Equipo de la herramienta | Equipo local `DESKTOP-27K4JJO` (captura de Configuración > Acerca de): Intel Core i5-4340M a 2.90 GHz, 16.0 GB de RAM (15.9 GB utilizables), gráficos NVIDIA Quadro K1100M 2 GB e Intel HD Graphics 4600, SSD de 224 GB; Windows 10 IoT Enterprise LTSC, versión 21H2, build 19044.7943. La herramienta usa el intérprete Python 2.7.18 incluido en el paquete (`python27.dll`). |
| Puerto del servicio WITSML | 50101 (SOAP 1.1 en `/witsml`, HTTPS obligatorio) |

## 4. Capacidades del servidor (objeto `capServer` de la corrida)

Valores de la corrida del 19/12–20/12:

- `changeDetectionPeriod`: 60 s (configurable; valor actual según los recursos del servidor).
- `maxRequestLatestValues`: 500.
- `growingTimeoutPeriod`: 3600 s para `log`, `mudLog` y `trajectory`.
- `cascadedDelete`: `true`.
- `supportUomConversion`: `false`.
- `maxDataPoints` de `log`: 920 000 (configurable; valor actual según los recursos del servidor).
- `maxDataNodes`: 10 000 para `log`, `mudLog` y `trajectory`.
- Confirmado el 21/12/2026 con la configuración vigente del servidor: `maxDataNodes` 10 000,
  `maxDataPoints` 920 000, `growingTimeoutPeriod` 3 600 s, `changeDetectionPeriod` 60 s y
  `requestLatestValues` 500.
- Pendiente de decisión: `-472` (User-Agent) y `-485` (frecuencia de consulta) no se emiten.
  Ningún script de la suite oficial los referencia.
- Funciones: `WMLS_GetCap`, `WMLS_GetFromStore` (incluye `changeLog`, `well`, `wellbore`, `log`, `mudLog`, `trajectory`), `WMLS_AddToStore`, `WMLS_UpdateInStore`, `WMLS_DeleteFromStore`, `WMLS_GetVersion`, `WMLS_GetBaseMsg`.

## 5. Condiciones de la corrida

| Condición | Valor |
| --- | --- |
| Cuenta de prueba | `certification_test` (reutilizada en cada corrida; permiso de borrado en cascada; alcance limitado a sus pozos) |
| Carga del dataset | `load_data_set -as` antes de cada corrida, con el store purgado manualmente |
| Publicador de datos | `data_grower_script` activo durante toda la suite |
| Verificación previa | `certification/procedimiento_intermitencia.py` (store vacío, dataset completo, primer pozo con `numGovt` y `numAPI`, publicador en crecimiento) |
| Auditoría de la corrida | 6 167 eventos; 6 165 con éxito; 2 errores `-433` al borrar `certification-Test-21`, que ya no existía; sin `-414` |

## 6. Resultados

| Corrida | Suite | Commit | Resultado | Duración | Evidencia (SHA-256) |
| --- | --- | --- | --- | --- | --- |
| 18/12/2026 | `wPCTT1.1-t1.0-s1.0` | `4f6df84` | 75 de 75 aprobados | 4 560 s | [PENDIENTE: hash del archivo de la corrida] |
| 19/12–20/12/2026 | `wPCTT1.1-t1.0-s1.0` | `220e964` | 75 de 75 aprobados, 0 fallos, 0 omitidos | 4 539 s | `fc80962e97b701cf05ecbd6224c2ef68956c10f4cb69433ee905ac287ec46382` (resultado) |
| 19/12–20/12/2026 | `wPCTT1.1-t1.0-s1.0` | `220e964` | Auditoría de la corrida | — | `44c3dfbdc8047b26a9d8c48ae46c4a31e7bab9f5941594d64826b52ae87ed0a4` |
| Oficial (pendiente) | `wPCTT1.1-t1.0-s1.0` | [PENDIENTE] | [PENDIENTE] | [PENDIENTE] | [PENDIENTE] |

Las pruebas `test11`, `test15` y `test68` pasaron en la corrida de 19/12–20/12. En
corridas anteriores fallaron por la intermitencia documentada en el roadmap; el
procedimiento de precondiciones evita esa causa.

### Cobertura del plan de pruebas

- 74 pruebas en estado *Test Script Accepted*, todas con su script en la suite.
- `91b` y `93b` en estado *Test Rejected* (la primera se cubre con las pruebas del dataset); no aplican.
- `72` aparece en la hoja *Tests in Progress* y sí está en la suite; pasó en la corrida.

## 7. Pruebas propias del equipo

Además de la suite oficial, el repositorio contiene pruebas automatizadas
(`tests/`, 283 pruebas que pasan) que cubren los criterios de aceptación 12, 13,
18, 19, 29 y 36, las reglas previas al XSD, los códigos del Apéndice A y el borrado
en cascada. Ver la sección 6.2 de `certification/README.md`.

## 8. Trámites y documentos (guía §3.1.1 y requisitos previos)

- [ ] Formulario *Register for Intent to Certify* enviado a energistics-cert-auth@opengroup.org.
- [ ] *Certified Product License Agreement* firmado.
- [ ] Membresía de Energistics o pago de la certificación confirmado.
- [ ] Responsable asignado para responder en un máximo de 5 días hábiles.
- [ ] Procedimiento de precondiciones entregado al proveedor de pruebas.

## 9. Anexos

1. Log y salida SOAP de la corrida (`log_*.txt`, `log_*_soap.txt`) y `witsml_result.txt`.
2. Manifiesto de hashes de la suite instalada y de los resultados.
3. Auditoría de la corrida (JSON, con hash).
4. Guía de la herramienta y plan de pruebas, con su hash.
5. Commit del código y lista de commits posteriores.
