/**
 * Reglas del primer arranque que el navegador puede comprobar antes de enviar.
 * Repiten las del servidor (audit_config.ConfigService e identity_access.compromised);
 * el servidor sigue siendo quien decide.
 */

export const DEFAULT_SERVICE_NAME = "Sentinel RT&WS WITSML DataStore";
export const DEFAULT_SERVICE_DESCRIPTION = "Sentinel RT&WS WITSML DataStore 1.4.1.1";
export const PASSWORD_MIN = 15;

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE = /^[+()0-9.\-\s]{6,32}$/;
const PRODUCT_TERMS = ["sentinel", "witsml"];
const MIN_CONTEXT_TERM = 4;

export type SetupForm = {
  admin_name: string;
  admin_email: string;
  admin_password: string;
  admin_password_confirm: string;
  contact_email: string;
  contact_phone: string;
  server_name: string;
  server_description: string;
};

export type FieldErrors = Partial<Record<keyof SetupForm, string>>;

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

/** Palabras que la contraseña no puede contener: correo, nombre y producto. */
export function contextTerms(...values: string[]): string[] {
  const terms = new Set(PRODUCT_TERMS);
  for (const value of values) {
    if (!value.trim()) continue;
    const normalized = normalize(value);
    terms.add(normalized);
    for (const piece of normalized.replace(/[@.\-]/g, " ").split(/\s+/)) {
      terms.add(piece);
    }
  }
  return [...terms].filter((term) => term.length >= MIN_CONTEXT_TERM);
}

/** Primera palabra de contexto que aparece en la contraseña, o null. */
export function contextTermIn(password: string, name: string, email: string): string | null {
  const lowered = normalize(password);
  return contextTerms(email, name).find((term) => lowered.includes(term)) ?? null;
}

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

export function validateAccount(form: SetupForm): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.admin_name.trim()) errors.admin_name = "Escriba su nombre.";
  if (!form.admin_email.trim()) errors.admin_email = "Escriba su correo.";
  else if (!isEmail(form.admin_email)) errors.admin_email = "El correo no tiene un formato válido.";
  if (form.admin_password.length < PASSWORD_MIN) {
    errors.admin_password = `La contraseña necesita al menos ${PASSWORD_MIN} caracteres.`;
  } else {
    const term = contextTermIn(form.admin_password, form.admin_name, form.admin_email);
    if (term) errors.admin_password = `La contraseña no puede contener «${term}».`;
  }
  if (!errors.admin_password && form.admin_password !== form.admin_password_confirm) {
    errors.admin_password_confirm = "Las contraseñas no coinciden.";
  }
  return errors;
}

export function validateServer(form: SetupForm): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.contact_email.trim()) errors.contact_email = "Escriba un correo de contacto.";
  else if (!isEmail(form.contact_email)) errors.contact_email = "El correo no tiene un formato válido.";
  if (!form.contact_phone.trim()) errors.contact_phone = "Escriba un teléfono de contacto.";
  else if (!PHONE.test(form.contact_phone.trim())) {
    errors.contact_phone = "Use de 6 a 32 caracteres: dígitos, espacios, +, paréntesis, punto o guion.";
  }
  const name = form.server_name.trim();
  if (name && name.length < 3) errors.server_name = "Si lo cambia, use al menos 3 caracteres.";
  return errors;
}

/** Paso al que pertenece un error del servidor, para llevar a la persona donde se corrige. */
export function stepForServerMessage(message: string): number | null {
  const text = message.toLowerCase();
  if (text.includes("contraseña") || text.includes("usuario administrativo") || text.startsWith("el correo no")) {
    return 0;
  }
  if (
    text.includes("correo de contacto") ||
    text.includes("teléfono") ||
    text.includes("nombre del servicio") ||
    text.includes("descripción del servicio")
  ) {
    return 1;
  }
  return null;
}
