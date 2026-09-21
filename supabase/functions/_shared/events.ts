/**
 * Rachel · fechas y compromisos
 *
 * Módulo puro, al estilo de planner.ts: sin red, sin base de datos, sin IA.
 * Se le da un evento y un día, y dice cuándo vuelve a ocurrir y cuándo hay que
 * avisar. Toda la aritmética de calendario vive aquí para poder probarla con
 * `node --test` — que es la única forma barata de verificar que el pago del 31
 * no desaparece en febrero.
 *
 * Un evento NO es una tarea. Una tarea consume horas y el planificador la
 * reparte en huecos; un evento simplemente ocurre en una fecha. Por eso aquí
 * no hay nada que se parezca a `planificar()`: lo único que se calcula es
 * cuándo pasa y cuándo hay que decirlo.
 *
 * Las fechas son civiles ('YYYY-MM-DD'), nunca instantes. Ver la cabecera de
 * 0007_eventos.sql: el 24 de diciembre sigue siendo el 24 en cualquier zona.
 * El instante solo aparece al final, al calcular a qué hora sale el aviso.
 */

import { aInstante, aMinutos } from './planner.ts';
import { escapar } from './telegram.ts';

/* ═══════════════════════ Tipos ═══════════════════════ */

export interface Evento {
  id: string;
  titulo: string;
  tipo: string;
  /** Fecha civil 'YYYY-MM-DD'. Si se repite, la PRIMERA ocurrencia. */
  fecha: string;
  /** 'HH:MM:SS' de pared local. Null = todo el día: avisa pero no ocupa. */
  hora_inicio: string | null;
  duracion_min: number | null;
  repetir: 'no' | 'mensual' | 'anual';
  /** La nota que dio Ethian. Opcional: los avisos no la usan, listar_eventos sí. */
  descripcion?: string | null;
}

export interface Ocurrencia {
  evento: Evento;
  /** El día civil en que ocurre esta vez. */
  dia: string;
}

export type TipoAviso = 'evento_7d' | 'evento_1d' | 'evento_30min';

export interface Aviso {
  tipo: TipoAviso;
  /** Instante en ISO UTC, listo para la columna `enviar_en` de reminders. */
  enviar_en: string;
}

export interface AjustesAviso {
  timezone: string;
  /** 'HH:MM:SS'. Los avisos de 7 y 1 día salen a esta hora. */
  hora_resumen_diario: string;
}

/* ═══════════════════════ Parámetros ═══════════════════════ */

/** Días de antelación de los dos avisos que salen con el resumen de la mañana. */
const AVISOS_POR_DIAS = [
  ['evento_7d', 7],
  ['evento_1d', 1],
] as const;

const MIN_ANTES_EVENTO = 30;   // solo para los que tienen hora

/* ═══════════════════════ Aritmética civil ═══════════════════════ */

const dosCifras = (n: number) => String(n).padStart(2, '0');

const partes = (dia: string) => dia.split('-').map(Number) as [number, number, number];

const componer = (anio: number, mes: number, dia: number) =>
  `${anio}-${dosCifras(mes)}-${dosCifras(dia)}`;

/** Día 0 del mes siguiente es el último del mes pedido. `mes` va de 1 a 12. */
const ultimoDiaDelMes = (anio: number, mes: number) =>
  new Date(Date.UTC(anio, mes, 0)).getUTCDate();

/**
 * La regla del 29, 30 y 31, en una línea.
 *
 * Un mensual el 31 no existe en abril; un anual el 29 de febrero no existe en
 * 2027. Se ancla al último día del mes en vez de saltárselo, porque en un
 * sistema de recordatorios el fallo caro es el silencio: quien dice «el 31»
 * quiere decir «a fin de mes». Gemelo de `least(...)` en rachel_ocurre().
 */
const anclar = (dia: number, anio: number, mes: number) =>
  Math.min(dia, ultimoDiaDelMes(anio, mes));

/**
 * Suma días a una fecha civil.
 * Se ancla al mediodía UTC —el mismo truco de agenda-visual.ts—: a medianoche,
 * cualquier desfase negativo devolvería el día anterior.
 */
function sumarDias(dia: string, n: number): string {
  const [a, m, d] = partes(dia);
  const x = new Date(Date.UTC(a, m - 1, d + n, 12));
  return componer(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate());
}

/* ═══════════════════════ Ocurrencias ═══════════════════════ */

/**
 * ¿Este evento cae ese día? Gemelo exacto de `rachel_ocurre()` en SQL.
 *
 * Existen los dos porque Postgres no puede llamar a TypeScript y el dashboard
 * no puede llamar a una Edge Function para pintar una lista. `events_test.ts`
 * fija la regla por escrito para que las dos copias no se separen.
 */
export function ocurreEn(evento: Evento, dia: string): boolean {
  // Nunca antes de la primera fecha: «todos los meses desde noviembre» no
  // incluye septiembre. La comparación de cadenas basta con 'YYYY-MM-DD'.
  if (dia < evento.fecha) return false;

  const [, mesBase, diaBase] = partes(evento.fecha);
  const [anio, mes, dd] = partes(dia);

  switch (evento.repetir) {
    case 'no':      return dia === evento.fecha;
    case 'anual':   return mes === mesBase && dd === anclar(diaBase, anio, mes);
    case 'mensual': return dd === anclar(diaBase, anio, mes);
    default:        return false;
  }
}

/**
 * La siguiente vez que ocurre, contando hoy.
 * Null si ya pasó y no se repite: una fecha muerta no revive.
 */
export function proximaOcurrencia(evento: Evento, hoy: string): Ocurrencia | null {
  if (evento.repetir === 'no') {
    return evento.fecha >= hoy ? { evento, dia: evento.fecha } : null;
  }

  const desde = hoy > evento.fecha ? hoy : evento.fecha;
  const [, mesBase, diaBase] = partes(evento.fecha);
  let [anio, mes] = partes(desde);

  // Dos vueltas bastan: el candidato del periodo en curso, o el del siguiente.
  for (let i = 0; i < 2; i++) {
    const m = evento.repetir === 'anual' ? mesBase : mes;
    const candidato = componer(anio, m, anclar(diaBase, anio, m));
    if (candidato >= desde) return { evento, dia: candidato };

    if (evento.repetir === 'anual') anio++;
    else if (mes === 12) { mes = 1; anio++; }
    else mes++;
  }

  return null;
}

/* ═══════════════════════ Avisos ═══════════════════════ */

/**
 * Cuándo hay que escribirle.
 *
 * Fijos a propósito, no configurables: una semana antes y el día anterior a la
 * hora del resumen diario, y media hora antes si el evento tiene hora. El
 * aviso del MISMO día no está aquí — es el resumen diario, que ya sale a esa
 * hora; encolar un segundo mensaje en el mismo minuto sería duplicarlo.
 *
 * `ahora` descarta los que ya pasaron: un aviso con fecha de ayer no se encola,
 * se pierde, que es lo correcto.
 */
export function instantesDeAviso(
  o: Ocurrencia,
  ajustes: AjustesAviso,
  ahora: Date = new Date(),
): Aviso[] {
  const tz = ajustes.timezone;
  const corte = ahora.getTime();
  const resumen = aMinutos(ajustes.hora_resumen_diario);
  const avisos: Aviso[] = [];

  for (const [tipo, dias] of AVISOS_POR_DIAS) {
    const cuando = aInstante(sumarDias(o.dia, -dias), resumen, tz);
    if (cuando > corte) avisos.push({ tipo, enviar_en: new Date(cuando).toISOString() });
  }

  if (o.evento.hora_inicio) {
    const inicio = aInstante(o.dia, aMinutos(o.evento.hora_inicio), tz);
    const cuando = inicio - MIN_ANTES_EVENTO * 60_000;
    if (cuando > corte) {
      avisos.push({ tipo: 'evento_30min', enviar_en: new Date(cuando).toISOString() });
    }
  }

  return avisos;
}

/**
 * El texto que sale por Telegram.
 *
 * La hora se toma tal cual de `hora_inicio`: ya es hora de pared local, así que
 * convertirla sería dar la vuelta entera para volver al mismo sitio. La fecha
 * sí necesita la zona, porque se formatea desde un instante.
 */
export function redactarAviso(aviso: Aviso, o: Ocurrencia, tz: string): string {
  const titulo = escapar(o.evento.titulo);
  const hora = o.evento.hora_inicio?.slice(0, 5) ?? null;
  const cola = hora ? `, a las ${hora}` : '';

  switch (aviso.tipo) {
    case 'evento_7d':
      return `📅 En una semana: <b>${titulo}</b> — ${fechaLarga(o.dia, tz)}${cola}.`;
    case 'evento_1d':
      return `📅 Mañana: <b>${titulo}</b>${cola}.`;
    case 'evento_30min':
      return `⏰ En 30 minutos: <b>${titulo}</b>${cola}.`;
  }
}

/** 'jueves, 24 de diciembre' a partir de un día civil. Mediodía UTC, otra vez. */
export function fechaLarga(dia: string, tz: string): string {
  return new Date(`${dia}T12:00:00Z`).toLocaleDateString('es-CO', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: tz,
  });
}

/** Días civiles entre dos fechas. Negativo si `hasta` es anterior. */
export function diasEntre(desde: string, hasta: string): number {
  const [a1, m1, d1] = partes(desde);
  const [a2, m2, d2] = partes(hasta);
  return Math.round(
    (Date.UTC(a2, m2 - 1, d2, 12) - Date.UTC(a1, m1 - 1, d1, 12)) / 86_400_000,
  );
}
