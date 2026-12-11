import { useEffect, useRef, useState } from "react";
import { ApiError, api, type AuditEventView, type AuditPage } from "@/lib/api";

/** Primer intervalo y tope del refresco automático (milisegundos). */
const BASE_DELAY = 10_000;
const MAX_DELAY = 60_000;
/** Tamaño de cada consulta incremental. Si llega lleno, puede haber un hueco y se recarga todo. */
const POLL_LIMIT = 50;
/** Eventos nuevos acumulados antes de pedir una recarga completa. */
const MAX_ACCUMULATED = 500;

type Options = {
  /** Ruta de la búsqueda aplicada (la que alimenta la tabla), o null si no hay búsqueda. */
  path: string | null;
  /** Primera página cargada por la búsqueda; el refresco parte de su evento más reciente. */
  page: AuditPage | null;
  /** Solo se refresca la primera página: en páginas anteriores los eventos nuevos no se verían. */
  onFirstPage: boolean;
  enabled: boolean;
  /** Se llama cuando conviene recargar la búsqueda completa en lugar de sumar eventos. */
  onGap: () => void;
};

/**
 * Pide al servidor solo los eventos con id mayor al último mostrado.
 *
 * La consulta recorre la llave primaria desde ese id, así que casi siempre devuelve cero filas
 * con muy poco costo. Además:
 * - se pausa con la pestaña oculta y consulta en cuanto vuelve a estar visible;
 * - si no llega nada, el intervalo crece de 10 s hasta 60 s; con eventos nuevos vuelve a 10 s;
 * - nunca hay dos consultas en vuelo a la vez.
 */
export function useAuditLiveUpdates({ path, page, onFirstPage, enabled, onGap }: Options) {
  const [fresh, setFresh] = useState<AuditEventView[]>([]);
  const [lastCheck, setLastCheck] = useState<Date | null>(null);
  const [failing, setFailing] = useState(false);

  // Una búsqueda o página nueva descarta lo acumulado.
  useEffect(() => {
    setFresh([]);
    setLastCheck(page ? new Date() : null);
    setFailing(false);
  }, [page]);

  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  const onGapRef = useRef(onGap);
  onGapRef.current = onGap;

  const active = enabled && onFirstPage && path !== null && page !== null;

  useEffect(() => {
    if (!active || !path || !page) return;
    let cancelled = false;
    let timer: number | undefined;
    let inFlight = false;
    let delay = BASE_DELAY;

    function newestId(): number {
      return freshRef.current[0]?.id ?? page!.items[0]?.id ?? 0;
    }

    function schedule(ms: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, ms);
    }

    async function tick() {
      if (cancelled || inFlight) return;
      if (document.visibilityState !== "visible") return; // se reanuda en visibilitychange
      inFlight = true;
      const url = new URL(path!, window.location.origin);
      url.searchParams.delete("cursor");
      url.searchParams.set("limit", String(POLL_LIMIT));
      url.searchParams.set("after_id", String(newestId()));
      try {
        const result = await api<AuditPage>(`${url.pathname}${url.search}`);
        if (cancelled) return;
        setFailing(false);
        setLastCheck(new Date());
        const total = freshRef.current.length + result.items.length;
        if (result.items.length >= POLL_LIMIT || total > MAX_ACCUMULATED) {
          // Llegaron demasiados: puede faltar algo entre medias; mejor recargar la búsqueda.
          onGapRef.current();
          return;
        }
        if (result.items.length > 0) {
          setFresh((current) => [...result.items, ...current]);
          delay = BASE_DELAY;
        } else {
          delay = Math.min(Math.round(delay * 1.5), MAX_DELAY);
        }
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof ApiError && caught.status === 401) {
          window.location.href = "/admin/session-end";
          return;
        }
        setFailing(true);
        delay = MAX_DELAY;
      } finally {
        inFlight = false;
      }
      if (!cancelled) schedule(delay);
    }

    function onVisibility() {
      if (document.visibilityState === "visible") {
        delay = BASE_DELAY;
        schedule(0);
      } else {
        window.clearTimeout(timer);
      }
    }

    document.addEventListener("visibilitychange", onVisibility);
    schedule(delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, path, page]);

  return { fresh, lastCheck, failing, active };
}
