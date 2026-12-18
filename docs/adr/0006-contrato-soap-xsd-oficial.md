# ADR 0006 — Contrato SOAP/XSD oficial de WITSML 1.4.1.1

- Estado: aceptado
- Fecha: 2026-10-31
- Contexto: spec §1, §5, §10 y cierre de fase 0

## Decisión

- Los artefactos oficiales de Energistics viven en `schemas/witsml/`:
  `witsmlStoreAPI_v1.4.1.1.wsdl` y el árbol
  `1.4.1.1/witsml_v1.4.1.1_data/` con `xsd_schemas`,
  `generated_{read,write,update,delete}_schemas`, `abstract_v1.0`,
  `aggregate_1.0` y los esquemas GML referenciados. No se modifican.
- `GET /witsml` publica el WSDL oficial cambiando **solo**
  `soap:address/@location` por la URL base configurada. Si el archivo no está
  instalado se genera un contrato RPC/encoded equivalente para desarrollo; la
  certificación exige el oficial.
- El WSDL oficial es RPC/encoded con `targetNamespace` `/wsdl/120`, mensajes en
  `/message/120` y acciones `SOAPAction: /action/120/Store.<operación>`. El
  adaptador responde en `/message/120` y acepta además el formato histórico
  `<ns>/<operación>`.
- `GetVersion` anuncia únicamente el esquema `1.4.1.1`. `GetCap` declara la API
  1.4.1 y el esquema 1.4.1.1.
- `GetBaseMsg` usa la parte oficial `ReturnValueIn`; se conserva
  `ErrorCodeIn` como compatibilidad de entrada.
- `OptionsIn` se interpreta como
  `application/x-www-form-urlencoded` (`dataVersion=1.4.1.1&returnElements=...`)
  y, por compatibilidad, como XML legado. Un `dataVersion` presente distinto de
  `1.4.1.1` devuelve `-423`. `GetCap` exige `dataVersion` y sin él devuelve
  `-424`, como pide el Store API; en las demás funciones su ausencia se tolera.
- Cada función acepta solo sus keywords de `OptionsIn` (más `dataVersion`, que
  se tolera en todas): `GetCap` → `dataVersion`; `GetFromStore` →
  `returnElements`, `maxReturnNodes`, `requestLatestValues`,
  `requestObjectSelectionCapability`, `requestPrivateGroupOnly`,
  `compressionMethod`,
  `intervalRangeInclusion`; `AddToStore`/`UpdateInStore` → `compressionMethod`;
  `DeleteFromStore` → `cascadedDelete`. Cualquier otro keyword devuelve `-440`
  en lugar de ignorarse. La lista coincide con el Store API 1.4.1.1 (§6.3.2,
  §6.4.2, §6.5.2, §6.6.2.1 y §6.7.2).
- `requestPrivateGroupOnly` (§6.6.2.1): con `true`, `GetFromStore` devuelve
  solo objetos con `commonData/privateGroupOnly=true`; con `false` o sin el
  keyword, los excluye.
- `returnElements=requested` es el valor por defecto del API: la respuesta de
  `GetFromStore` contiene solo los elementos y atributos escritos en la
  plantilla de consulta, más `name`/`nameWell`/`nameWellbore` para conservar la
  identidad y validar contra el XSD normativo de lectura. `all` trata la
  plantilla como si pidiera todos los elementos; los modos restantes
  (`id-only`, `header-only`, `data-only`, `station-location-only`) mantienen su
  conjunto propio y añaden la selección explícita.
- La validación usa la variante XSD de cada operación: `generated_write` en
  alta, `generated_update` en actualización y `xsd_schemas` en lectura. Las
  respuestas de `GetFromStore` se validan contra el esquema de lectura en las
  pruebas de integración.
- Se aplican fielmente las restricciones del esquema oficial: `version` en la
  raíz, plural `trajectorys` (se aceptan `trajectories` en consultas), curva de
  índice identificada por `mnemonic == indexCurve`, `typeLogData` obligatorio,
  `typeTrajStation`/`md` en estaciones y UOM de ángulos `dega`.
- `dTimCreation` y `dTimLastChange` son hijos de `commonData`;
  `objectGrowing` encabeza `grp_log`/`grp_trajectory`. `changeLog` se serializa
  con `uidObject`, `nameWell`/`nameWellbore`/`nameObject`, `objectType`,
  `lastChangeType` y `changeHistory`, sin atributos no previstos por el XSD. Los
  nombres contextuales se persisten para sobrevivir al borrado del objeto.
- `DeleteFromStore` acepta `cascadedDelete=true` (capacidad publicada por
  `GetCap`): el servidor comprueba permisos sobre todos los dependientes y los
  elimina en orden `well -> wellbore -> log/trajectory/mudLog`, registrando una
  entrada `delete` por objeto. Sin la opción, un padre con hijos sigue
  devolviendo `-432` (`NOT_BOTTOM_LEVEL`). La cascada se resuelve en la capa de
  aplicación, no con `ON DELETE CASCADE` de PostgreSQL.

## Consecuencias

- Cambiar de versión de WITSML exige reemplazar el árbol `schemas/witsml/` y
  revisar los ADR; no se parchean los XSD.
- La suite oficial `wPCTT1.1-t1.0-s1.0` se ejecuta contra este contrato; la
  evidencia y los hashes se archivan en `certification/README.md`.
- `GetCap` sin `dataVersion` devuelve `-424` (decisión del 14/12/2026, defecto
  D-3 del cliente). Todas las llamadas a `GetCap` de wPCTT envían
  `dataVersion`, así que el cambio no afecta a la suite.
- La certificación Energistics y los trámites comerciales quedan fuera del
  alcance de desarrollo.

## Validaciones de datos de crecimiento (14/12/2026)

- `unitList` debe coincidir con `logCurveInfo/unit` de cada curva que declara
  unidad (XSD `cs_logData`): `-452` en alta y actualización.
- La unidad de una curva no se valida contra el diccionario: el Store API §8.2
  exime de esa regla a la unidad de curva y solo recomienda usarlo. No se añade
  advertencia en `SuppMsgOut`, porque en `AddToStore` ese campo lleva el uid y
  muchos clientes lo leen completo.
- Para condiciones sin valor definido en el Store API, el Apéndice A permite
  valores propios menores que `-1000`:
  - `-1056`: filas de `logData` fuera del sentido del log (§6.6.4.3, §14.2.5.1).
  - `-1057`: curva índice con `typeLogData` de texto o incompatible con
    `indexType`.
  - `-1058`: `parameter` o `geologyInterval` de mudLog con `mdTop` mayor que
    `mdBottom` (misma unidad).
  - `-1059`: alta de log con filas y sin `logCurveInfo`. Sin filas se acepta,
    porque el XSD permite `logCurveInfo` con `minOccurs="0"`.
- `AddToStore`, `UpdateInStore` y `DeleteFromStore` se ejecutan dentro de un
  punto de guardado: si la operación devuelve error, sus cambios parciales se
  deshacen y el evento de auditoría se guarda igual.

## Códigos del Apéndice A y borrado de nodos (18/12/2026)

- Las reglas "MUST [else error -NNN]" de la Store API que el XSD no cubre viven
  en `witsml_application/request_rules.py` y se aplican antes del XSD, para que
  el cliente reciba el código específico y no `-409`. Las pruebas están en
  `tests/test_codigos_catalogo.py` (un caso por regla) y
  `tests/test_borrado_cascada.py`.
- Plantillas: raíz plural (`-401`), namespace WITSML (`-403`), atributo
  `version` (`-468`) y `WMLtypeIn` igual al tipo de la raíz (`-486`). Antes el
  servidor aceptaba plantillas sin namespace ni `version`; se decidió seguir el
  estándar porque la certificación siempre los envía.
- `OptionsIn`: `clave=valor` separados por `;` sin espacios (`-411`),
  `maxReturnNodes` mayor que cero (`-402`), `compressionMethod` distinto de
  `none` (`-442`), `intervalRangeInclusion` solo en mudLog (`-1055`).
  `cascadedDelete=true` con la capacidad desactivada en el servidor es `-442`
  (antes `-414`); sin el permiso de la cuenta sigue siendo `-414`.
- `CapabilitiesIn`: `-466`, `-467`, `-465`, `-404` y `-473`. Una plantilla mayor
  de 16 MiB es `-1006`; un fallo de PostgreSQL responde `-1001` a `-1004` según
  la operación, o `-1005` si es un tiempo de espera, en lugar de un fault 500.
- `DeleteFromStore` borra un solo objeto por petición (`-444`). Los lotes de
  `UpdateInStore` se mantienen por el criterio 18 y el ADR 0008, aunque el
  estándar también pide `-444` ahí.
- Borrado de nodos (§6.5.4.1): un elemento vacío borra solo ese elemento.
  Antes la plantilla `<well uid="w-1"><country/></well>` borraba el pozo
  completo, y con `cascadedDelete=true` también sus descendientes. Un contenedor
  sin uid no se borra vacío (`-419`), un obligatorio tampoco (`-420`) y de un
  recurrente obligatorio queda al menos un nodo (`-421`). La curva índice de un
  log no se puede borrar (`-1052`); antes se aceptaba y el log quedaba sin
  índice.
- No se emiten: `-472` (User-Agent) y `-485` (frecuencia de consulta), por
  decisión del 18/12/2026; `-426` y `-479`, porque el servidor no admite
  compresión del cliente; `-410`, `-430`, `-431`, `-474` y `-477`, porque no se
  distinguen de otros códigos o no aplican a este servidor; `-1007`, `-1021` y
  `-1053`, sin condición definida.

## Alternativas descartadas

- Publicar un WSDL propio: impediría la validación de interoperabilidad contra
  el contrato oficial.
- Validar todo con un único XSD: no expresa las restricciones de alta,
  actualización y borrado.
- Serializar `changeLog` con atributos propietarios: incumple
  `obj_changeLog.xsd` y rompe el `GetFromStore` certificable.
