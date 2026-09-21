/**
 * Rachel · el horario dibujado para Telegram
 *
 * Formateo puro: sin red, sin base de datos, sin IA. Se le dan filas de agenda
 * o de carga y devuelve el texto y los botones listos para enviar. Mismo
 * criterio que `planner.ts` — así se puede probar en aislamiento, que es la
 * única forma de saber si la rejilla encaja sin tener que mirarla en el móvil.
 *
 * ¿Por qué texto monoespaciado y no una imagen? Porque una imagen exigiría un
 * servicio de render externo: latencia, una dependencia de terceros y los datos
 * de Ethian saliendo a un cuarto sitio. Un <pre> de Telegram se ve alineado en
 * cualquier cliente, llega instantáneo y no cuesta nada.
 *
 * La regla que gobierna todo este archivo: las líneas del <pre> NO pueden
 * pasarse de ANCHO_MAX. Si una se pasa, el cliente de Telegram la parte en dos
 * y la rejilla entera se desalinea, que es peor que no dibujar nada.
 */

import { escapar, type Boton } from './telegram.ts';

/**
 * Caracteres por línea. 34 es conservador a propósito: cabe en un móvil en
 * vertical, que es donde Ethian va a leer esto.
 */
export const ANCHO_MAX = 34;

/** Días que se pueden consultar. El mismo HORIZONTE_DIAS del planificador:
 *  más allá no hay nada planificado que mostrar. */
export const HORIZONTE_DIAS = 14;

/* ═══════════════════════ Tipos ═══════════════════════ */

/** Una fila de `v_agenda_horizonte`. */
export interface FilaAgenda {
  origen: 'fijo' | 'tarea' | 'evento';
  titulo: string;
  contexto: string | null;
  inicio: string;                 // ISO UTC
  fin: string;
  estado: string;
  minutos: number;
}

/** Una fila de `v_carga_semanal`. */
export interface FilaCarga {
  dia: string;                    // 'YYYY-MM-DD'
  horas_agendadas: number;
  horas_fijas: number;
  horas_max_por_dia: number;
  es_hoy: boolean;
  sobrecargado: boolean;
}

export interface Vista {
  texto: string;
  botones: Boton[][];
}

export interface Limites {
  /** Primer día consultable, 'YYYY-MM-DD' local. */
  hoy: string;
  /** Último día consultable. */
  ultimo: string;
}

/* ═══════════════════════ Marcas ═══════════════════════ */

const MARCAS: Record<string, { marca: string; nombre: string }> = {
  fijo:       { marca: '██', nombre: 'clase o turno' },
  // Dos columnas, igual que las demás: así ANCHO_MAX no se mueve.
  evento:     { marca: '◆◆', nombre: 'fecha' },
  sugerido:   { marca: '▒▒', nombre: 'propuesto' },
  confirmado: { marca: '▓▓', nombre: 'aceptado' },
  cumplido:   { marca: '░░', nombre: 'ya trabajado' },
};

// El origen manda sobre el estado: un evento llega con estado 'confirmado' —no
// se propone ni se acepta, simplemente es— y sin esta rama se dibujaría igual
// que un bloque de estudio aceptado.
const marcaDe = (f: FilaAgenda) =>
  MARCAS[f.origen === 'fijo' ? 'fijo' : f.origen === 'evento' ? 'evento' : f.estado]
  ?? MARCAS.sugerido;

/* ═══════════════════════ Formato ═══════════════════════ */

const hhmm = (iso: string, tz: string) =>
  new Date(iso).toLocaleTimeString('es-CO', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz,
  });

/**
 * Convierte 'YYYY-MM-DD' en un instante seguro para formatear.
 *
 * Se ancla al mediodía UTC y no a medianoche: `new Date('2026-09-09')` es
 * medianoche UTC, que en Bogotá (UTC-5) es el día 8 a las 19:00. Formatear eso
 * con la zona daría el día anterior en todas las etiquetas.
 */
const instanteDelDia = (dia: string) => new Date(`${dia}T12:00:00Z`);

/** 'viernes 11 de septiembre'. es-CO intercala una coma tras el día de la
 *  semana; se quita porque no se dice al hablar. */
const nombreLargo = (dia: string, tz: string) =>
  new Intl.DateTimeFormat('es-CO', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: tz,
  }).format(instanteDelDia(dia)).replace(',', '');

/** 'vie 11' — para botones y para la rejilla de la semana. */
const nombreCorto = (dia: string, tz: string) => {
  const dow = new Intl.DateTimeFormat('es-CO', {
    weekday: 'short', timeZone: tz,
  }).format(instanteDelDia(dia)).replace('.', '').slice(0, 3);
  return `${dow} ${dia.slice(8, 10)}`;
};

const mayuscula = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** 1,5 · 3 · 12,5 — con coma decimal y sin el ',0' que no aporta. */
const num = (n: number) =>
  n.toLocaleString('es-CO', { maximumFractionDigits: 1 });

/** 90 → '1h30' · 240 → '4h' · 45 → '45m' */
function duracion(minutos: number): string {
  if (minutos < 60) return `${minutos}m`;
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

/** Corta con puntos suspensivos. Se trunca ANTES de escapar: cortar
 *  '&amp;' por la mitad produciría HTML roto. */
function recortar(texto: string, ancho: number): string {
  const letras = [...texto];
  return letras.length <= ancho
    ? texto
    : `${letras.slice(0, ancho - 1).join('')}…`;
}

/** Rellena a la derecha contando code points, no unidades UTF-16. */
const rellenar = (texto: string, ancho: number) =>
  texto + ' '.repeat(Math.max(0, ancho - [...texto].length));

const sumar = (dia: string, dias: number) => {
  const d = instanteDelDia(dia);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

/** Envuelve la rejilla. Sin filas no emite <pre>: un bloque vacío se ve como
 *  un recuadro roto. */
const rejilla = (lineas: string[]) =>
  lineas.length ? `<pre>${lineas.join('\n')}</pre>` : '';

/* ═══════════════════════ Vista de un día ═══════════════════════ */

/*
 * Reparto del ancho, que tiene que sumar ANCHO_MAX o menos:
 *
 *   08:30 ▒▒ Laboratorio de red…  1h30
 *   └─5─┘ └2┘ └───────19───────┘ └─4─┘   + 3 espacios = 33
 */
const ANCHO_TITULO = 19;
const ANCHO_DURACION = 4;

export function pintarDia(
  dia: string,
  filas: FilaAgenda[],
  tz: string,
  limites?: Limites,
): Vista {
  const orden = [...filas].sort((a, b) => a.inicio.localeCompare(b.inicio));

  const lineas = orden.map((f) => {
    const { marca } = marcaDe(f);
    const titulo = rellenar(recortar(f.titulo, ANCHO_TITULO), ANCHO_TITULO);
    // Escapar al final, cuando el ancho ya está decidido: '&' ocupa una
    // columna en pantalla aunque en el HTML sean cinco caracteres.
    // Una fecha de todo el día dura cero minutos: `0m` en la columna de la
    // derecha se leería como un bloque vacío. 'día' ocupa las mismas cuatro
    // columnas que '1h30'.
    const dura = f.minutos ? duracion(f.minutos) : 'día';
    return `${hhmm(f.inicio, tz)} ${marca} ${escapar(titulo)} ` +
      `${dura.padStart(ANCHO_DURACION)}`;
  });

  const trabajo = orden
    .filter((f) => f.origen === 'tarea')
    .reduce((s, f) => s + f.minutos, 0);
  const fijas = orden
    .filter((f) => f.origen === 'fijo')
    .reduce((s, f) => s + f.minutos, 0);

  const partes = [`<b>📅 ${mayuscula(nombreLargo(dia, tz))}</b>`];

  if (!orden.length) {
    partes.push('Nada agendado ese día.');
  } else {
    // Los eventos no entran en ninguna de las dos sumas de horas —filtran por
    // origen— así que se cuentan aparte: lo que importa de una fecha es que
    // está, no cuánto dura.
    const fechas = orden.filter((f) => f.origen === 'evento').length;

    const resumen: string[] = [];
    if (trabajo) resumen.push(`${num(trabajo / 60)} h de trabajo`);
    if (fijas) resumen.push(`${num(fijas / 60)} h de clases y turnos`);
    if (fechas) resumen.push(`${fechas} ${fechas === 1 ? 'fecha' : 'fechas'}`);
    partes.push(resumen.join(' · '));
    partes.push(rejilla(lineas));

    // Solo se explican las marcas que aparecen: una leyenda con cuatro
    // símbolos de los que se usan dos es ruido.
    const usadas = [...new Set(orden.map((f) => marcaDe(f)))];
    partes.push(usadas.map((m) => `${m.marca} ${m.nombre}`).join(' · '));
  }

  return { texto: partes.join('\n'), botones: botonesDeDia(dia, tz, limites) };
}

function botonesDeDia(dia: string, tz: string, limites?: Limites): Boton[][] {
  const hoy = limites?.hoy ?? diaDeHoy(tz);
  const ultimo = limites?.ultimo ?? sumar(hoy, HORIZONTE_DIAS - 1);

  const navegacion: Boton[] = [];
  const anterior = sumar(dia, -1);
  const siguiente = sumar(dia, 1);

  if (anterior >= hoy) {
    navegacion.push({ texto: `◀ ${nombreCorto(anterior, tz)}`, dato: `ag:${anterior}` });
  }
  if (siguiente <= ultimo) {
    navegacion.push({ texto: `${nombreCorto(siguiente, tz)} ▶`, dato: `ag:${siguiente}` });
  }

  const filas: Boton[][] = [];
  if (navegacion.length) filas.push(navegacion);
  filas.push([{ texto: '📊 Ver la semana', dato: 'ag:sem' }]);
  return filas;
}

/* ═══════════════════════ Vista de la semana ═══════════════════════ */

const ANCHO_BARRA = 10;

/** Barra de ANCHO_BARRA caracteres. Se llena pero nunca crece: un día al 400 %
 *  del tope tiene que seguir ocupando lo mismo que los demás, o la rejilla se
 *  desalinea justo en el día que más importa. */
function barra(fraccion: number): string {
  const lleno = Math.min(ANCHO_BARRA, Math.max(0, Math.round(fraccion * ANCHO_BARRA)));
  return '█'.repeat(lleno) + '░'.repeat(ANCHO_BARRA - lleno);
}

export function pintarSemana(carga: FilaCarga[], tz: string): Vista {
  const orden = [...carga].sort((a, b) => a.dia.localeCompare(b.dia));

  const lineas = orden.map((d) => {
    const tope = d.horas_max_por_dia || 1;
    const ratio = `${num(d.horas_agendadas)}/${num(d.horas_max_por_dia)}`;
    const marcas =
      (d.sobrecargado ? ' ⚠' : '') + (d.es_hoy ? ' ←hoy' : '');
    return `${nombreCorto(d.dia, tz)} ${barra(d.horas_agendadas / tope)} ${ratio}${marcas}`;
  });

  const cabecera = orden.length
    ? `<b>📊 Del ${nombreCorto(orden[0].dia, tz)} al ` +
      `${nombreCorto(orden[orden.length - 1].dia, tz)}</b>`
    : '<b>📊 Tu semana</b>';

  const partes = [cabecera];
  if (!orden.length) {
    partes.push('No tengo datos de carga todavía.');
  } else {
    partes.push(rejilla(lineas));
    partes.push('Horas de trabajo agendado contra tu tope diario.');
  }

  // Filas de cuatro: siete botones seguidos se aprietan y dejan de ser
  // tocables con el pulgar.
  const botones: Boton[][] = [];
  for (let i = 0; i < orden.length; i += 4) {
    botones.push(orden.slice(i, i + 4).map((d) => ({
      texto: nombreCorto(d.dia, tz),
      dato: `ag:${d.dia}`,
    })));
  }

  return { texto: partes.join('\n'), botones };
}

/* ═══════════════════════ Utilidad de fecha ═══════════════════════ */

/** Hoy en la zona de Ethian, 'YYYY-MM-DD'. en-CA ya da ese formato. */
export const diaDeHoy = (tz: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

/** Resuelve lo que pida el modelo: 'hoy', 'manana' o una fecha ya formada. */
export function resolverDia(pedido: string | undefined, tz: string): string {
  const hoy = diaDeHoy(tz);
  const texto = (pedido ?? '').trim().toLowerCase();
  if (!texto || texto === 'hoy') return hoy;
  if (texto === 'manana' || texto === 'mañana') return sumar(hoy, 1);
  return /^\d{4}-\d{2}-\d{2}$/.test(texto) ? texto : hoy;
}
