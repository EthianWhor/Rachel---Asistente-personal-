/**
 * Rachel · pruebas del planificador
 *
 * Se ejecutan con el runner que trae Node, sin instalar nada:
 *
 *   node --test supabase/functions/_shared/planner_test.ts
 *
 * Node 24 quita los tipos de TypeScript al cargar el módulo, así que
 * `planner.ts` se importa tal cual. Es la única forma de probar esto a costo
 * cero: el planificador es una función pura —sin red, sin base de datos, sin
 * IA— y eso es precisamente lo que lo hace verificable en aislamiento.
 *
 * Todas las pruebas fijan `ahora` a un instante conocido. Un planificador que
 * dependiera del reloj de la máquina daría resultados distintos según la hora
 * a la que se ejecuten las pruebas, y un test que falla a las once de la noche
 * pero pasa por la mañana no sirve de nada.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planificar, type Ajustes, type Ocupado, type Tarea } from './planner.ts';

/* ═══════════════ Escenario ═══════════════ */

const TZ = 'America/Bogota';   // UTC-5 todo el año: sin horario de verano

/** Miércoles 9 de septiembre de 2026, 08:00 en Bogotá. */
const AHORA = new Date('2026-09-09T13:00:00Z');

/** Viernes 11 a las 00:00 en Bogotá. */
const VIERNES = '2026-09-11T05:00:00Z';

/** Lunes 14 a las 23:59 en Bogotá. */
const LUNES_NOCHE = '2026-09-15T04:59:00Z';

/** Domingo 13 a las 23:59 en Bogotá. */
const DOMINGO_NOCHE = '2026-09-14T04:59:00Z';

const ajustes = (horasMax = 8): Ajustes => ({
  timezone: TZ,
  hora_despertar: '06:00:00',
  hora_dormir: '23:00:00',
  hora_min_agenda: '08:30:00',
  hora_max_agenda: '22:00:00',
  horas_max_por_dia: horasMax,
});

const tarea = (parche: Partial<Tarea> = {}): Tarea => ({
  id: parche.id ?? 'tarea-1',
  titulo: parche.titulo ?? 'Laboratorio de redes',
  fecha_limite: LUNES_NOCHE,
  duracion_estimada_min: 360,
  progreso_min: 0,
  prioridad: 4,
  peso_nota: 0.3,
  no_antes_de: null,
  ...parche,
});

/** Ejecuta el planificador con el escenario base y las tareas que se le pasen. */
const correr = (tareas: Tarea[], horasMax?: number, ocupados: Ocupado[] = []) =>
  planificar({
    tareas,
    bloquesFijos: [],
    ocupados,
    ajustes: ajustes(horasMax),
    ahora: AHORA,
  });

/** Un bloque ya confirmado de `task_id`, de 90 minutos, a la hora que se diga. */
const confirmado = (task_id: string, inicioISO: string): Ocupado => ({
  task_id,
  inicio: inicioISO,
  fin: new Date(new Date(inicioISO).getTime() + 90 * 60_000).toISOString(),
});

const minutosPropuestos = (sug: { minutos: number }[]) =>
  sug.reduce((s, x) => s + x.minutos, 0);

/** Fecha local 'YYYY-MM-DD'. No vale comparar el prefijo del ISO: un bloque de
 *  las 21:00 en Bogotá cae en el día siguiente en UTC. */
const diaLocal = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));

/* ═══════════════ Pruebas ═══════════════ */

test('no coloca ningún bloque antes de la fecha de inicio', () => {
  const { sugerencias } = correr([
    tarea({ no_antes_de: VIERNES }),
  ]);

  assert.ok(sugerencias.length > 0, 'debería haber colocado el trabajo a partir del viernes');

  const piso = new Date(VIERNES).getTime();
  const tempranos = sugerencias.filter((s) => new Date(s.inicio).getTime() < piso);

  assert.deepEqual(
    tempranos.map((s) => `${diaLocal(s.inicio)} ${s.inicio}`),
    [],
    'ningún bloque puede empezar antes del viernes',
  );
});

test('sin fecha de inicio el trabajo empieza hoy, como siempre', () => {
  const { sugerencias } = correr([tarea()]);

  const hoy = sugerencias.filter((s) => diaLocal(s.inicio) === '2026-09-09');

  assert.ok(
    hoy.length > 0,
    'una tarea sin restricción de inicio tiene que seguir entrando hoy',
  );
});

/** Cita de dos horas, de 15:00 a 17:00 en Bogotá, el mismo miércoles. */
const CITA: Ocupado = {
  inicio: '2026-09-09T20:00:00Z',
  fin: '2026-09-09T22:00:00Z',
  task_id: null,
  cuenta_en_tope: false,
};

test('un compromiso con hora no gasta el tope diario de estudio', () => {
  // Con el tope real de Ethian —tres horas al día— contar la cita como trabajo
  // suyo le dejaría una sola hora de estudio. Una clase de dos horas nunca hizo
  // eso: quita el hueco y ya. Un compromiso tiene que pesar igual que una clase.
  const { sugerencias } = correr([tarea({ duracion_estimada_min: 600 })], 3, [CITA]);

  const hoy = sugerencias.filter((s) => diaLocal(s.inicio) === '2026-09-09');
  assert.equal(minutosPropuestos(hoy), 180, 'el tope del día sigue siendo de tres horas');
});

test('un compromiso con hora sí cierra su hueco', () => {
  const { sugerencias } = correr([tarea({ duracion_estimada_min: 600 })], 3, [CITA]);

  const inicio = new Date(CITA.inicio).getTime();
  const fin = new Date(CITA.fin).getTime();
  const encima = sugerencias.filter(
    (s) => new Date(s.inicio).getTime() < fin && new Date(s.fin).getTime() > inicio,
  );

  assert.deepEqual(encima, [], 'no puede agendar estudio encima de la cita');
});

test('avisa cuando la fecha de inicio no deja tiempo antes de la fecha límite', () => {
  const { sugerencias, riesgos } = correr([
    // Empezar el lunes por la noche algo que vence el domingo: imposible.
    tarea({ no_antes_de: LUNES_NOCHE, fecha_limite: DOMINGO_NOCHE }),
  ]);

  assert.deepEqual(sugerencias, [], 'no puede proponer nada en una ventana vacía');
  assert.equal(riesgos.length, 1);
  assert.equal(riesgos[0].motivo, 'ventana_imposible');
  assert.equal(riesgos[0].titulo, 'Laboratorio de redes');
});

/* ═══════════════ No agendar dos veces lo mismo ═══════════════ */

/*
 * Caso real, observado con datos de producción: el «Laboratorio de Redes» era
 * una tarea de 6 horas y acabó con 20 horas agendadas —15 bloques confirmados
 * sumando 14 horas—. Cada replanificación calculaba lo que faltaba como
 * duración menos progreso, sin descontar los bloques que ya estaban
 * confirmados para esa misma tarea, así que volvía a agendar la jornada
 * completa encima de la anterior.
 */

test('descuenta los bloques ya confirmados de la propia tarea', () => {
  const { sugerencias } = correr(
    [tarea({ id: 'lab' })],                       // 360 minutos
    8,
    [
      confirmado('lab', '2026-09-10T13:30:00Z'),   // 90 min, jueves 08:30
      confirmado('lab', '2026-09-10T15:15:00Z'),   // 90 min, jueves 10:15
    ],
  );

  assert.equal(
    minutosPropuestos(sugerencias),
    180,
    'ya tiene 3 de las 6 horas confirmadas: solo debe proponer las 3 que faltan',
  );
});

test('no propone nada si lo confirmado ya cubre la tarea entera', () => {
  const { sugerencias, riesgos } = correr(
    [tarea({ id: 'lab' })],                       // 360 minutos
    8,
    [
      confirmado('lab', '2026-09-10T13:30:00Z'),
      confirmado('lab', '2026-09-10T15:15:00Z'),
      confirmado('lab', '2026-09-11T13:30:00Z'),
      confirmado('lab', '2026-09-11T15:15:00Z'),   // 4 × 90 = 360
    ],
  );

  assert.deepEqual(sugerencias, [], 'la tarea ya está enteramente agendada');
  assert.deepEqual(riesgos, [], 'y no corre ningún riesgo');
});

test('el tiempo ocupado por OTRA tarea no le cuenta como propio', () => {
  const { sugerencias } = correr(
    [tarea({ id: 'lab' })],
    8,
    [confirmado('otra-tarea', '2026-09-10T13:30:00Z')],
  );

  assert.equal(
    minutosPropuestos(sugerencias),
    360,
    'el bloque es de otra tarea: el laboratorio sigue necesitando sus 6 horas',
  );
});

test('aplazar una tarea libera el hueco de hoy para otra', () => {
  // Con tope de 3 horas diarias, hoy solo cabe una de las dos.
  const { sugerencias } = correr([
    tarea({
      id: 'aplazada',
      titulo: 'Laboratorio de redes',
      no_antes_de: VIERNES,
      prioridad: 5,          // más urgente: sin el piso se comería el día
    }),
    tarea({
      id: 'libre',
      titulo: 'Informe de EKS',
      fecha_limite: DOMINGO_NOCHE,
      duracion_estimada_min: 120,
      prioridad: 3,
      peso_nota: null,
    }),
  ], 3);

  const hoy = sugerencias.filter((s) => diaLocal(s.inicio) === '2026-09-09');

  assert.deepEqual(
    [...new Set(hoy.map((s) => s.titulo))],
    ['Informe de EKS'],
    'el hueco de hoy es para la tarea que sí se puede trabajar hoy',
  );
});
