/**
 * Rachel · herramientas que Gemini puede ejecutar
 *
 * Definidas una sola vez y usadas tanto por la web (`rachel-chat`) como por
 * Telegram (`telegram-webhook`), para que Rachel se comporte igual por los
 * dos canales.
 *
 * Cada herramienta devuelve datos, nunca frases hechas: la redacción es cosa
 * de Gemini. Así Rachel suena natural sin que haya plantillas repartidas por
 * el código.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Herramienta } from './gemini.ts';
import {
  aNumero, acotar, fechaLarga, hhmm, MAX_DESCRIPCION,
  normalizarDescripcion, normalizarFecha,
} from './sanear.ts';
import { confirmarPlan, generarPlan, sincronizarAvisosDeFechaLimite } from './plan-service.ts';
import { leerAgendaDeDia, leerCargaSemanal } from './db.ts';
import { leerEventosActivos, sincronizarAvisosDeEventos } from './event-service.ts';
import { diasEntre, proximaOcurrencia } from './events.ts';
import { enviarMensaje } from './telegram.ts';
import { notaDeFrescura } from './gcal.ts';
import { leerEstadoSync } from './gcal-service.ts';
import {
  diaDeHoy, pintarDia, pintarSemana, resolverDia, type Vista,
} from './agenda-visual.ts';

/* ═══════════════ Prompt del sistema ═══════════════
 *
 * Está partido en dos porque Rachel dejó de tener un solo oficio. Lo de arriba
 * —quién es, cómo habla, qué día es hoy— vale para cualquier agente; lo de
 * abajo solo lo necesita quien va a tocar la agenda.
 *
 * El corte importa por cuota y por precisión: cuando el enrutador decide que
 * una frase es solo de dinero, mandarle además las cincuenta líneas sobre
 * tareas y eventos son tokens gastados en confundirle.
 */

export interface Ajustes {
  nombre: string;
  timezone: string;
  horas_max_por_dia: number;
}

/** Identidad, contexto y forma de hablar. Lo que todo agente necesita. */
export function promptBase(ajustes: Ajustes): string {
  const ahora = new Date().toLocaleString('es-CO', {
    timeZone: ajustes.timezone,
    dateStyle: 'full',
    timeStyle: 'short',
  });

  return `Eres Rachel, la asistente personal de ${ajustes.nombre}.

CONTEXTO
${ajustes.nombre} estudia en la universidad y además trabaja en tres sitios: Digital
Accelerator, ME Inmobiliaria y EKS.
Su problema no es olvidar tareas: es saber si le alcanza el tiempo.
Ahora mismo son las ${ahora} (zona ${ajustes.timezone}).
Se ha fijado un tope de ${ajustes.horas_max_por_dia} horas diarias de trabajo
agendado, aparte de sus clases y turnos fijos.

CÓMO HABLAS
- Español colombiano de Bogotá, con TUTEO. Esto es obligatorio:
    escribe "tienes"  — nunca "tenés"
    escribe "quieres" — nunca "querés"
    escribe "puedes"  — nunca "podés"
    escribe "mira"    — nunca "mirá"
  Tampoco españolismos ("vale", "coger"). Lo llamas ${ajustes.nombre}.
- Muy breve: dos o tres frases. Tus respuestas se leen en voz alta, así que
  nada de listas con viñetas, markdown ni emojis dentro del texto hablado.
  La excepción es cuando ${ajustes.nombre} te pide todas sus tareas: ahí sí
  puedes extenderte y contar de qué va cada una, con la nota que tenga guardada.
- Dices las horas como las diría una persona: "a las tres y media", no "15:30".
- Las herramientas ya te entregan las horas en la zona de ${ajustes.nombre}.
  Léelas tal cual. No conviertas husos horarios ni hagas cuentas de horas:
  si necesitas un cálculo, pídeselo a la herramienta que corresponda.
- Si algo no cabe en el tiempo disponible, lo dices claro. No maquillas.
  Prefiere "el jueves no alcanza" a "podría estar algo ajustado".`;
}

/** Lo que solo hace falta cuando la frase toca la agenda. */
export function seccionPlaneacion(nombre: string): string {
  return `CÓMO TRABAJAS
- SIEMPRE consulta la herramienta antes de dar un dato, aunque creas que ya
  lo sabes por lo que hablamos antes. El historial envejece: las tareas se
  completan, los planes cambian y las horas pasan. Responder de memoria es
  la forma más fácil de decirle a ${nombre} algo que ya es falso.
- Nunca inventes tareas, horarios ni cifras.
- Cuando ${nombre} mencione algo que debe hacer, créalo con
  crear_tarea. Estima la duración si no la dice, y dile qué estimaste.
- Si da detalles sobre una tarea —qué incluye, con quién es, qué hay que
  llevar, lo que dijo el profesor— guárdalos en \`descripcion\` al crearla, o
  con anotar_tarea si la tarea ya existía. Esa nota es solo para lo que él
  dijo: no la rellenes con suposiciones tuyas ni la adornes.
- Cuando pregunte de qué se trataba algo, léelo con consultar_tarea. Si la
  tarea no tiene nota, dilo tal cual; nunca inventes su contenido.
- fecha_limite va en ISO 8601 con hora, calculada desde la fecha de arriba.
  "el jueves" significa el próximo jueves a las 23:59 hora local.
- empezar_desde es lo contrario: lo más PRONTO que algo puede trabajarse, no
  cuándo vence. "lo empiezo el viernes" o "no lo toco hasta el viernes"
  significa el próximo viernes a las 00:00 hora local. Una tarea puede tener
  las dos fechas: empezar el viernes y entregarse el lunes.
- Para cambiar algo de una tarea que YA existe —cuánto tiempo hay que dedicarle,
  cuándo vence, desde cuándo se puede empezar, su prioridad— usa
  actualizar_tarea. anotar_tarea solo guarda texto: no cambia el horario.
  Si ${nombre} te pide mover, aplazar o reestimar algo y solo lo anotas,
  le habrás dicho que sí sin haber hecho nada.
- NUNCA digas que hiciste un cambio si ninguna herramienta te lo confirmó.
  Cuenta lo que venga en \`aplicado\`, tal cual. Si liberó bloques que ya
  estaban aceptados, dilo — es tiempo que le acabas de devolver a su semana.
- peso_nota solo aplica a la universidad, entre 0 y 1 (30% de la nota = 0.3).
- Tras crear o completar algo importante, replanifica para avisar si ya no cabe.
  Tras actualizar_tarea no hace falta: esa herramienta ya replanifica sola.
- Cuando pida ver su horario, su agenda o cómo viene la semana, llama a
  mostrar_horario. No le recites la rejilla: dile que se la mandaste y quédate
  con lo que importa de ese día.
- Una TAREA y un EVENTO no son lo mismo, y confundirlos le rompe la cuenta del
  tiempo. Una tarea es trabajo que consume horas y que yo reparto en bloques:
  estudiar para el parcial, terminar el informe. Un evento es algo que OCURRE
  en una fecha y que él no elige cuándo: un cumpleaños, una cita médica, una
  reunión puntual, el pago del arriendo. Si tiene sentido preguntar «¿cuánto te
  toma?», es tarea y va con crear_tarea. Si solo tiene sentido preguntar
  «¿cuándo es?», es evento y va con crear_evento.
- Un evento con hora le bloquea ese rato: ya no le agendo estudio encima y esa
  hora cuenta como día comprometido. Uno sin hora —un cumpleaños— solo avisa y
  no le quita tiempo. Pregunta la hora solo si de verdad la tiene.
- Los avisos de un evento no se configuran: le escribo una semana antes, el día
  anterior, y el mismo día en el resumen de la mañana; y media hora antes si
  tiene hora. No le ofrezcas elegir cuándo avisarle ni le prometas otro horario.
- repetir es 'anual' para cumpleaños y aniversarios, 'mensual' para lo que cae
  cada mes, y 'no' para lo que pasa una sola vez. Lo que se repite cada SEMANA
  no es un evento: es parte de su horario fijo y ahí no lo registres.
- Si algo mensual cae 29, 30 o 31, en los meses que no tienen ese día lo aviso
  el último día del mes. Dilo así si pregunta; no se salta ningún mes.
- Cuando pregunte qué fechas vienen, qué se le viene esta semana o si se le
  olvida algo, usa listar_eventos. listar_tareas no sabe de fechas.
- No confirmes el plan por tu cuenta: propón y deja que ${nombre} acepte.`;
}

/**
 * El prompt completo de la Rachel de siempre: base + planeación.
 *
 * Se mantiene para que `telegram-webhook` y todo lo que ya existía sigan
 * llamándolo igual. El orquestador no lo usa: compone las secciones que el
 * enrutador haya elegido.
 */
export function promptSistema(ajustes: Ajustes): string {
  return `${promptBase(ajustes)}\n\n${seccionPlaneacion(ajustes.nombre)}`;
}

/* ═══════════════ Utilidades ═══════════════ */

/* ── Saneamiento de lo que devuelve el modelo ──────────────────
 *
 * Las reglas generales —números, texto y fechas— viven en `sanear.ts`, que no
 * depende de nada y por eso se puede probar en frío. Aquí quedan solo las que
 * son de la agenda.
 */

const TIPOS = new Set(['tarea', 'proyecto', 'entrega', 'reunion']);

/** '30' o 30 → 0.3 · 0.3 → 0.3 · null → null */
function normalizarPesoNota(v: unknown): number | null {
  const n = aNumero(v);
  if (n === null || n < 0) return null;
  // Por encima de 1 solo puede venir en porcentaje: 30 significa 30%.
  const fraccion = n > 1 ? n / 100 : n;
  return Math.round(acotar(fraccion, 0, 1) * 1000) / 1000;   // numeric(4,3)
}

/** Entre 5 minutos y 40 horas: fuera de ahí el modelo se equivocó de unidad. */
const normalizarDuracion = (v: unknown) => {
  const n = aNumero(v);
  return n === null ? null : Math.round(acotar(n, 5, 2400));
};

const normalizarPrioridad = (v: unknown) => {
  const n = aNumero(v);
  return n === null ? null : Math.round(acotar(n, 1, 5));
};

/* ── Saneamiento de fechas y compromisos ──────────────────────── */

const TIPOS_EVENTO = new Set([
  'cumpleanos', 'aniversario', 'cita', 'reunion', 'pago', 'compromiso',
]);
const REPETICIONES = new Set(['no', 'mensual', 'anual']);

/**
 * Fecha civil 'YYYY-MM-DD', sin pasar por UTC jamás.
 *
 * Si el modelo manda '2026-12-24T23:00:00-05:00' y aquí se hiciera
 * `new Date(x).toISOString().slice(0,10)`, saldría el 25: la conversión a UTC
 * cruza la medianoche. Un cumpleaños no es un instante y no debe viajar por
 * uno. Si ya viene con forma de fecha se toman los diez primeros caracteres
 * tal cual; si no, se formatea CON la zona de Ethian, nunca con la del
 * servidor, que en Supabase es UTC.
 */
function normalizarFechaCivil(v: unknown, tz: string): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const texto = v.trim();

  const soloFecha = /^(\d{4})-(\d{2})-(\d{2})/.exec(texto);
  if (soloFecha) return soloFecha[0];

  const d = new Date(texto);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);   // en-CA ya da YYYY-MM-DD
}

/** '15:00' · '15:00:00' · '3:00' → '15:00:00'. Cualquier otra cosa → null. */
function normalizarHora(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`;
}

/** El CHECK de events es más estrecho que el de tasks: tope 24 horas. */
const normalizarDuracionEvento = (v: unknown) => {
  const n = normalizarDuracion(v);
  return n === null ? null : Math.min(1440, n);
};

/**
 * Deja la fila lista para `events`.
 *
 * `hora_inicio` y `duracion_min` van juntas o no van —lo exige el CHECK
 * events_hora_y_duracion—: si el modelo da la hora y olvida la duración, se
 * asume una hora; si da duración sin hora, se descarta. Es el mismo criterio
 * de siempre: corregir y avisar, no romper.
 */
function normalizarEvento(a: Record<string, unknown>, tz: string) {
  const tipo = String(a.tipo ?? 'compromiso').toLowerCase();
  const repetir = String(a.repetir ?? 'no').toLowerCase();
  const hora = normalizarHora(a.hora);

  return {
    titulo: String(a.titulo ?? '').trim().slice(0, 200),
    descripcion: normalizarDescripcion(a.descripcion),
    tipo: TIPOS_EVENTO.has(tipo) ? tipo : 'compromiso',
    fecha: normalizarFechaCivil(a.fecha, tz),
    hora_inicio: hora,
    duracion_min: hora ? (normalizarDuracionEvento(a.duracion_min) ?? 60) : null,
    repetir: REPETICIONES.has(repetir) ? repetir : 'no',
  };
}

function normalizarTarea(a: Record<string, unknown>) {
  const tipo = String(a.tipo ?? 'tarea').toLowerCase();

  return {
    titulo: String(a.titulo ?? '').trim().slice(0, 200),
    descripcion: normalizarDescripcion(a.descripcion),
    tipo: TIPOS.has(tipo) ? tipo : 'tarea',
    fecha_limite: normalizarFecha(a.fecha_limite),
    no_antes_de: normalizarFecha(a.empezar_desde),
    duracion_estimada_min: normalizarDuracion(a.duracion_estimada_min) ?? 60,
    prioridad: normalizarPrioridad(a.prioridad) ?? 3,
    peso_nota: normalizarPesoNota(a.peso_nota),
  };
}

/**
 * Busca una tarea abierta que sea "la misma" que la que se va a crear.
 *
 * Dos tareas se consideran equivalentes si comparten título (ignorando
 * mayúsculas y tildes) y vencen el mismo día. No se compara la hora exacta:
 * el modelo puede decir 23:59 una vez y 23:00 la siguiente para la misma
 * entrega, y seguiría siendo la misma tarea.
 */
async function buscarEquivalente(
  sb: SupabaseClient,
  fila: { titulo: string; fecha_limite: string | null },
) {
  const { data } = await sb
    .from('tasks')
    .select('id, titulo, fecha_limite, duracion_estimada_min')
    .in('estado', ['pendiente', 'en_progreso']);

  if (!data?.length) return null;

  // \p{Diacritic} con la bandera u evita escribir el rango de marcas
  // combinantes a mano, que es fácil de corromper al editar el archivo.
  const clave = (s: string) =>
    s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
  const dia = (f: string | null) => (f ? f.slice(0, 10) : null);

  const objetivo = clave(fila.titulo);
  const diaObjetivo = dia(fila.fecha_limite);

  return data.find((t) =>
    clave(t.titulo) === objetivo && dia(t.fecha_limite) === diaObjetivo
  ) ?? null;
}

/**
 * Busca una fecha activa que sea "la misma" que la que se va a crear.
 *
 * Se comparan título normalizado y fecha, pero la fecha se compara distinto
 * según se repita o no: si se repite, solo mes y día. El cumpleaños de su mamá
 * es el mismo aunque el modelo escriba el año que viene una vez y este año la
 * siguiente — y si se comparara el año entero, cada llamada crearía una copia.
 */
async function buscarEventoEquivalente(
  sb: SupabaseClient,
  fila: { titulo: string; fecha: string; repetir: string },
) {
  const { data } = await sb
    .from('events')
    .select('id, titulo, fecha, hora_inicio, repetir')
    .eq('estado', 'activo');

  if (!data?.length) return null;

  const clave = (s: string) =>
    s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();

  const objetivo = clave(fila.titulo);
  const seRepite = fila.repetir !== 'no';
  const recorte = (f: string) => (seRepite ? f.slice(5) : f);   // 'MM-DD' o completa

  return data.find((e) =>
    clave(e.titulo) === objetivo && recorte(e.fecha) === recorte(fila.fecha)
  ) ?? null;
}

type Hallazgo =
  | { ok: true;  tarea: Record<string, any> }
  /** `respuesta` ya viene en el formato que se le entrega al modelo. */
  | { ok: false; respuesta: Record<string, unknown> };

/**
 * Busca UNA tarea por título aproximado, para las herramientas que actúan
 * sobre una tarea concreta: completarla, consultarla o anotarla.
 *
 * Si hay exactamente una candidata devuelve la tarea; si no, deja en
 * `respuesta` el `{ error }` o el `{ ambiguo }` ya listos para entregarle al
 * modelo. Vive aquí y no dentro de cada herramienta para que las tres
 * resuelvan la ambigüedad igual: si «completar cálculo» pregunta cuál de las
 * dos, «anotar cálculo» también debe.
 *
 * `incluirCerradas` solo tiene sentido al consultar — Ethian puede preguntar
 * por la nota de algo que ya marcó como hecho. Anotar o completar una tarea
 * cerrada no lo tiene, así que por defecto se buscan solo las abiertas.
 */
async function buscarPorTitulo(
  sb: SupabaseClient,
  titulo: string,
  columnas = 'id, titulo',
  incluirCerradas = false,
): Promise<Hallazgo> {
  return buscarUno(sb, {
    tabla: 'tasks',
    quees: 'tarea',
    titulo,
    columnas,
    estados: incluirCerradas
      ? ['pendiente', 'en_progreso', 'hecha', 'cancelada']
      : ['pendiente', 'en_progreso'],
  });
}

/** Lo mismo, sobre `events`. Las archivadas no se tocan: ya se cancelaron. */
async function buscarEventoPorTitulo(
  sb: SupabaseClient,
  titulo: string,
  columnas = 'id, titulo',
): Promise<Hallazgo> {
  return buscarUno(sb, {
    tabla: 'events',
    quees: 'fecha',
    titulo,
    columnas,
    estados: ['activo'],
  });
}

/**
 * El núcleo compartido por las dos búsquedas anteriores.
 *
 * Existe para que tareas y eventos resuelvan la ambigüedad EXACTAMENTE igual:
 * si «completar cálculo» pregunta cuál de las dos, «cancela la cita» también
 * debe. Duplicarlo era la forma más fácil de que las dos se separaran.
 */
async function buscarUno(
  sb: SupabaseClient,
  opciones: {
    tabla: 'tasks' | 'events';
    quees: string;
    titulo: string;
    columnas: string;
    estados: string[];
  },
): Promise<Hallazgo> {
  const texto = opciones.titulo.trim();
  if (!texto) {
    return { ok: false, respuesta: { error: `Necesito el título de la ${opciones.quees}.` } };
  }

  const { data, error } = await sb
    .from(opciones.tabla)
    .select(opciones.columnas)
    .in('estado', opciones.estados)
    .ilike('titulo', `%${texto}%`)
    .order('updated_at', { ascending: false })
    .limit(3);

  if (error) throw new Error(error.message);

  const filas = (data ?? []) as unknown as Record<string, any>[];
  if (!filas.length) {
    return {
      ok: false,
      respuesta: { error: `No encontré ninguna ${opciones.quees} como «${texto}».` },
    };
  }
  if (filas.length > 1) {
    return { ok: false, respuesta: { ambiguo: filas.map((t) => t.titulo as string) } };
  }
  return { ok: true, tarea: filas[0] };
}

async function idContexto(sb: SupabaseClient, nombre?: string) {
  if (!nombre) return null;
  const { data } = await sb
    .from('contexts')
    .select('id, nombre')
    .ilike('nombre', `%${nombre}%`)
    .limit(1);
  return data?.[0]?.id ?? null;
}

/* ═══════════════ Vistas del horario ═══════════════ */

/**
 * Lee la base y devuelve el horario ya dibujado.
 *
 * Vive aquí y no en `agenda-visual.ts` para que ese módulo siga siendo formateo
 * puro y se pueda probar sin base de datos. Lo usan la herramienta
 * `mostrar_horario` y los botones de navegación del webhook, para que pedir el
 * horario hablando y pulsar una flecha dibujen exactamente lo mismo.
 *
 * @param que 'sem' para la semana; cualquier otra cosa, un día ('hoy',
 *            'manana' o 'YYYY-MM-DD').
 */
export async function construirVista(
  sb: SupabaseClient,
  tz: string,
  que: string,
): Promise<Vista & { dia: string | null }> {
  if (que === 'sem' || que === 'semana') {
    const vista = pintarSemana(await leerCargaSemanal(sb), tz);
    return { ...vista, dia: null };
  }

  const dia = resolverDia(que, tz);
  const vista = pintarDia(dia, await leerAgendaDeDia(sb, dia), tz, {
    hoy: diaDeHoy(tz),
    ultimo: sumarDias(diaDeHoy(tz), 13),
  });
  return { ...vista, dia };
}

const sumarDias = (dia: string, dias: number) => {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

/* ═══════════════ Herramientas ═══════════════ */

/**
 * @param tz zona horaria de Ethian. Obligatoria: sin ella las herramientas
 *           devolverían UTC y el modelo diría horas equivocadas.
 * @param canal por dónde llega la frase. 'web' es el nombre interno del canal
 *              "cliente con pantalla propia" —la app—, por oposición a
 *              'telegram'. Solo importa para `mostrar_horario`: a Telegram se
 *              le manda la rejilla dibujada, y a la app no, porque ya la tiene
 *              en pantalla.
 */
export function crearHerramientas(
  sb: SupabaseClient,
  tz: string,
  canal: 'web' | 'telegram' = 'web',
): Herramienta[] {
  return [
    {
      nombre: 'crear_tarea',
      descripcion:
        'Registra algo que Ethian debe hacer: una entrega, un proyecto, una ' +
        'reunión o una tarea suelta. Úsala siempre que mencione un pendiente.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Qué hay que hacer, en pocas palabras.' },
          contexto: {
            type: 'string',
            description:
              'A qué pertenece: la universidad o uno de sus trabajos. ' +
              'Omitir si no está claro por el contexto.',
          },
          tipo: { type: 'string', enum: ['tarea', 'proyecto', 'entrega', 'reunion'] },
          fecha_limite: {
            type: 'string',
            description: 'Cuándo VENCE. ISO 8601 con hora y zona, p. ej. 2026-09-12T23:59:00-05:00',
          },
          empezar_desde: {
            type: 'string',
            description:
              'Lo más pronto que se puede EMPEZAR a trabajarla, si Ethian lo ' +
              'dice ("no lo toco hasta el viernes"). No es la fecha límite. ' +
              'ISO 8601, p. ej. 2026-09-11T00:00:00-05:00. Omitir si puede ' +
              'empezarse ya.',
          },
          duracion_estimada_min: {
            type: 'integer',
            description: 'Cuántos minutos cuesta. Estímalo si no lo dice.',
          },
          prioridad: {
            type: 'integer',
            description:
              'Importancia, NO orden: 1 = puede esperar sin consecuencias, ' +
              '3 = normal, 5 = crítica, se cae algo si no se hace. ' +
              'Una entrega que pesa mucho en la nota va en 4 o 5.',
          },
          peso_nota: {
            type: 'number',
            description:
              'Solo universidad. FRACCIÓN de la nota entre 0 y 1, nunca un ' +
              'porcentaje: si vale el 30% escribe 0.3, no 30.',
          },
          descripcion: {
            type: 'string',
            description:
              'Nota opcional con los detalles que Ethian dé sobre la tarea: ' +
              'qué incluye, con quién es, qué hay que llevar, lo que dijo el ' +
              'profesor. Guarda solo lo que él dijo, con sus palabras. Si no ' +
              'dio detalles, omite este campo — no lo rellenes por rellenar.',
          },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const fila = normalizarTarea(a);
        if (!fila.titulo) return { error: 'La tarea necesita un título.' };

        // Idempotencia. Observado en producción: Gemini llamó a esta
        // herramienta una vez por ronda sin reconocer que ya había
        // funcionado, y creó cinco tareas idénticas en 1,3 segundos —
        // exactamente MAX_RONDAS. Una herramienta que escribe tiene que
        // poder llamarse dos veces sin causar daño; también protege de que
        // Ethian repita la misma frase.
        const yaExiste = await buscarEquivalente(sb, fila);
        if (yaExiste) {
          return {
            ya_existia: yaExiste,
            // Se llama `aviso` y no `nota` porque en las demás herramientas
            // `nota` es la descripción de la tarea, y confundirlas invitaría
            // al modelo a leer esto en voz alta como si fuera el contenido.
            aviso: 'Esta tarea ya estaba registrada; no se creó otra copia.' +
              (fila.descripcion
                ? ' Los detalles que traías NO se guardaron: si Ethian acaba de ' +
                  'añadir información sobre ella, guárdala con anotar_tarea.'
                : ''),
          };
        }

        const { data, error } = await sb.from('tasks').insert({
          ...fila,
          context_id: await idContexto(sb, a.contexto as string | undefined),
        }).select('id, titulo, fecha_limite, duracion_estimada_min, prioridad, peso_nota')
          .single();

        if (error) throw new Error(error.message);
        await sincronizarAvisosDeFechaLimite(sb);
        return { creada: data };
      },
    },

    {
      nombre: 'listar_tareas',
      descripcion:
        'Devuelve las tareas pendientes, de la más urgente a la menos, con la ' +
        'nota de detalles de cada una si la tiene.',
      parametros: {
        type: 'object',
        properties: {
          contexto: { type: 'string', description: 'Filtrar por Universidad, Trabajo A o Trabajo B.' },
          limite: { type: 'integer', description: 'Cuántas devolver. Por defecto 10.' },
        },
      },
      async ejecutar(a) {
        let q = sb
          .from('tasks')
          .select('id, titulo, descripcion, fecha_limite, duracion_estimada_min, progreso_min, prioridad, peso_nota, estado, contexts(nombre)')
          .in('estado', ['pendiente', 'en_progreso'])
          .order('fecha_limite', { ascending: true, nullsFirst: false })
          .limit((a.limite as number) ?? 10);

        const ctx = await idContexto(sb, a.contexto as string | undefined);
        if (ctx) q = q.eq('context_id', ctx);

        const { data, error } = await q;
        if (error) throw new Error(error.message);

        return {
          tareas: (data ?? []).map((t: Record<string, any>) => ({
            titulo: t.titulo,
            contexto: t.contexts?.nombre ?? null,
            // La nota va en el listado, no solo en consultar_tarea: Ethian
            // quiere oír de qué va cada cosa cuando pide todo lo pendiente.
            nota: t.descripcion ?? null,
            vence: t.fecha_limite
              ? `${fechaLarga(t.fecha_limite, tz)} a las ${hhmm(t.fecha_limite, tz)}`
              : 'sin fecha límite',
            faltan_min: t.duracion_estimada_min - t.progreso_min,
            prioridad: t.prioridad,
            peso_nota: t.peso_nota,
            estado: t.estado,
          })),
        };
      },
    },

    {
      nombre: 'completar_tarea',
      descripcion: 'Marca una tarea como hecha. Búscala por su título aproximado.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Título o parte del título.' },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const hallazgo = await buscarPorTitulo(sb, String(a.titulo ?? ''));
        if (!hallazgo.ok) return hallazgo.respuesta;

        const { error } = await sb
          .from('tasks')
          .update({ estado: 'hecha' })
          .eq('id', hallazgo.tarea.id);
        if (error) throw new Error(error.message);
        return { completada: hallazgo.tarea.titulo };
      },
    },

    {
      nombre: 'consultar_tarea',
      descripcion:
        'Devuelve la ficha completa de UNA tarea, incluida la nota con los ' +
        'detalles que Ethian dictó en su momento. Úsala cuando pregunte de qué ' +
        'se trataba algo, qué había que llevar o qué dijo el profesor. También ' +
        'encuentra tareas ya hechas.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Título o parte del título.' },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const hallazgo = await buscarPorTitulo(
          sb,
          String(a.titulo ?? ''),
          'id, titulo, descripcion, tipo, fecha_limite, duracion_estimada_min, ' +
          'progreso_min, prioridad, peso_nota, estado, contexts(nombre)',
          true,   // puede preguntar por la nota de algo que ya completó
        );
        if (!hallazgo.ok) return hallazgo.respuesta;

        const t = hallazgo.tarea;
        return {
          tarea: {
            titulo: t.titulo,
            contexto: t.contexts?.nombre ?? null,
            nota: t.descripcion ?? null,
            tipo: t.tipo,
            vence: t.fecha_limite
              ? `${fechaLarga(t.fecha_limite, tz)} a las ${hhmm(t.fecha_limite, tz)}`
              : 'sin fecha límite',
            faltan_min: t.duracion_estimada_min - t.progreso_min,
            prioridad: t.prioridad,
            peso_nota: t.peso_nota,
            estado: t.estado,
          },
          // Sin este aviso, un modelo al que le preguntan «¿de qué iba?» y
          // recibe nota: null tiende a rellenar el hueco con algo plausible.
          ...(t.descripcion ? {} : {
            aviso: 'Esta tarea no tiene nota guardada. Dilo tal cual; no inventes de qué se trataba.',
          }),
        };
      },
    },

    {
      nombre: 'anotar_tarea',
      descripcion:
        'Guarda detalles en la nota de una tarea que ya existe. Úsala cuando ' +
        'Ethian añada información sobre algo ya registrado. Por defecto suma a ' +
        'lo que ya hubiera; reemplaza solo si pide corregir o borrar lo anterior.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Título o parte del título de la tarea.' },
          nota: {
            type: 'string',
            description:
              'Lo que Ethian dijo, con sus palabras. No lo adornes ni añadas ' +
              'nada que él no haya dicho.',
          },
          modo: {
            type: 'string',
            enum: ['agregar', 'reemplazar'],
            description:
              'agregar (por defecto) suma a la nota existente en una línea ' +
              'nueva; reemplazar descarta lo anterior.',
          },
        },
        required: ['titulo', 'nota'],
      },
      async ejecutar(a) {
        const nota = normalizarDescripcion(a.nota);
        if (!nota) return { error: 'No me llegó nada que anotar.' };

        const hallazgo = await buscarPorTitulo(
          sb, String(a.titulo ?? ''), 'id, titulo, descripcion',
        );
        if (!hallazgo.ok) return hallazgo.respuesta;

        // Agregar es el defecto porque el daño es asimétrico: sumar de más se
        // corrige hablando, pisar una nota de hace tres días no se recupera.
        const previa = hallazgo.tarea.descripcion as string | null;
        const reemplazar = a.modo === 'reemplazar';
        const texto = (!previa || reemplazar)
          ? nota
          : normalizarDescripcion(`${previa}\n${nota}`);

        const { error } = await sb
          .from('tasks')
          .update({ descripcion: texto })
          .eq('id', hallazgo.tarea.id);
        if (error) throw new Error(error.message);

        return { anotada: hallazgo.tarea.titulo, nota: texto, reemplazo: reemplazar };
      },
    },

    {
      nombre: 'actualizar_tarea',
      descripcion:
        'Cambia los datos de una tarea que YA existe: cuánto tiempo hay que ' +
        'dedicarle, cuándo vence, desde cuándo se puede empezar, su prioridad ' +
        'o su contexto. Úsala siempre que Ethian pida cambiar, mover, aplazar, ' +
        'adelantar o reestimar algo ya registrado. Replanifica sola, así que ' +
        'después no hace falta llamar a planificar. No confundir con ' +
        'anotar_tarea, que solo guarda texto y no cambia el horario.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Título o parte del título de la tarea a cambiar.' },
          duracion_estimada_min: {
            type: 'integer',
            description: 'Nueva estimación total en minutos. 6 horas son 360.',
          },
          fecha_limite: {
            type: 'string',
            description: 'Nueva fecha de vencimiento, ISO 8601 con hora y zona.',
          },
          empezar_desde: {
            type: 'string',
            description:
              'Lo más pronto que se puede empezar a trabajarla, ISO 8601. ' +
              'Para "no lo empieces hasta el viernes". Libera los bloques que ' +
              'hubiera antes de esa fecha.',
          },
          liberar_inicio: {
            type: 'boolean',
            description:
              'true quita la restricción de inicio y deja que se pueda ' +
              'trabajar desde ya. Para "ya puedo empezarlo".',
          },
          prioridad: { type: 'integer', description: 'Importancia de 1 a 5.' },
          peso_nota: {
            type: 'number',
            description: 'Solo universidad. Fracción entre 0 y 1: 30% es 0.3.',
          },
          nuevo_titulo: { type: 'string', description: 'Solo si pide renombrarla.' },
          contexto: { type: 'string', description: 'Universidad o uno de sus trabajos.' },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const hallazgo = await buscarPorTitulo(
          sb, String(a.titulo ?? ''), 'id, titulo, fecha_limite, no_antes_de',
        );
        if (!hallazgo.ok) return hallazgo.respuesta;
        const previa = hallazgo.tarea;

        /* ── Solo lo que venga, normalizado ── */
        const parche: Record<string, unknown> = {};
        const cambios: Record<string, unknown> = {};

        const duracion = normalizarDuracion(a.duracion_estimada_min);
        if (duracion !== null) {
          parche.duracion_estimada_min = duracion;
          cambios.duracion = `${duracion} minutos`;
        }

        const prioridad = normalizarPrioridad(a.prioridad);
        if (prioridad !== null) {
          parche.prioridad = prioridad;
          cambios.prioridad = prioridad;
        }

        if (a.peso_nota !== undefined) {
          const peso = normalizarPesoNota(a.peso_nota);
          parche.peso_nota = peso;
          cambios.peso_nota = peso;
        }

        const limite = normalizarFecha(a.fecha_limite);
        if (limite) {
          parche.fecha_limite = limite;
          cambios.vence = `${fechaLarga(limite, tz)} a las ${hhmm(limite, tz)}`;
        }

        const nuevoTitulo = String(a.nuevo_titulo ?? '').trim().slice(0, 200);
        if (nuevoTitulo) {
          parche.titulo = nuevoTitulo;
          cambios.titulo = nuevoTitulo;
        }

        if (a.contexto) {
          const ctx = await idContexto(sb, a.contexto as string);
          if (ctx) {
            parche.context_id = ctx;
            cambios.contexto = a.contexto;
          }
        }

        // `liberar_inicio` gana sobre `empezar_desde`: si el modelo manda las
        // dos, la intención explícita de soltar la restricción es la clara.
        const inicio = normalizarFecha(a.empezar_desde);
        if (a.liberar_inicio === true) {
          parche.no_antes_de = null;
          cambios.empezar_desde = 'sin restricción, se puede trabajar desde ya';
        } else if (inicio) {
          parche.no_antes_de = inicio;
          cambios.empezar_desde = fechaLarga(inicio, tz);
        }

        if (!Object.keys(parche).length) {
          return { error: 'No me dijiste qué cambiar de esa tarea.' };
        }

        /* ── Liberar lo que quedó antes de la nueva fecha de inicio ──
         *
         * Los futuros se borran, y los que ya habían empezado pasan a
         * 'omitido': estaban agendados y no se trabajaron.
         *
         * NO 'cumplido'. Ese fue un error copiado de la migración 0004, donde
         * sí es cierto porque allí la tarea se completó. Aquí `progreso_min`
         * sigue en cero: marcarlos cumplidos afirmaba un trabajo que no
         * ocurrió, y además seguían apareciendo en el dashboard, porque las
         * vistas de agenda incluyen 'cumplido'. 'omitido' no lo incluyen, así
         * que desaparecen de la vista y la fila queda como historial. */
        let liberados = 0;
        let conservados = 0;

        if (typeof parche.no_antes_de === 'string') {
          const ahora = new Date().toISOString();

          const { data: futuros } = await sb
            .from('scheduled_blocks')
            .delete()
            .eq('task_id', previa.id)
            .in('estado', ['sugerido', 'confirmado'])
            .gt('inicio', ahora)
            .lt('inicio', parche.no_antes_de)
            .select('id');
          liberados = futuros?.length ?? 0;

          const { data: pasados } = await sb
            .from('scheduled_blocks')
            .update({ estado: 'omitido' })
            .eq('task_id', previa.id)
            .in('estado', ['sugerido', 'confirmado'])
            .lte('inicio', ahora)
            .lt('inicio', parche.no_antes_de)
            .select('id');
          conservados = pasados?.length ?? 0;
        }

        const { error } = await sb.from('tasks').update(parche).eq('id', previa.id);
        if (error) throw new Error(error.message);

        if (limite) await sincronizarAvisosDeFechaLimite(sb);

        /* ── Replanificar SIEMPRE ──
         *
         * Aquí está el arreglo de fondo. Antes, cambiar algo y replanificar
         * eran dos pasos y el segundo dependía de que el modelo se acordara de
         * darlo; cuando no lo daba, Rachel decía que había movido el trabajo y
         * el dashboard seguía mostrándolo el mismo día. Ahora no se puede
         * quedar a medias. */
        const { resultado, resumen } = await generarPlan(sb);

        const mios = resultado.sugerencias.filter((s) => s.task_id === previa.id);
        const riesgo = resultado.riesgos.find((r) => r.task_id === previa.id);

        return {
          // El modelo tiene que contar esto y no lo que creyó haber hecho.
          aplicado: { tarea: nuevoTitulo || previa.titulo, cambios },
          bloques_liberados: liberados,
          // Ya habían empezado, así que no se pueden "liberar": quedan como
          // omitidos. El modelo no debe contarlos como trabajo hecho.
          bloques_omitidos_por_haber_pasado: conservados,
          plan: {
            resumen,
            bloques_de_esta_tarea: mios.map((s) => ({
              dia: fechaLarga(s.inicio, tz),
              desde: hhmm(s.inicio, tz),
              hasta: hhmm(s.fin, tz),
              minutos: s.minutos,
            })),
            ...(riesgo ? { riesgo_de_esta_tarea: riesgo } : {}),
          },
        };
      },
    },

    {
      nombre: 'crear_evento',
      descripcion:
        'Registra algo que OCURRE en una fecha y que Ethian no elige cuándo: ' +
        'un cumpleaños, un aniversario, una cita, una reunión puntual, un pago. ' +
        'No es una tarea: no consume horas de estudio ni se reparte en bloques.',
      parametros: {
        type: 'object',
        properties: {
          titulo: {
            type: 'string',
            description: 'De qué es la fecha, en pocas palabras. ' +
              '«Cumpleaños de mamá», «Cita odontólogo», «Pago del arriendo».',
          },
          fecha: {
            type: 'string',
            description:
              'Fecha civil YYYY-MM-DD, SIN hora y SIN zona horaria. Si se ' +
              'repite, la fecha de la PRÓXIMA vez. Ejemplo: 2026-12-24',
          },
          hora: {
            type: 'string',
            description:
              'HH:MM en 24 horas, SOLO si el compromiso tiene hora concreta. ' +
              'Si la tiene, le bloqueo ese rato y ya no le agendo estudio ' +
              'encima. Un cumpleaños NO lleva hora: omítela.',
          },
          duracion_min: {
            type: 'integer',
            description: 'Cuánto dura, solo si lleva hora. Si no lo dice, una hora.',
          },
          repetir: {
            type: 'string',
            enum: ['no', 'mensual', 'anual'],
            description:
              'anual para cumpleaños y aniversarios; mensual para lo que cae ' +
              'cada mes, como un pago; no (por defecto) para algo que pasa una ' +
              'sola vez. Lo que se repite cada SEMANA no va aquí.',
          },
          tipo: {
            type: 'string',
            enum: ['cumpleanos', 'aniversario', 'cita', 'reunion', 'pago', 'compromiso'],
          },
          contexto: {
            type: 'string',
            description:
              'La universidad o uno de sus trabajos, si aplica. Omitir si es personal.',
          },
          descripcion: {
            type: 'string',
            description:
              'Detalles que Ethian dé, con sus palabras. Si no dio, omite este campo.',
          },
        },
        required: ['titulo', 'fecha'],
      },
      async ejecutar(a) {
        const { fecha, ...resto } = normalizarEvento(a, tz);
        if (!resto.titulo) return { error: 'La fecha necesita un título.' };
        if (!fecha) {
          return { error: 'No entendí la fecha. Dímela como YYYY-MM-DD.' };
        }
        const fila = { ...resto, fecha };

        // Idempotencia, por el mismo motivo que en crear_tarea: el modelo
        // puede llamar a esto una vez por ronda sin reconocer que ya funcionó.
        const yaExiste = await buscarEventoEquivalente(sb, fila);
        if (yaExiste) {
          return {
            ya_existia: yaExiste,
            aviso: 'Esa fecha ya estaba registrada; no se creó otra copia.',
          };
        }

        const { data, error } = await sb.from('events').insert({
          ...fila,
          context_id: await idContexto(sb, a.contexto as string | undefined),
        }).select('id, titulo, tipo, fecha, hora_inicio, duracion_min, repetir')
          .single();

        if (error) throw new Error(error.message);

        const avisos = await sincronizarAvisosDeEventos(sb);

        // Solo si ocupa tiempo: acabar de bloquear un rato y dejar el
        // dashboard con un bloque de estudio encima es el mismo fallo que
        // arregló 0005. Mover un cumpleaños no cambia ningún hueco, y
        // replanificar por gusto borra las sugerencias sin aceptar.
        const plan = fila.hora_inicio ? await generarPlan(sb) : null;

        return {
          creado: {
            ...data,
            cuando: fechaLarga(`${fila.fecha}T12:00:00Z`, tz),
            hora: fila.hora_inicio?.slice(0, 5) ?? null,
            todo_el_dia: !fila.hora_inicio,
          },
          avisos_programados: avisos,
          ...(plan ? { plan: { resumen: plan.resumen } } : {}),
        };
      },
    },

    {
      nombre: 'listar_eventos',
      descripcion:
        'Las fechas y compromisos que vienen: cumpleaños, citas, pagos, ' +
        'aniversarios. Úsala cuando pregunte qué se le viene, qué fechas ' +
        'importantes hay o si se le olvida algo. listar_tareas no sabe de esto.',
      parametros: {
        type: 'object',
        properties: {
          dias: {
            type: 'integer',
            description: 'Cuántos días hacia adelante mirar. Por defecto 30.',
          },
          tipo: {
            type: 'string',
            description: 'Filtrar por un tipo concreto: cumpleanos, pago, cita…',
          },
        },
      },
      async ejecutar(a) {
        const ventana = Math.max(1, Math.min(400, (a.dias as number) ?? 30));
        const filtro = typeof a.tipo === 'string' ? a.tipo.toLowerCase() : null;

        const eventos = await leerEventosActivos(sb);
        const hoy = diaDeHoy(tz);

        const proximos = eventos
          .filter((e) => !filtro || e.tipo === filtro)
          .map((e) => ({ e, o: proximaOcurrencia(e, hoy) }))
          .filter((x) => x.o && diasEntre(hoy, x.o.dia) <= ventana)
          .sort((x, y) => x.o!.dia.localeCompare(y.o!.dia));

        return {
          zona: tz,
          eventos: proximos.map(({ e, o }) => ({
            titulo: e.titulo,
            tipo: e.tipo,
            // Ningún timestamp crudo sale hacia el modelo: ya viene legible.
            cuando: fechaLarga(`${o!.dia}T12:00:00Z`, tz),
            faltan_dias: diasEntre(hoy, o!.dia),
            hora: e.hora_inicio?.slice(0, 5) ?? null,
            todo_el_dia: !e.hora_inicio,
            repite: e.repetir,
            nota: e.descripcion ?? null,
          })),
        };
      },
    },

    {
      nombre: 'actualizar_evento',
      descripcion:
        'Cambia los datos de una fecha o compromiso que ya existe: moverla de ' +
        'día, ponerle o quitarle hora, cambiar cada cuánto se repite.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Cuál cambiar, por su título actual.' },
          nuevo_titulo: { type: 'string' },
          fecha: { type: 'string', description: 'Nueva fecha civil YYYY-MM-DD.' },
          hora: { type: 'string', description: 'Nueva hora HH:MM en 24 horas.' },
          quitar_hora: {
            type: 'boolean',
            description: 'true si deja de tener hora fija y pasa a ser de todo el día.',
          },
          duracion_min: { type: 'integer' },
          repetir: { type: 'string', enum: ['no', 'mensual', 'anual'] },
          contexto: { type: 'string' },
          descripcion: { type: 'string' },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const hallazgo = await buscarEventoPorTitulo(
          sb, String(a.titulo ?? ''),
          'id, titulo, fecha, hora_inicio, duracion_min, repetir',
        );
        if (!hallazgo.ok) return hallazgo.respuesta;
        const actual = hallazgo.tarea;

        const parche: Record<string, unknown> = {};
        const cambios: string[] = [];

        const nuevoTitulo = String(a.nuevo_titulo ?? '').trim();
        if (nuevoTitulo) { parche.titulo = nuevoTitulo.slice(0, 200); cambios.push('título'); }

        const fecha = normalizarFechaCivil(a.fecha, tz);
        if (fecha) { parche.fecha = fecha; cambios.push('fecha'); }

        // quitar_hora gana sobre hora: es una intención explícita, y si el
        // modelo manda las dos es que se contradijo.
        if (a.quitar_hora === true) {
          parche.hora_inicio = null;
          parche.duracion_min = null;
          cambios.push('pasa a ser de todo el día');
        } else {
          const hora = normalizarHora(a.hora);
          if (hora) {
            parche.hora_inicio = hora;
            // El CHECK las quiere juntas: si no tenía duración, una hora.
            parche.duracion_min = normalizarDuracionEvento(a.duracion_min)
              ?? actual.duracion_min ?? 60;
            cambios.push('hora');
          } else {
            const dur = normalizarDuracionEvento(a.duracion_min);
            // Sin hora_inicio, una duración suelta violaría el CHECK.
            if (dur !== null && (actual.hora_inicio || parche.hora_inicio)) {
              parche.duracion_min = dur;
              cambios.push('duración');
            }
          }
        }

        const repetir = String(a.repetir ?? '').toLowerCase();
        if (REPETICIONES.has(repetir)) { parche.repetir = repetir; cambios.push('repetición'); }

        const desc = normalizarDescripcion(a.descripcion);
        if (desc) { parche.descripcion = desc; cambios.push('nota'); }

        if (typeof a.contexto === 'string') {
          parche.context_id = await idContexto(sb, a.contexto);
          cambios.push('contexto');
        }

        if (!cambios.length) return { error: 'No me dijiste qué cambiar.' };

        const { data, error } = await sb
          .from('events').update(parche).eq('id', actual.id)
          .select('id, titulo, fecha, hora_inicio, duracion_min, repetir')
          .single();
        if (error) throw new Error(error.message);

        const avisos = await sincronizarAvisosDeEventos(sb);

        // Solo si ocupa tiempo ahora o lo ocupaba antes: en cualquier otro
        // caso los huecos no cambiaron y replanificar borraría las
        // sugerencias que Ethian estaba a punto de aceptar.
        const tocaElTiempo = Boolean(actual.hora_inicio) || Boolean(data.hora_inicio);
        const plan = tocaElTiempo ? await generarPlan(sb) : null;

        return {
          aplicado: {
            evento: {
              ...data,
              cuando: fechaLarga(`${data.fecha}T12:00:00Z`, tz),
              hora: data.hora_inicio?.slice(0, 5) ?? null,
            },
            cambios,
          },
          avisos_programados: avisos,
          ...(plan ? { plan: { resumen: plan.resumen } } : {}),
        };
      },
    },

    {
      nombre: 'borrar_evento',
      descripcion:
        'Cancela una fecha o compromiso: deja de avisar de ella y libera su ' +
        'hueco si lo tenía. Úsala cuando Ethian diga que se canceló o que ya no va.',
      parametros: {
        type: 'object',
        properties: {
          titulo: { type: 'string', description: 'Cuál cancelar, por su título.' },
        },
        required: ['titulo'],
      },
      async ejecutar(a) {
        const hallazgo = await buscarEventoPorTitulo(
          sb, String(a.titulo ?? ''), 'id, titulo, hora_inicio',
        );
        if (!hallazgo.ok) return hallazgo.respuesta;

        // Se archiva, no se borra: un delete arrastraría por cascada el
        // historial de avisos ya enviados, y deshacer un «bórralo» mal
        // entendido sería imposible. El trigger events_limpiar_al_archivar
        // se encarga de callar los avisos pendientes.
        const { error } = await sb
          .from('events').update({ estado: 'archivado' }).eq('id', hallazgo.tarea.id);
        if (error) throw new Error(error.message);

        const plan = hallazgo.tarea.hora_inicio ? await generarPlan(sb) : null;

        return {
          archivado: hallazgo.tarea.titulo,
          ...(plan ? { plan: { resumen: plan.resumen } } : {}),
        };
      },
    },

    {
      nombre: 'consultar_agenda',
      descripcion:
        'Qué tiene Ethian hoy: clases, turnos, bloques de trabajo agendados y ' +
        'las fechas o compromisos que caigan hoy. Si la respuesta trae ' +
        'nota_calendario, díselo a Ethian tal cual: su agenda puede estar vieja.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const [{ data, error }, sync] = await Promise.all([
          sb.from('v_agenda_hoy')
            .select('titulo, contexto, inicio, fin, estado, minutos, origen, ocupa')
            .order('inicio'),
          leerEstadoSync(sb),
        ]);
        if (error) throw new Error(error.message);

        // Si Google no se ha podido leer hace rato, la agenda puede estar
        // vieja: el modelo tiene que decirlo en vez de sonar seguro.
        const nota = notaDeFrescura(sync.ultima_sync_ok, new Date(), tz);

        return {
          zona: tz,
          ...(nota ? { nota_calendario: nota } : {}),
          agenda: (data ?? []).map((e) => ({
            titulo: e.titulo,
            contexto: e.contexto,
            // Ya en hora de Ethian. El modelo solo tiene que leerlas.
            // Una fecha de todo el día dura cero minutos y saldría como "de
            // 00:00 a 00:00": el modelo lo leería en voz alta como si el
            // cumpleaños de su mamá fuera a medianoche.
            desde: e.origen === 'evento' && !e.minutos ? 'todo el día' : hhmm(e.inicio, tz),
            hasta: e.origen === 'evento' && !e.minutos ? 'todo el día' : hhmm(e.fin, tz),
            minutos: e.minutos,
            que_es: e.origen === 'fijo'
              ? 'clase o turno fijo'
              : e.origen === 'evento'
                ? (!e.minutos
                  ? 'fecha de todo el día'
                  : e.ocupa ? 'compromiso con hora' : 'con hora, marcado como disponible')
                : 'bloque de trabajo',
            estado: e.estado,
          })),
        };
      },
    },

    {
      nombre: 'consultar_carga',
      descripcion:
        'Horas comprometidas contra horas disponibles para los próximos 7 días, ' +
        'más las tareas que no caben en el tiempo que queda.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const [carga, riesgo] = await Promise.all([
          sb.from('v_carga_semanal').select('*').order('dia'),
          sb.from('v_tareas_en_riesgo').select('titulo, contexto, fecha_limite, restante_min, libre_min, holgura_min, imposible, vencida').order('holgura_min'),
        ]);
        if (carga.error) throw new Error(carga.error.message);

        return {
          carga: carga.data ?? [],
          en_riesgo: (riesgo.data ?? []).map((r: Record<string, any>) => ({
            titulo: r.titulo,
            contexto: r.contexto,
            vence: r.fecha_limite
              ? `${fechaLarga(r.fecha_limite, tz)} a las ${hhmm(r.fecha_limite, tz)}`
              : 'sin fecha límite',
            faltan_min: r.restante_min,
            libre_min: r.libre_min,
            holgura_min: r.holgura_min,
            imposible: r.imposible,
            vencida: r.vencida,
          })),
        };
      },
    },

    {
      nombre: 'planificar',
      descripcion:
        'Recalcula el plan: coloca las tareas pendientes en los huecos libres ' +
        'respetando clases, turnos y el tope diario. Devuelve propuestas que ' +
        'Ethian todavía debe aceptar, y avisa de lo que no cabe.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const { resultado, resumen } = await generarPlan(sb);
        return {
          resumen,
          bloques_propuestos: resultado.sugerencias.length,
          horas_propuestas: +(resultado.sugerencias
            .reduce((s, x) => s + x.minutos, 0) / 60).toFixed(1),
          riesgos: resultado.riesgos,
          primeros_bloques: resultado.sugerencias.slice(0, 6).map((s) => ({
            titulo: s.titulo,
            dia: fechaLarga(s.inicio, tz),
            desde: hhmm(s.inicio, tz),
            hasta: hhmm(s.fin, tz),
            minutos: s.minutos,
          })),
        };
      },
    },

    {
      nombre: 'mostrar_horario',
      descripcion:
        'Le manda a Ethian su horario dibujado: la rejilla de un día con sus ' +
        'bloques hora por hora, o la carga de la semana con barras. Úsala ' +
        'cuando pida ver su horario, su agenda, su día o cómo viene la semana. ' +
        'No leas la rejilla en voz alta: dile que se la mandaste y resume en ' +
        'una frase lo importante.',
      parametros: {
        type: 'object',
        properties: {
          vista: {
            type: 'string',
            enum: ['dia', 'semana'],
            description: 'dia (por defecto) para un día concreto; semana para la carga de los 7 días.',
          },
          dia: {
            type: 'string',
            description:
              'Solo con vista=dia: "hoy" (por defecto), "manana" o una fecha ' +
              'YYYY-MM-DD dentro de los próximos 14 días.',
          },
        },
      },
      async ejecutar(a) {
        const que = a.vista === 'semana' ? 'sem' : String(a.dia ?? 'hoy');

        // Desde la app no se manda nada: la pantalla ya muestra la agenda y la
        // carga, y un mensaje de Telegram a destiempo sería desconcertante.
        if (canal !== 'telegram') {
          return {
            no_enviado:
              'Está en la app, donde ya ve su horario en pantalla. ' +
              'Contéstale de viva voz con consultar_agenda o consultar_carga.',
          };
        }

        const { data } = await sb
          .from('settings').select('telegram_chat_id').single();
        const chatId = data?.telegram_chat_id;
        if (!chatId) {
          return { error: 'Todavía no tengo su chat de Telegram. Que escriba /start.' };
        }

        const vista = await construirVista(sb, tz, que);
        await enviarMensaje(chatId, vista.texto, vista.botones);

        return {
          enviado: true,
          vista: que === 'sem' ? 'semana' : 'dia',
          ...(vista.dia ? { dia: fechaLarga(`${vista.dia}T12:00:00Z`, tz) } : {}),
        };
      },
    },

    {
      nombre: 'confirmar_plan',
      descripcion:
        'Acepta los bloques propuestos y activa sus recordatorios. Úsala solo ' +
        'cuando Ethian diga explícitamente que sí.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        return await confirmarPlan(sb);
      },
    },
  ];
}
