import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import styles from "./Dialog.module.css";

const FOCUSABLE =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href]';

/** Diálogos abiertos, en orden de apertura: Escape solo cierra el último. */
const openDialogs: object[] = [];

type ModalDialogProps = {
  titleId: string;
  descriptionId?: string;
  role?: "dialog" | "alertdialog";
  tone?: "warn" | "danger";
  wide?: boolean;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
};

/**
 * Diálogo modal accesible: foco inicial en el elemento con `data-initial-focus`
 * (o el primero enfocable; si el contenido aún está cargando, en el propio diálogo hasta
 * que aparezca), Escape o un clic fuera del diálogo lo cierran salvo mientras
 * hay una operación en curso, Tab no sale del diálogo y al cerrar se devuelve el foco a
 * quien lo abrió.
 */
export function ModalDialog({
  titleId,
  descriptionId,
  role = "dialog",
  tone,
  wide = false,
  busy = false,
  onClose,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // El clic cuenta como "fuera" solo si empezó y terminó en el fondo: arrastrar una
  // selección desde dentro del diálogo no lo cierra.
  const pressedOutside = useRef(false);

  useEffect(() => {
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const initial = () =>
      dialog?.querySelector<HTMLElement>("[data-initial-focus]") ??
      dialog?.querySelector<HTMLElement>(FOCUSABLE);
    let observer: MutationObserver | undefined;
    const first = initial();
    if (first) {
      first.focus();
    } else if (dialog) {
      dialog.focus();
      observer = new MutationObserver(() => {
        const target = initial();
        if (!target) return;
        observer?.disconnect();
        // Si el foco ya se movió a otro sitio, no se le quita a la persona.
        if (document.activeElement === dialog || document.activeElement === document.body) target.focus();
      });
      observer.observe(dialog, { childList: true, subtree: true });
    }
    return () => {
      observer?.disconnect();
      if (origin && origin.isConnected) origin.focus();
    };
  }, []);

  // Escape se escucha en el documento: cierra aunque el foco no esté dentro del diálogo.
  // Un control interno que ya usó la tecla (una lista o un calendario) la marca y aquí se respeta.
  const escapeRef = useRef({ busy, onClose });
  escapeRef.current = { busy, onClose };
  useEffect(() => {
    const token = {};
    openDialogs.push(token);
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (openDialogs[openDialogs.length - 1] !== token) return;
      event.preventDefault();
      if (!escapeRef.current.busy) escapeRef.current.onClose();
    }
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("keydown", onEscape);
      openDialogs.splice(openDialogs.indexOf(token), 1);
    };
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    const outside = active === dialogRef.current || !dialogRef.current.contains(active);
    if (event.shiftKey && (active === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  }

  function onOverlayMouseDown(event: MouseEvent<HTMLDivElement>) {
    pressedOutside.current = event.target === event.currentTarget;
  }

  function onOverlayClick(event: MouseEvent<HTMLDivElement>) {
    const outside = pressedOutside.current && event.target === event.currentTarget;
    pressedOutside.current = false;
    if (outside && !busy) onClose();
  }

  const className = [styles.dialog, wide ? styles.wide : ""].filter(Boolean).join(" ");

  return (
    <div
      className={styles.overlay}
      role="presentation"
      onKeyDown={onKeyDown}
      onMouseDown={onOverlayMouseDown}
      onClick={onOverlayClick}
    >
      <div
        ref={dialogRef}
        className={className}
        data-tone={tone}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}
