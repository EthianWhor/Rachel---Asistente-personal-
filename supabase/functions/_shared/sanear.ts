/**
 * Rachel · saneamiento de lo que devuelve el modelo
 *
 * Gemini acierta casi siempre con el significado y falla a veces con la
 * escala. Caso real observado: ante «vale el treinta por ciento de la nota»
 * devolvió `peso_nota: 30` en vez de `0.3`, lo que viola el CHECK de la tabla
 * y hace fallar el insert entero.
 *
 * La regla es no confiar nunca en la forma de lo que sale de un modelo justo
 * antes de tocar la base de datos. Aquí se corrige la escala y se recortan los
 * rangos, en vez de dejar que Postgres rechace la fila y Rachel se quede sin
 * poder registrar nada.
 *
 * POR QUÉ ESTÁ EN SU PROPIO ARCHIVO
 *
 * Esto vivía dentro de `tools.ts`, que importa la base de datos. Cuando el
 * agente financiero quiso las mismas reglas, importarlas arrastraba toda la
 * cadena hasta `@supabase/supabase-js` — y un test de algo tan puro como
 * "convierte '30.000' a treinta mil" no debería necesitar un cliente de
 * Postgres para correr.
 *
 * Es la misma separación que ya hay entre `planner.ts` y `plan-service.ts`:
 * lo que se puede probar en frío, en un archivo sin dependencias.
 */

/* ── Números ─────────────────────────────────────────────────── */

export const aNumero = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : null;
};

export const acotar = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

/* ── Texto ───────────────────────────────────────────────────── */

/* Tope generoso pero finito: la nota se dicta hablando, no se redacta. Sin
 * límite, un modelo que se entusiasma puede guardar media pantalla de texto
 * que luego hay que leer en voz alta. */
export const MAX_DESCRIPCION = 2000;

/** Deja null en vez de cadena vacía: la columna es opcional y así se nota. */
export function normalizarDescripcion(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, MAX_DESCRIPCION) : null;
}

/* ── Fechas ──────────────────────────────────────────────────── */

/** Descarta fechas que Postgres no podría interpretar. */
export function normalizarFecha(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/* ── Presentación ─────────────────────────────────────────────
 *
 * Las vistas devuelven timestamptz en UTC ('2026-09-09T14:00:00+00:00').
 * Si eso se le entrega crudo al modelo, lo lee literalmente y dice "a las
 * dos de la tarde" cuando la clase es a las nueve de la mañana. Ocurrió.
 *
 * Ningún timestamp crudo sale hacia el modelo: se convierte aquí. Es el
 * mismo principio que con el planificador — la aritmética la hace el
 * código, no el LLM.
 */

export const hhmm = (iso: string, tz: string) =>
  new Date(iso).toLocaleTimeString('es-CO', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz,
  });

export const fechaLarga = (iso: string, tz: string) =>
  new Date(iso).toLocaleDateString('es-CO', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: tz,
  });

/** 'YYYY-MM-DD' en la zona dada. 'en-CA' da justo ese formato. */
export const diaLocal = (iso: string, tz: string) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
