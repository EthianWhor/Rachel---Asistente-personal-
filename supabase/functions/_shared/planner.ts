/**
 * Rachel · el planificador
 *
 * Función pura y determinista: sin red, sin base de datos, sin IA. Se le dan
 * tareas, horarios fijos y ajustes; devuelve bloques sugeridos y riesgos.
 *
 * ¿Por qué NO lo hace Gemini? Porque los modelos de lenguaje razonan mal con
 * aritmética de horarios: se les solapan bloques, se les pierden minutos y no
 * son reproducibles. Y porque cada replanificación costaría cuota. Rachel
 * *entiende* con IA y *calcula* con código.
 *
 * Estrategia: earliest-deadline-first ponderado por importancia, troceando en
 * bloques de máximo 90 minutos con descanso, respetando el tope diario que
 * Ethian se fijó. Si algo no cabe, se dice — no se finge que cabe.
 */

/* ═══════════════════════ Tipos ═══════════════════════ */

export interface Tarea {
  id: string;
  titulo: string;
  contexto?: string | null;
  fecha_limite: string | null;
  duracion_estimada_min: number;
  progreso_min: number;
  prioridad: number;              // 1..5
  peso_nota: number | null;       // 0..1, null en trabajo
  /**
   * Lo más pronto que se puede trabajar esta tarea. Null = se puede empezar ya.
   *
   * Es una cota INFERIOR, y hasta ahora el planificador solo entendía de cotas
   * superiores: sabía cuándo algo vencía, nunca cuándo podía empezar. Sin esto,
   * «el laboratorio lo empiezo el viernes» no se podía representar y el trabajo
   * acababa agendado para hoy.
   */
  no_antes_de?: string | null;
}

export interface BloqueFijo {
  dia_semana: number;             // 0 = domingo
  hora_inicio: string;            // 'HH:MM:SS'
  hora_fin: string;
  valido_desde: string;           // 'YYYY-MM-DD'
  valido_hasta: string | null;
}

export interface Ocupado {
  inicio: string;                 // ISO
  fin: string;
  /**
   * De qué tarea es este bloque, si es de alguna.
   *
   * No sirve solo para saber qué espacio está tomado: sirve para saber que ESA
   * tarea ya tiene esos minutos cubiertos. Sin este dato, el planificador veía
   * un bloque confirmado como "hueco ocupado" y nada más, así que volvía a
   * agendar la tarea entera al lado. Un laboratorio de 6 horas acabó con 20
   * horas en el calendario por eso.
   */
  task_id?: string | null;
  /**
   * Si este tiempo gasta la cuota diaria de trabajo autónomo.
   *
   * Por defecto sí: un bloque confirmado es trabajo que Ethian se comprometió a
   * hacer, y cuenta contra `horas_max_por_dia`. Un compromiso con hora —una
   * cita, una reunión— no: quita el hueco, pero no es estudio, exactamente
   * igual que una clase, que nunca contó contra ese tope. Contarlo dejaría a
   * Ethian con una hora de estudio el día que va al odontólogo.
   *
   * Es el mismo criterio que usa v_carga_semanal, donde los eventos con hora
   * suman a `horas_fijas` y no a `horas_agendadas`.
   */
  cuenta_en_tope?: boolean;
}

export interface Ajustes {
  timezone: string;
  /** Cuándo está despierto Ethian. Mide qué parte de su día está ocupada. */
  hora_despertar: string;         // 'HH:MM:SS'
  hora_dormir: string;
  /**
   * Ventana en la que Rachel puede colocar trabajo autónomo. Es más estrecha
   * que la de vigilia a propósito: Ethian tiene clase a las 07:00 los martes,
   * pero no quiere que le agenden estudio a esa hora.
   */
  hora_min_agenda?: string;
  hora_max_agenda?: string;
  horas_max_por_dia: number;
}

export interface Sugerencia {
  task_id: string;
  titulo: string;
  inicio: string;                 // ISO UTC
  fin: string;
  minutos: number;
}

export interface Riesgo {
  task_id: string;
  titulo: string;
  restante_min: number;
  disponible_min: number;
  holgura_min: number;
  motivo: 'sin_tiempo' | 'vencida' | 'sin_fecha' | 'ventana_imposible';
}

export interface Resultado {
  sugerencias: Sugerencia[];
  riesgos: Riesgo[];
  /** Horas asignadas por día local, para detectar sobrecarga. */
  cargaPorDia: Record<string, number>;
}

/* ═══════════════════════ Parámetros ═══════════════════════ */

const BLOQUE_MAX_MIN = 90;    // nadie rinde 4 horas seguidas
const BLOQUE_MIN_MIN = 25;    // por debajo de esto no vale la pena sentarse
const DESCANSO_MIN = 15;
const HORIZONTE_DIAS = 14;
const COLCHON_MIN = 10;       // no agendar algo que empieza "ya mismo"

/* ═══════════════════════ Zona horaria ═══════════════════════ */

/**
 * Minutos de desfase de una zona respecto a UTC en un instante dado.
 * Se calcula con Intl para no depender de librerías ni de que el servidor
 * tenga la zona correcta. Colombia no usa horario de verano, pero esto
 * funciona igual donde sí.
 */
function desfase(instante: Date, tz: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p: Record<string, string> = {};
  for (const parte of fmt.formatToParts(instante)) p[parte.type] = parte.value;
  // 'hour' puede venir como '24' a medianoche en algunos entornos.
  const hora = Number(p.hour) % 24;
  const comoSiFueraUTC = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    hora, Number(p.minute), Number(p.second),
  );
  return (comoSiFueraUTC - instante.getTime()) / 60000;
}

/**
 * Fecha local 'YYYY-MM-DD' de un instante.
 *
 * Se exporta, igual que `aInstante` y `aMinutos`, para que `events.ts` no
 * tenga que rehacerla: la aritmética de zona horaria con Intl tiene que
 * existir una sola vez, es el código más fácil de copiar mal.
 */
export function fechaLocal(instante: Date, tz: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return fmt.format(instante);   // en-CA ya da YYYY-MM-DD
}

/** Día de la semana local (0 = domingo). */
export function diaSemanaLocal(instante: Date, tz: string): number {
  const nombre = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short',
  }).format(instante);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(nombre);
}

/** Convierte una hora de pared local ('YYYY-MM-DD' + minutos) a instante UTC. */
export function aInstante(fecha: string, minutosDelDia: number, tz: string): number {
  const [a, m, d] = fecha.split('-').map(Number);
  const ingenuo = Date.UTC(a, m - 1, d, 0, minutosDelDia);
  // Una pasada basta: el desfase apenas cambia dentro del mismo día.
  const off = desfase(new Date(ingenuo), tz);
  return ingenuo - off * 60000;
}

export const aMinutos = (hhmmss: string): number => {
  const [h, m] = hhmmss.split(':').map(Number);
  return h * 60 + m;
};

/* ═══════════════════════ Intervalos ═══════════════════════ */

interface Hueco {
  inicio: number;    // epoch ms
  fin: number;
  dia: string;       // fecha local, para el tope diario
}

/** Quita [ini, fin) de una lista de huecos. Puede partir uno en dos. */
function restar(huecos: Hueco[], ini: number, fin: number): Hueco[] {
  const salida: Hueco[] = [];
  for (const h of huecos) {
    if (fin <= h.inicio || ini >= h.fin) { salida.push(h); continue; }
    if (ini > h.inicio) salida.push({ inicio: h.inicio, fin: ini, dia: h.dia });
    if (fin < h.fin)    salida.push({ inicio: fin, fin: h.fin, dia: h.dia });
  }
  return salida;
}

/* ═══════════════════════ Urgencia ═══════════════════════ */

/**
 * Cuanto más alto, antes se atiende.
 *
 *   urgencia = prioridad × (1 + peso_nota) / días_restantes
 *
 * El peso de la nota sube las entregas que valen mucho; dividir por los días
 * restantes hace que lo inminente gane siempre a lo importante-pero-lejano.
 * Las tareas sin fecha límite van al final: no compiten por el tiempo escaso.
 */
function urgencia(t: Tarea, ahora: number): number {
  if (!t.fecha_limite) return 0;
  const dias = Math.max(0.5, (new Date(t.fecha_limite).getTime() - ahora) / 86_400_000);
  const peso = 1 + (t.peso_nota ?? 0.15) * 2;
  return (t.prioridad * peso) / dias;
}

/**
 * Minutos que le faltan a una tarea: su estimación, menos lo trabajado, menos
 * lo que ya tiene reservado en bloques confirmados.
 *
 * Ese último término es el que faltaba. Un bloque confirmado es un compromiso
 * ya tomado, no tiempo por asignar: contarlo dos veces hacía que cada
 * replanificación duplicara la tarea en el calendario.
 */
const restante = (t: Tarea, yaConfirmado: Record<string, number> = {}) =>
  Math.max(
    0,
    t.duracion_estimada_min - t.progreso_min - (yaConfirmado[t.id] ?? 0),
  );

/* ═══════════════════════ Planificador ═══════════════════════ */

export function planificar(entrada: {
  tareas: Tarea[];
  bloquesFijos: BloqueFijo[];
  ocupados: Ocupado[];
  ajustes: Ajustes;
  ahora?: Date;
}): Resultado {
  const { tareas, bloquesFijos, ocupados, ajustes } = entrada;
  const tz = ajustes.timezone;
  const ahora = (entrada.ahora ?? new Date()).getTime();
  const desde = ahora + COLCHON_MIN * 60_000;

  // La franja donde se puede agendar, acotada por la vigilia. Si la columna
  // no existiera (base sin migrar), se cae a las horas de vigilia.
  const abre = Math.max(
    aMinutos(ajustes.hora_despertar),
    aMinutos(ajustes.hora_min_agenda ?? ajustes.hora_despertar),
  );
  const cierra = Math.min(
    aMinutos(ajustes.hora_dormir),
    aMinutos(ajustes.hora_max_agenda ?? ajustes.hora_dormir),
  );
  const topeDiario = ajustes.horas_max_por_dia * 60;

  /* ── 1 · Huecos libres del horizonte ── */
  let huecos: Hueco[] = [];
  const dias: string[] = [];

  for (let i = 0; i < HORIZONTE_DIAS; i++) {
    const instante = new Date(ahora + i * 86_400_000);
    const dia = fechaLocal(instante, tz);
    const dow = diaSemanaLocal(instante, tz);
    dias.push(dia);

    let delDia: Hueco[] = [{
      inicio: aInstante(dia, abre, tz),
      fin: aInstante(dia, cierra, tz),
      dia,
    }];

    // Fuera las clases y los turnos
    for (const f of bloquesFijos) {
      if (f.dia_semana !== dow) continue;
      if (f.valido_desde > dia) continue;
      if (f.valido_hasta && f.valido_hasta < dia) continue;
      delDia = restar(
        delDia,
        aInstante(dia, aMinutos(f.hora_inicio), tz),
        aInstante(dia, aMinutos(f.hora_fin), tz),
      );
    }

    huecos.push(...delDia);
  }

  // Fuera lo que ya estaba agendado y confirmado
  for (const o of ocupados) {
    huecos = restar(huecos, new Date(o.inicio).getTime(), new Date(o.fin).getTime());
  }

  // Fuera el pasado
  huecos = huecos
    .map((h) => (h.inicio < desde ? { ...h, inicio: desde } : h))
    .filter((h) => h.fin - h.inicio >= BLOQUE_MIN_MIN * 60_000)
    .sort((a, b) => a.inicio - b.inicio);

  /* ── 2 · Carga ya comprometida por día ── */
  const cargaPorDia: Record<string, number> = {};
  for (const d of dias) cargaPorDia[d] = 0;
  for (const o of ocupados) {
    if (o.cuenta_en_tope === false) continue;   // pesa el día, no la cuota
    const d = fechaLocal(new Date(o.inicio), tz);
    if (d in cargaPorDia) {
      cargaPorDia[d] +=
        (new Date(o.fin).getTime() - new Date(o.inicio).getTime()) / 60_000;
    }
  }

  /* ── 3 · Minutos que cada tarea ya tiene comprometidos ──
   *
   * Se cuentan aparte de `cargaPorDia`: eso mide cuánto pesa un día, esto mide
   * cuánto le queda por asignar a cada tarea. Son dos preguntas distintas y
   * confundirlas era el origen de las 20 horas. */
  const yaConfirmado: Record<string, number> = {};
  for (const o of ocupados) {
    if (!o.task_id) continue;
    const minutos =
      (new Date(o.fin).getTime() - new Date(o.inicio).getTime()) / 60_000;
    yaConfirmado[o.task_id] = (yaConfirmado[o.task_id] ?? 0) + minutos;
  }

  /* ── 4 · Orden de atención ── */
  const pendientes = tareas
    .filter((t) => restante(t, yaConfirmado) > 0)
    .sort((a, b) => urgencia(b, ahora) - urgencia(a, ahora));

  /* ── 5 · Asignación ── */
  const sugerencias: Sugerencia[] = [];
  const riesgos: Riesgo[] = [];

  for (const tarea of pendientes) {
    let porColocar = restante(tarea, yaConfirmado);
    const limite = tarea.fecha_limite
      ? new Date(tarea.fecha_limite).getTime()
      : Infinity;

    if (limite !== Infinity && limite < ahora) {
      riesgos.push({
        task_id: tarea.id, titulo: tarea.titulo,
        restante_min: porColocar, disponible_min: 0,
        holgura_min: -porColocar, motivo: 'vencida',
      });
      continue;
    }

    // Suelo de esta tarea: nunca antes de `desde`, y nunca antes del día que
    // Ethian dijo que quiere empezarla.
    const piso = tarea.no_antes_de
      ? Math.max(desde, new Date(tarea.no_antes_de).getTime())
      : desde;

    if (piso >= limite) {
      riesgos.push({
        task_id: tarea.id, titulo: tarea.titulo,
        restante_min: porColocar, disponible_min: 0,
        holgura_min: -porColocar, motivo: 'ventana_imposible',
      });
      continue;
    }

    let colocado = 0;

    for (let i = 0; i < huecos.length && porColocar >= BLOQUE_MIN_MIN; i++) {
      const h = huecos[i];
      if (h.inicio >= limite) break;              // los huecos van ordenados

      const margenDia = topeDiario - (cargaPorDia[h.dia] ?? 0);
      if (margenDia < BLOQUE_MIN_MIN) continue;

      // Se recorta el arranque en vez de descartar el hueco: el trozo anterior
      // al piso sigue siendo tiempo libre bueno para otras tareas. Y `continue`,
      // no `break` — los huecos de los días siguientes sí sirven.
      const arranque = Math.max(h.inicio, piso);
      const techo = Math.min(h.fin, limite);
      const disponible = (techo - arranque) / 60_000;
      if (disponible < BLOQUE_MIN_MIN) continue;

      const minutos = Math.min(porColocar, BLOQUE_MAX_MIN, disponible, margenDia);
      if (minutos < BLOQUE_MIN_MIN) continue;

      const inicio = arranque;
      const fin = inicio + minutos * 60_000;

      sugerencias.push({
        task_id: tarea.id,
        titulo: tarea.titulo,
        inicio: new Date(inicio).toISOString(),
        fin: new Date(fin).toISOString(),
        minutos,
      });

      porColocar -= minutos;
      colocado += minutos;
      cargaPorDia[h.dia] = (cargaPorDia[h.dia] ?? 0) + minutos;

      // Consume el bloque más el descanso, y reevalúa este mismo hueco.
      huecos = restar(huecos, inicio, fin + DESCANSO_MIN * 60_000)
        .sort((a, b) => a.inicio - b.inicio);
      i = -1;   // el array cambió de forma: volver a empezar
    }

    if (porColocar >= BLOQUE_MIN_MIN) {
      riesgos.push({
        task_id: tarea.id,
        titulo: tarea.titulo,
        restante_min: restante(tarea, yaConfirmado),
        disponible_min: colocado,
        holgura_min: -porColocar,
        motivo: tarea.fecha_limite ? 'sin_tiempo' : 'sin_fecha',
      });
    }
  }

  sugerencias.sort((a, b) => a.inicio.localeCompare(b.inicio));
  riesgos.sort((a, b) => a.holgura_min - b.holgura_min);

  return { sugerencias, riesgos, cargaPorDia };
}

/** Redacta el diagnóstico que Rachel dice en voz alta. */
export function resumirPlan(r: Resultado, ajustes: Ajustes): string {
  const partes: string[] = [];
  const horas = (m: number) => (m / 60).toFixed(1).replace('.0', '');

  if (!r.sugerencias.length && !r.riesgos.length) {
    return 'No tienes nada pendiente que agendar. Vas al día.';
  }

  if (r.sugerencias.length) {
    const total = r.sugerencias.reduce((s, x) => s + x.minutos, 0);
    const tareas = new Set(r.sugerencias.map((s) => s.task_id)).size;
    partes.push(
      `Te armé ${r.sugerencias.length} bloques, ${horas(total)} horas en total, ` +
      `para ${tareas} ${tareas === 1 ? 'tarea' : 'tareas'}.`,
    );
  }

  const sobrecargados = Object.entries(r.cargaPorDia)
    .filter(([, m]) => m > ajustes.horas_max_por_dia * 60);
  if (sobrecargados.length) {
    partes.push(
      `Ojo: ${sobrecargados.length} ${sobrecargados.length === 1 ? 'día queda' : 'días quedan'} ` +
      `por encima de tu tope de ${ajustes.horas_max_por_dia} horas.`,
    );
  }

  const imposibles = r.riesgos.filter((x) => x.motivo === 'sin_tiempo');
  if (imposibles.length) {
    const peor = imposibles[0];
    partes.push(
      `«${peor.titulo}» no cabe: le faltan ${horas(Math.abs(peor.holgura_min))} horas ` +
      `antes de la fecha límite. Hay que mover algo o recortar el alcance.`,
    );
  }

  const ventanas = r.riesgos.filter((x) => x.motivo === 'ventana_imposible');
  if (ventanas.length) {
    const peor = ventanas[0];
    partes.push(
      `«${peor.titulo}» no cabe entre el día que quieres empezarla y su fecha ` +
      `límite. Hay que empezarla antes o mover la entrega.`,
    );
  }

  const vencidas = r.riesgos.filter((x) => x.motivo === 'vencida');
  if (vencidas.length) {
    partes.push(
      `Y tienes ${vencidas.length} ${vencidas.length === 1 ? 'tarea vencida' : 'tareas vencidas'}.`,
    );
  }

  return partes.join(' ');
}
