/**
 * Zonas horarias frecuentes para WITSML. WITSML guarda el desfase fijo (``Z`` o ``±hh:mm``),
 * no el nombre de la zona ni su horario de verano: por eso cada opción lleva su desfase
 * estándar y las ciudades que comparten desfase van juntas.
 */
export type TimeZoneOption = {
  value: string;
  /** Nombre corto que se muestra en la lista. */
  short: string;
  /** Ciudades completas de la zona; se muestran al pasar el cursor y se usan al buscar. */
  places: string;
  abbreviation: string;
};

export const TIME_ZONES: readonly TimeZoneOption[] = [
  { value: "Z", short: "UTC", places: "Tiempo universal coordinado (UTC)", abbreviation: "UTC" },
  { value: "-08:00", short: "Tijuana", places: "Tijuana, Los Ángeles, Vancouver", abbreviation: "PST" },
  { value: "-07:00", short: "Phoenix", places: "Phoenix, Hermosillo, Denver", abbreviation: "MST" },
  { value: "-06:00", short: "Ciudad de México", places: "Ciudad de México, Monterrey, Chicago", abbreviation: "CST" },
  { value: "-05:00", short: "Bogotá", places: "Bogotá, Lima, Nueva York", abbreviation: "EST" },
  { value: "-04:00", short: "Caracas", places: "Caracas, La Paz, Santo Domingo", abbreviation: "AST" },
  { value: "-03:00", short: "Buenos Aires", places: "Buenos Aires, São Paulo, Montevideo", abbreviation: "ART" },
  { value: "+00:00", short: "Londres", places: "Londres, Lisboa, Dakar", abbreviation: "GMT" },
  { value: "+01:00", short: "Madrid", places: "Madrid, París, Berlín", abbreviation: "CET" },
  { value: "+02:00", short: "El Cairo", places: "El Cairo, Atenas, Johannesburgo", abbreviation: "EET" },
  { value: "+03:00", short: "Moscú", places: "Moscú, Estambul, Riad", abbreviation: "MSK" },
  { value: "+04:00", short: "Dubái", places: "Dubái, Bakú", abbreviation: "GST" },
  { value: "+05:30", short: "Nueva Delhi", places: "Nueva Delhi, Mumbai", abbreviation: "IST" },
  { value: "+08:00", short: "Pekín", places: "Pekín, Singapur, Perth", abbreviation: "CST" },
  { value: "+09:00", short: "Tokio", places: "Tokio, Seúl", abbreviation: "JST" },
  { value: "+10:00", short: "Brisbane", places: "Brisbane, Port Moresby", abbreviation: "AEST" },
];

/** Texto sin acentos ni mayúsculas, para comparar lo que escribe la persona. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * Opciones que recomienda lo escrito: coinciden por ciudad, por abreviatura o por desfase
 * (``-06`` o ``06:00``). Un texto vacío devuelve todas.
 */
export function suggestTimeZones(query: string, limit = TIME_ZONES.length): TimeZoneOption[] {
  const needle = fold(query.trim());
  if (!needle) return TIME_ZONES.slice(0, limit);
  const compact = needle.replace(/\s+/g, "");
  return TIME_ZONES.filter((zone) => {
    const haystack = fold(`${zone.places} ${zone.abbreviation} ${zone.value}`);
    return haystack.includes(needle) || haystack.replace(/\s+/g, "").includes(compact);
  }).slice(0, limit);
}

/** ``Z`` o ``±hh:mm`` con horas de -23 a +23 y minutos válidos. */
export const TIME_ZONE_PATTERN = /^(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;
