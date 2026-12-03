/**
 * Rachel · Google Calendar, la parte que no necesita red
 *
 * Todo lo que se puede decidir sin hablar con Google vive aquí: qué fila del
 * espejo sale de un evento, qué regla de repetición se manda, qué avisos lleva
 * un evento nuevo. Así se prueba con `node --test` a costo cero
 * (ver gcal_test.ts). La red está en `google.ts`.
 *
 * La aritmética de zona horaria NO se rehace aquí: se usa la de planner.ts,
 * que ya está probada. Copiarla es la forma más fácil de que un cumpleaños
 * del 14 aparezca el 13.
 */

import { aInstante, diaSemanaLocal, fechaLocal } from './planner.ts';

/* ═══════════════ Tipos ═══════════════ */

export type Repetir = 'no' | 'diaria' | 'semanal' | 'quincenal' | 'mensual' | 'anual';

/** El subconjunto de un evento de la API v3 que Rachel usa. */
export interface EventoGoogle {
  id: string;
  recurringEventId?: string;
  status?: string;
  summary?: string;
  description?: string;
  transparency?: 'opaque' | 'transparent';
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
  extendedProperties?: { private?: Record<string, string> };
}

/** Una fila de `gcal_ocurrencias`. */
export interface FilaOcurrencia {
  calendar_id: string;
  event_id: string;
  serie_id: string | null;
  titulo: string;
  descripcion: string | null;
  inicio: string;            // ISO UTC
  fin: string;
  todo_el_dia: boolean;
  ocupa: boolean;
  creado_por_rachel: boolean;
}

/** Lo que el modelo pide crear, ya en términos de Rachel. */
export interface EntradaEvento {
  titulo: string;
  descripcion?: string | null;
  fecha: string;             // 'YYYY-MM-DD' local
  hora_inicio?: string | null;   // 'HH:MM'; null = todo el día
  duracion_min?: number | null;  // obligatoria si hay hora
  repetir?: Repetir;
  hasta?: string | null;     // 'YYYY-MM-DD' local, inclusive
  avisos_min?: number[] | null;  // null = por defecto
}

export interface SerieResumen {
  serie_id: string;
  calendar_id: string;
  titulo: string;
  dia_semana: number;        // local, 0 = domingo
  hora: string;              // local, 'HH:MM'
  proxima: string;           // ISO de la próxima ocurrencia
  creado_por_rachel: boolean;
}

/* ═══════════════ Constantes ═══════════════ */

/** Propiedad privada con la que Rachel firma lo que crea. */
const MARCA = 'rachel';

/** Con hora: 30 min antes y al empezar, como las clases que Ethian ya tiene. */
const AVISOS_CON_HORA = [30, 0];

/** Todo el día: el día anterior a las 19:00 = 5 h antes de la medianoche.
    Google no admite avisos después del inicio, y el inicio es la medianoche. */
const AVISOS_TODO_EL_DIA = [300];

/** Más de esto sin sincronizar y Rachel lo dice. */
const MAX_SIN_SYNC_MS = 60 * 60_000;

const FREQ: Record<Exclude<Repetir, 'no'>, string> = {
  diaria: 'FREQ=DAILY',
  semanal: 'FREQ=WEEKLY',
  quincenal: 'FREQ=WEEKLY;INTERVAL=2',
  mensual: 'FREQ=MONTHLY',
  anual: 'FREQ=YEARLY',
};

/* ═══════════════ Utilidades ═══════════════ */

const DIA_MS = 86_400_000;

/** 'YYYY-MM-DD' + n días, sin pasar por zonas horarias. */
function sumarDias(fecha: string, n: number): string {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d) + n * DIA_MS).toISOString().slice(0, 10);
}

/** Hora local 'HH:MM' de un instante. */
function horaLocal(instante: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(instante);
}

/** Valor de UNTIL: fecha para todo el día; último segundo del día local en UTC si no. */
function valorUntil(hasta: string, todoElDia: boolean, tz: string): string {
  if (todoElDia) return hasta.replaceAll('-', '');
  const ultimoSegundo = new Date(aInstante(hasta, 0, tz) + DIA_MS - 1000);
  return ultimoSegundo.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/* ═══════════════ Del evento de Google a la fila del espejo ═══════════════ */

export function mapearEvento(ev: EventoGoogle, calendarId: string, tz: string): FilaOcurrencia | null {
  if (ev.status === 'cancelled') return null;

  const todoElDia = Boolean(ev.start?.date);
  let inicio: string;
  let fin: string;
  if (todoElDia) {
    // `end.date` es exclusivo en Google: un evento del 14 termina el 15.
    inicio = new Date(aInstante(ev.start.date!, 0, tz)).toISOString();
    fin = new Date(aInstante(ev.end?.date ?? sumarDias(ev.start.date!, 1), 0, tz)).toISOString();
  } else if (ev.start?.dateTime) {
    inicio = new Date(ev.start.dateTime).toISOString();
    fin = new Date(ev.end?.dateTime ?? ev.start.dateTime).toISOString();
  } else {
    return null;
  }

  return {
    calendar_id: calendarId,
    event_id: ev.id,
    serie_id: ev.recurringEventId ?? null,
    titulo: ev.summary?.trim() || '(sin título)',
    descripcion: ev.description?.trim() || null,
    inicio,
    fin,
    todo_el_dia: todoElDia,
    // Un evento de todo el día avisa pero no ocupa, igual que antes en `events`.
    ocupa: !todoElDia && ev.transparency !== 'transparent',
    creado_por_rachel: ev.extendedProperties?.private?.[MARCA] === '1',
  };
}

/* ═══════════════ Lo que se manda a Google ═══════════════ */

export function construirRrule(
  repetir: Repetir, hasta: string | null, todoElDia: boolean, tz: string,
): string[] {
  if (repetir === 'no') return [];
  const partes = [FREQ[repetir]];
  if (hasta) partes.push(`UNTIL=${valorUntil(hasta, todoElDia, tz)}`);
  return [`RRULE:${partes.join(';')}`];
}

export function avisosPorDefecto(todoElDia: boolean): number[] {
  return [...(todoElDia ? AVISOS_TODO_EL_DIA : AVISOS_CON_HORA)];
}

export function construirCuerpoEvento(e: EntradaEvento, tz: string): Record<string, unknown> {
  const todoElDia = !e.hora_inicio;
  const cuerpo: Record<string, unknown> = { summary: e.titulo };
  if (e.descripcion) cuerpo.description = e.descripcion;

  if (todoElDia) {
    cuerpo.start = { date: e.fecha };
    cuerpo.end = { date: sumarDias(e.fecha, 1) };
  } else {
    // Hora de pared local: se suma la duración sobre un reloj "ingenuo" y
    // Google la interpreta con `timeZone`. Así un turno de 22:00 a 01:00
    // termina al día siguiente sin aritmética de zonas.
    const [a, m, d] = e.fecha.split('-').map(Number);
    const [h, min] = e.hora_inicio!.split(':').map(Number);
    const ini = Date.UTC(a, m - 1, d, h, min);
    const fin = ini + (e.duracion_min ?? 60) * 60_000;
    const pared = (ms: number) => new Date(ms).toISOString().slice(0, 19);
    cuerpo.start = { dateTime: pared(ini), timeZone: tz };
    cuerpo.end = { dateTime: pared(fin), timeZone: tz };
  }

  const recurrence = construirRrule(e.repetir ?? 'no', e.hasta ?? null, todoElDia, tz);
  if (recurrence.length) cuerpo.recurrence = recurrence;

  const avisos = e.avisos_min ?? avisosPorDefecto(todoElDia);
  cuerpo.reminders = {
    useDefault: false,
    overrides: avisos.map((minutes) => ({ method: 'popup', minutes })),
  };
  cuerpo.extendedProperties = { private: { [MARCA]: '1' } };
  return cuerpo;
}

/**
 * La regla de una serie, cortada en `hasta` (inclusive).
 *
 * Un UNTIL o COUNT anterior se quita: una RRULE no puede llevar los dos, y
 * dos UNTIL la vuelven inválida. EXDATE y demás líneas pasan intactas.
 */
export function rruleConHasta(
  recurrence: string[], hasta: string, todoElDia: boolean, tz: string,
): string[] {
  return recurrence.map((linea) => {
    if (!linea.startsWith('RRULE:')) return linea;
    const partes = linea.slice(6).split(';')
      .filter((p) => !/^(UNTIL|COUNT)=/.test(p));
    partes.push(`UNTIL=${valorUntil(hasta, todoElDia, tz)}`);
    return `RRULE:${partes.join(';')}`;
  });
}

/* ═══════════════ Lo que pide el modelo ═══════════════ */

const REPETICIONES: Repetir[] = ['no', 'diaria', 'semanal', 'quincenal', 'mensual', 'anual'];

/** Google admite hasta 4 semanas de anticipación y 5 avisos por evento. */
const MAX_AVISO_MIN = 40_320;
const MAX_AVISOS = 5;

const esFecha = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);   // descarta 2027-02-31

/** 'H:MM' o 'HH:MM' → 'HH:MM'; null si no es una hora del día. */
function normalizarHora(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(v.trim()) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

export type Validacion =
  | { ok: true; entrada: EntradaEvento }
  | { ok: false; motivo: string };

/**
 * Lo que manda el modelo, revisado antes de tocar Google. El modelo se
 * equivoca con fechas ("mañana") y horas ("7pm"): mejor un error claro que
 * pueda corregir que un evento en el día equivocado.
 */
export function validarEntrada(a: Record<string, unknown>): Validacion {
  const titulo = typeof a.titulo === 'string' ? a.titulo.trim().slice(0, 200) : '';
  if (!titulo) return { ok: false, motivo: 'Falta el título.' };
  if (!esFecha(a.fecha)) return { ok: false, motivo: 'La fecha va como AAAA-MM-DD.' };

  let hora: string | null = null;
  if (a.hora_inicio != null && a.hora_inicio !== '') {
    hora = normalizarHora(a.hora_inicio);
    if (!hora) return { ok: false, motivo: 'La hora va como HH:MM, en 24 horas.' };
  }

  let duracion: number | null = null;
  if (hora) {
    const d = a.duracion_min == null ? 60 : Number(a.duracion_min);
    if (!Number.isFinite(d) || d < 5 || d > 1440) {
      return { ok: false, motivo: 'La duración va entre 5 y 1440 minutos.' };
    }
    duracion = Math.round(d);
  }

  const repetir = (a.repetir ?? 'no') as Repetir;
  if (!REPETICIONES.includes(repetir)) {
    return { ok: false, motivo: `repetir debe ser uno de: ${REPETICIONES.join(', ')}.` };
  }

  let hasta: string | null = null;
  if (a.hasta != null && a.hasta !== '') {
    if (!esFecha(a.hasta)) return { ok: false, motivo: 'hasta va como AAAA-MM-DD.' };
    if (a.hasta < a.fecha) return { ok: false, motivo: 'hasta no puede ser antes de la fecha.' };
    hasta = repetir === 'no' ? null : a.hasta;
  }

  let avisos: number[] | null = null;
  if (Array.isArray(a.avisos_min)) {
    const vistos = new Set<number>();
    for (const v of a.avisos_min) {
      const n = Number(v);
      if (!Number.isFinite(n)) continue;
      vistos.add(Math.min(MAX_AVISO_MIN, Math.max(0, Math.round(n))));
    }
    avisos = [...vistos].slice(0, MAX_AVISOS);
  }

  const descripcion = typeof a.descripcion === 'string' && a.descripcion.trim()
    ? a.descripcion.trim().slice(0, 2000) : null;

  return {
    ok: true,
    entrada: {
      titulo, descripcion, fecha: a.fecha, hora_inicio: hora, duracion_min: duracion,
      repetir, hasta, avisos_min: avisos,
    },
  };
}

/** La primera fecha ≥ `desde` que cae en `diaSemana` (0 = domingo). */
export function primeraFechaConDia(desde: string, diaSemana: number): string {
  const [a, m, d] = desde.split('-').map(Number);
  const dia = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  return sumarDias(desde, (diaSemana - dia + 7) % 7);
}

/** Minutos de `ini` a `fin` ('HH:MM'); si `fin` es menor, cruza la medianoche. */
export function minutosEntre(ini: string, fin: string): number | null {
  const a = normalizarHora(ini);
  const b = normalizarHora(fin);
  if (!a || !b) return null;
  const min = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
  const diff = (min(b) - min(a) + 1440) % 1440;
  return diff || null;
}

/** Rachel solo toca lo suyo, salvo que Ethian nombre el evento. */
export function puedeModificar(creadoPorRachel: boolean, nombradoExplicitamente: boolean): boolean {
  return creadoPorRachel || nombradoExplicitamente;
}

export interface CambiosEvento {
  titulo?: string;
  descripcion?: string;
  fecha?: string;
  hora_inicio?: string;
  duracion_min?: number;
  avisos_min?: number[];
}

/**
 * El PATCH para Google a partir del evento actual y lo que cambia.
 *
 * Solo lleva lo que cambió. Nunca toca `extendedProperties`: firmar como de
 * Rachel un evento de Ethian le daría permiso para tocarlo después sin que lo
 * nombre. Tampoco la repetición: acortar una serie es cerrarla, y eso pide
 * confirmación con botones.
 *
 * Lanza un Error con un motivo legible si los cambios no son válidos.
 */
export function cuerpoDeCambios(
  actual: FilaOcurrencia, cambios: CambiosEvento, tz: string,
): Record<string, unknown> {
  const ini = new Date(actual.inicio);
  const cambiaHorario = cambios.fecha != null || cambios.hora_inicio != null || cambios.duracion_min != null;

  const v = validarEntrada({
    titulo: cambios.titulo ?? actual.titulo,
    fecha: cambios.fecha ?? fechaLocal(ini, tz),
    hora_inicio: cambios.hora_inicio ?? (actual.todo_el_dia ? null : horaLocal(ini, tz)),
    duracion_min: cambios.duracion_min ?? (actual.todo_el_dia
      ? null
      : Math.round((Date.parse(actual.fin) - ini.getTime()) / 60_000)),
    avisos_min: cambios.avisos_min,
  });
  if (!v.ok) throw new Error(v.motivo);

  const completo = construirCuerpoEvento(v.entrada, tz);
  const patch: Record<string, unknown> = {};
  if (cambios.titulo != null) patch.summary = v.entrada.titulo;
  if (cambios.descripcion != null) patch.description = cambios.descripcion.trim().slice(0, 2000);
  if (cambiaHorario) {
    patch.start = completo.start;
    patch.end = completo.end;
  }
  if (cambios.avisos_min != null) patch.reminders = completo.reminders;
  return patch;
}

/* ═══════════════ Series candidatas a cerrar ═══════════════ */

/**
 * Las series que siguen ocurriendo y ocupan tiempo, una fila por serie. Es la
 * lista que Rachel le muestra a Ethian para limpiar el semestre.
 */
export function agruparSeries(filas: FilaOcurrencia[], ahora: Date, tz: string): SerieResumen[] {
  const primera = new Map<string, FilaOcurrencia>();
  for (const f of filas) {
    if (!f.serie_id || !f.ocupa || new Date(f.inicio) <= ahora) continue;
    const ya = primera.get(f.serie_id);
    if (!ya || f.inicio < ya.inicio) primera.set(f.serie_id, f);
  }

  return [...primera.values()]
    .map((f) => {
      const ini = new Date(f.inicio);
      return {
        serie_id: f.serie_id!,
        calendar_id: f.calendar_id,
        titulo: f.titulo,
        dia_semana: diaSemanaLocal(ini, tz),
        hora: horaLocal(ini, tz),
        proxima: f.inicio,
        creado_por_rachel: f.creado_por_rachel,
      };
    })
    .sort((x, y) => x.dia_semana - y.dia_semana || x.hora.localeCompare(y.hora));
}

/* ═══════════════ Propuestas ═══════════════ */

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * El mensaje de Telegram que acompaña a los botones. Dice exactamente qué va a
 * pasar: es lo único que Ethian lee antes de pulsar ✅.
 */
export function textoPropuesta(
  accion: 'cerrar' | 'borrar', titulos: string[], ultimoDia: string | null, serie = false,
): string {
  const lista = titulos.map((t) => `• ${html(t)}`).join('\n');
  if (accion === 'cerrar') {
    const n = titulos.length;
    return `📅 <b>Cerrar ${n} ${n === 1 ? 'serie' : 'series'}</b>, la última vez el ${ultimoDia}:\n` +
      `${lista}\n\nLo que ya pasó no se borra: solo dejan de repetirse.`;
  }
  return `🗑 <b>Borrar de tu Google Calendar</b>${serie ? ' (toda la serie)' : ''}:\n${lista}`;
}

/* ═══════════════ Resumen de la mañana ═══════════════ */

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MAX_PROXIMAS = 8;

/**
 * Las líneas de «📆 Próximos días»: `  · jue 4 · 08:00 Título`. La hora solo
 * si la tiene. Si son más de 8, la novena dice cuántas faltan.
 */
export function lineasProximas(
  filas: { titulo: string; inicio: string; todo_el_dia: boolean }[], tz: string,
): string[] {
  const lineas = filas.slice(0, MAX_PROXIMAS).map((f) => {
    const ini = new Date(f.inicio);
    const dia = `${DIAS_CORTOS[diaSemanaLocal(ini, tz)]} ${Number(fechaLocal(ini, tz).slice(8))}`;
    const hora = f.todo_el_dia ? '' : `${horaLocal(ini, tz)} `;
    return `  · ${dia} · ${hora}${html(f.titulo)}`;
  });
  if (filas.length > MAX_PROXIMAS) lineas.push(`  · y ${filas.length - MAX_PROXIMAS} más`);
  return lineas;
}

/* ═══════════════ Salud de la sincronización ═══════════════ */

/** Null si el espejo está al día; si no, la frase que Rachel debe decir. */
export function notaDeFrescura(ultimaSyncOk: string | null, ahora: Date, tz: string): string | null {
  if (!ultimaSyncOk) return 'Ojo: tu calendario todavía no se ha sincronizado.';
  const ultima = new Date(ultimaSyncOk);
  if (ahora.getTime() - ultima.getTime() <= MAX_SIN_SYNC_MS) return null;
  const dia = fechaLocal(ultima, tz) === fechaLocal(ahora, tz) ? '' : ` del ${fechaLocal(ultima, tz)}`;
  return `Ojo: tu calendario no se actualiza desde las ${horaLocal(ultima, tz)}${dia}.`;
}

/** Un permiso caído se avisa una vez, no cada 15 minutos. */
export function debeAvisarFalla(avisoYaEnviado: boolean): boolean {
  return !avisoYaEnviado;
}
