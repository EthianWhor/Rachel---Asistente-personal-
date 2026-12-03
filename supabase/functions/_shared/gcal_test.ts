/**
 * Rachel · pruebas del módulo puro de Google Calendar
 *
 *   node --test supabase/functions/_shared/gcal_test.ts
 *
 * `gcal.ts` no toca la red ni la base: todo lo que decide —qué es una
 * ocurrencia, qué regla de repetición se manda, qué avisos lleva un evento— se
 * puede comprobar aquí con fechas fijas.
 *
 * La prueba que más importa es la primera: un cumpleaños del 14 que aparece
 * el 13 porque alguien convirtió a UTC donde no tocaba.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  agruparSeries, avisosPorDefecto, construirCuerpoEvento, construirRrule,
  cuerpoDeCambios, debeAvisarFalla, mapearEvento, minutosEntre, notaDeFrescura,
  lineasProximas, primeraFechaConDia, puedeModificar, rruleConHasta, textoPropuesta,
  validarEntrada,
  type FilaOcurrencia,
} from './gcal.ts';

const TZ = 'America/Bogota';   // UTC-5 todo el año

/* ═══════════════ mapearEvento ═══════════════ */

test('todo el día no se corre por UTC', () => {
  const f = mapearEvento(
    { id: 'a', start: { date: '2026-03-14' }, end: { date: '2026-03-15' } }, 'primary', TZ)!;
  assert.equal(f.inicio, '2026-03-14T05:00:00.000Z');
  assert.equal(f.fin, '2026-03-15T05:00:00.000Z');
  assert.equal(f.todo_el_dia, true);
  assert.equal(f.ocupa, false);
});

test('con hora y opaco ocupa; transparente no', () => {
  const base = {
    id: 'b',
    start: { dateTime: '2026-03-16T09:00:00-05:00' },
    end: { dateTime: '2026-03-16T11:00:00-05:00' },
  };
  const f = mapearEvento(base, 'primary', TZ)!;
  assert.equal(f.inicio, '2026-03-16T14:00:00.000Z');
  assert.equal(f.fin, '2026-03-16T16:00:00.000Z');
  assert.equal(f.ocupa, true);
  assert.equal(mapearEvento({ ...base, transparency: 'transparent' }, 'primary', TZ)!.ocupa, false);
});

test('cancelado no se mapea', () => {
  assert.equal(mapearEvento({ id: 'c', status: 'cancelled', start: {}, end: {} }, 'primary', TZ), null);
});

test('marca de Rachel y serie', () => {
  const f = mapearEvento({
    id: 'd_20260316', recurringEventId: 'd', summary: 'Redes',
    start: { dateTime: '2026-03-16T09:00:00-05:00' },
    end: { dateTime: '2026-03-16T11:00:00-05:00' },
    extendedProperties: { private: { rachel: '1' } },
  }, 'primary', TZ)!;
  assert.equal(f.creado_por_rachel, true);
  assert.equal(f.serie_id, 'd');
  assert.equal(f.titulo, 'Redes');
  assert.equal(f.calendar_id, 'primary');
  assert.equal(f.event_id, 'd_20260316');
});

test('sin título queda "(sin título)" y sin marca no es de Rachel', () => {
  const f = mapearEvento(
    { id: 'e', start: { date: '2026-03-14' }, end: { date: '2026-03-15' } }, 'primary', TZ)!;
  assert.equal(f.titulo, '(sin título)');
  assert.equal(f.serie_id, null);
  assert.equal(f.descripcion, null);
  assert.equal(f.creado_por_rachel, false);
});

/* ═══════════════ Repetición ═══════════════ */

test('RRULE por tipo', () => {
  assert.deepEqual(construirRrule('no', null, false, TZ), []);
  assert.deepEqual(construirRrule('diaria', null, false, TZ), ['RRULE:FREQ=DAILY']);
  assert.deepEqual(construirRrule('semanal', null, false, TZ), ['RRULE:FREQ=WEEKLY']);
  assert.deepEqual(construirRrule('quincenal', null, false, TZ), ['RRULE:FREQ=WEEKLY;INTERVAL=2']);
  assert.deepEqual(construirRrule('mensual', null, false, TZ), ['RRULE:FREQ=MONTHLY']);
  assert.deepEqual(construirRrule('anual', null, true, TZ), ['RRULE:FREQ=YEARLY']);
});

test('UNTIL: con hora va en UTC al final del día local; todo el día va como fecha', () => {
  assert.deepEqual(construirRrule('semanal', '2027-06-30', false, TZ),
    ['RRULE:FREQ=WEEKLY;UNTIL=20270701T045959Z']);
  assert.deepEqual(construirRrule('anual', '2030-03-14', true, TZ),
    ['RRULE:FREQ=YEARLY;UNTIL=20300314']);
});

test('avisos por defecto', () => {
  assert.deepEqual(avisosPorDefecto(false), [30, 0]);
  assert.deepEqual(avisosPorDefecto(true), [300]);
});

/* ═══════════════ Cuerpo del evento ═══════════════ */

test('cuerpo de evento con hora', () => {
  const b = construirCuerpoEvento({
    titulo: 'Redes', fecha: '2027-01-25', hora_inicio: '09:00', duracion_min: 120,
    repetir: 'semanal', hasta: '2027-05-28',
  }, TZ) as Record<string, any>;
  assert.equal(b.summary, 'Redes');
  assert.deepEqual(b.start, { dateTime: '2027-01-25T09:00:00', timeZone: TZ });
  assert.deepEqual(b.end, { dateTime: '2027-01-25T11:00:00', timeZone: TZ });
  assert.deepEqual(b.recurrence, ['RRULE:FREQ=WEEKLY;UNTIL=20270529T045959Z']);
  assert.deepEqual(b.reminders, {
    useDefault: false,
    overrides: [{ method: 'popup', minutes: 30 }, { method: 'popup', minutes: 0 }],
  });
  assert.deepEqual(b.extendedProperties, { private: { rachel: '1' } });
});

test('cuerpo de evento que cruza la medianoche termina al día siguiente', () => {
  const b = construirCuerpoEvento({
    titulo: 'Turno', fecha: '2027-01-25', hora_inicio: '22:00', duracion_min: 180,
  }, TZ) as Record<string, any>;
  assert.deepEqual(b.end, { dateTime: '2027-01-26T01:00:00', timeZone: TZ });
  assert.equal(b.recurrence, undefined);
});

test('cuerpo de evento de todo el día', () => {
  const b = construirCuerpoEvento(
    { titulo: 'Cumpleaños de Juan', fecha: '2027-03-14', repetir: 'anual' }, TZ) as Record<string, any>;
  assert.deepEqual(b.start, { date: '2027-03-14' });
  assert.deepEqual(b.end, { date: '2027-03-15' });
  assert.deepEqual(b.recurrence, ['RRULE:FREQ=YEARLY']);
  assert.deepEqual(b.reminders.overrides, [{ method: 'popup', minutes: 300 }]);
});

test('avisos pedidos reemplazan a los de por defecto', () => {
  const b = construirCuerpoEvento({
    titulo: 'Cita', fecha: '2027-01-25', hora_inicio: '15:00', duracion_min: 60, avisos_min: [1440, 60],
  }, TZ) as Record<string, any>;
  assert.deepEqual(b.reminders.overrides,
    [{ method: 'popup', minutes: 1440 }, { method: 'popup', minutes: 60 }]);
});

/* ═══════════════ Cerrar series ═══════════════ */

test('cerrar serie: reemplaza UNTIL/COUNT existentes y conserva el resto', () => {
  assert.deepEqual(rruleConHasta(['RRULE:FREQ=WEEKLY;BYDAY=MO'], '2026-11-30', false, TZ),
    ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261201T045959Z']);
  assert.deepEqual(rruleConHasta(['RRULE:FREQ=WEEKLY;COUNT=10;BYDAY=MO'], '2026-11-30', false, TZ),
    ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261201T045959Z']);
  assert.deepEqual(rruleConHasta(
    ['EXDATE;TZID=America/Bogota:20261005T090000', 'RRULE:FREQ=WEEKLY;UNTIL=20270101T000000Z'],
    '2026-11-30', false, TZ),
  ['EXDATE;TZID=America/Bogota:20261005T090000', 'RRULE:FREQ=WEEKLY;UNTIL=20261201T045959Z']);
});

/* ═══════════════ agruparSeries ═══════════════ */

function fila(p: Partial<FilaOcurrencia>): FilaOcurrencia {
  return {
    calendar_id: 'primary', event_id: 'x', serie_id: null, titulo: 'X', descripcion: null,
    inicio: '2026-12-07T14:00:00.000Z', fin: '2026-12-07T16:00:00.000Z',
    todo_el_dia: false, ocupa: true, creado_por_rachel: false, ...p,
  };
}

test('agruparSeries: una fila por serie futura ocupada, ordenada por día y hora', () => {
  const ahora = new Date('2026-12-02T15:00:00Z');   // miércoles
  const filas = [
    // Serie de los lunes 09:00 local (14:00Z): una pasada y dos futuras
    fila({ event_id: 'd_1', serie_id: 'd', titulo: 'Redes', inicio: '2026-11-30T14:00:00.000Z' }),
    fila({ event_id: 'd_2', serie_id: 'd', titulo: 'Redes', inicio: '2026-12-07T14:00:00.000Z' }),
    fila({ event_id: 'd_3', serie_id: 'd', titulo: 'Redes', inicio: '2026-12-14T14:00:00.000Z' }),
    // Serie de los domingos 08:00 local: va antes por día de la semana
    fila({ event_id: 'g_1', serie_id: 'g', titulo: 'Misa', inicio: '2026-12-06T13:00:00.000Z' }),
    // Suelta: no es serie
    fila({ event_id: 's', titulo: 'Médico', inicio: '2026-12-09T14:00:00.000Z' }),
    // Serie marcada como disponible: no ocupa, no se propone
    fila({ event_id: 't_1', serie_id: 't', titulo: 'Recordatorio', ocupa: false }),
  ];

  const series = agruparSeries(filas, ahora, TZ);
  assert.deepEqual(series.map((s) => s.serie_id), ['g', 'd']);
  assert.deepEqual(series[1], {
    serie_id: 'd', calendar_id: 'primary', titulo: 'Redes',
    dia_semana: 1, hora: '09:00', proxima: '2026-12-07T14:00:00.000Z',
    creado_por_rachel: false,
  });
  assert.equal(series[0].dia_semana, 0);
  assert.equal(series[0].hora, '08:00');
});

/* ═══════════════ Frescura y fallas ═══════════════ */

test('frescura', () => {
  const ahora = new Date('2026-12-02T15:00:00Z');
  assert.equal(notaDeFrescura('2026-12-02T14:30:00Z', ahora, TZ), null);
  assert.equal(notaDeFrescura('2026-12-02T13:30:00Z', ahora, TZ),
    'Ojo: tu calendario no se actualiza desde las 08:30.');
  assert.equal(notaDeFrescura(null, ahora, TZ),
    'Ojo: tu calendario todavía no se ha sincronizado.');
});

test('la falla se avisa una sola vez', () => {
  assert.equal(debeAvisarFalla(false), true);
  assert.equal(debeAvisarFalla(true), false);
});

/* ═══════════════ Herramientas de escritura ═══════════════ */

test('validarEntrada: cumpleaños sin hora queda de todo el día, anual', () => {
  const r = validarEntrada({ titulo: ' Cumple Juan ', fecha: '2027-03-14', repetir: 'anual' });
  assert.ok(r.ok);
  assert.deepEqual(r.entrada, {
    titulo: 'Cumple Juan', descripcion: null, fecha: '2027-03-14', hora_inicio: null,
    duracion_min: null, repetir: 'anual', hasta: null, avisos_min: null,
  });
});

test('validarEntrada: con hora y sin duración dura una hora', () => {
  const r = validarEntrada({ titulo: 'Arriendo', fecha: '2027-01-05', hora_inicio: '8:00', repetir: 'mensual' });
  assert.ok(r.ok);
  assert.equal(r.entrada.hora_inicio, '08:00');
  assert.equal(r.entrada.duracion_min, 60);
});

test('validarEntrada: rechaza fecha, hora, repetición y fin inválidos', () => {
  assert.equal(validarEntrada({ titulo: 'x', fecha: 'mañana' }).ok, false);
  assert.equal(validarEntrada({ titulo: 'x', fecha: '2027-01-05', hora_inicio: '25:00' }).ok, false);
  assert.equal(validarEntrada({ titulo: 'x', fecha: '2027-01-05', repetir: 'cada rato' }).ok, false);
  assert.equal(validarEntrada({ titulo: 'x', fecha: '2027-01-05', repetir: 'semanal', hasta: '2027-01-01' }).ok, false);
  assert.equal(validarEntrada({ titulo: '', fecha: '2027-01-05' }).ok, false);
});

test('validarEntrada: avisos se acotan, se deduplican y van como máximo cinco', () => {
  const r = validarEntrada({ titulo: 'x', fecha: '2027-01-05', avisos_min: [1440, 1440, -5, 99999, 30, 10, 5, 0] });
  assert.ok(r.ok);
  assert.deepEqual(r.entrada.avisos_min, [1440, 0, 40320, 30, 10]);
});

test('primeraFechaConDia: el primer lunes desde un jueves', () => {
  assert.equal(primeraFechaConDia('2027-01-14', 1), '2027-01-18');   // jueves → lunes
  assert.equal(primeraFechaConDia('2027-01-18', 1), '2027-01-18');   // ya es lunes
  assert.equal(primeraFechaConDia('2027-01-14', 0), '2027-01-17');   // domingo
});

test('minutosEntre: normal y pasando la medianoche', () => {
  assert.equal(minutosEntre('07:00', '09:00'), 120);
  assert.equal(minutosEntre('22:00', '01:00'), 180);
  assert.equal(minutosEntre('09:00', '09:00'), null);
});

test('puedeModificar: solo lo de Rachel, salvo que lo nombre', () => {
  assert.equal(puedeModificar(true, false), true);
  assert.equal(puedeModificar(false, false), false);
  assert.equal(puedeModificar(false, true), true);
});

const ACTUAL: FilaOcurrencia = {
  calendar_id: 'c', event_id: 'e', serie_id: null, titulo: 'Clase', descripcion: null,
  inicio: '2027-01-18T12:00:00.000Z', fin: '2027-01-18T14:00:00.000Z',   // 07:00-09:00 local
  todo_el_dia: false, ocupa: true, creado_por_rachel: false,
};

test('cuerpoDeCambios: solo el título no toca las horas ni la marca', () => {
  const c = cuerpoDeCambios(ACTUAL, { titulo: 'Clase nueva' }, TZ);
  assert.deepEqual(c, { summary: 'Clase nueva' });
});

test('cuerpoDeCambios: cambiar la hora conserva fecha y duración', () => {
  const c = cuerpoDeCambios(ACTUAL, { hora_inicio: '10:00' }, TZ) as Record<string, any>;
  assert.deepEqual(c.start, { dateTime: '2027-01-18T10:00:00', timeZone: TZ });
  assert.deepEqual(c.end, { dateTime: '2027-01-18T12:00:00', timeZone: TZ });
  assert.equal(c.extendedProperties, undefined);
  assert.equal(c.recurrence, undefined);
});

test('cuerpoDeCambios: avisos nuevos', () => {
  const c = cuerpoDeCambios(ACTUAL, { avisos_min: [1440] }, TZ) as Record<string, any>;
  assert.deepEqual(c.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 1440 }] });
});

test('cuerpoDeCambios: hora inválida se rechaza', () => {
  assert.throws(() => cuerpoDeCambios(ACTUAL, { hora_inicio: '7pm' }, TZ));
});

/* ═══════════════ Propuestas ═══════════════ */

test('textoPropuesta: cerrar lista las series y el último día', () => {
  const t = textoPropuesta('cerrar', ['Redes <G206>', 'Core III'], '2026-12-05');
  assert.match(t, /Cerrar 2 series/);
  assert.match(t, /Redes &lt;G206&gt;/);   // escapado para Telegram
  assert.match(t, /2026-12-05/);
  assert.match(t, /no se borra/i);
});

test('textoPropuesta: borrar dice si es la serie entera', () => {
  assert.match(textoPropuesta('borrar', ['Gimnasio'], null, true), /toda la serie/);
  assert.doesNotMatch(textoPropuesta('borrar', ['Gimnasio'], null, false), /toda la serie/);
});

/* ═══════════════ Resumen de la mañana ═══════════════ */

test('lineasProximas: día corto, hora si la tiene, escapado y máximo 8', () => {
  const l = lineasProximas([
    { titulo: 'Cumple <Juan>', inicio: '2026-12-04T05:00:00.000Z', todo_el_dia: true },
    { titulo: 'Pagar arriendo', inicio: '2026-12-05T13:00:00.000Z', todo_el_dia: false },
  ], TZ);
  assert.deepEqual(l, ['  · vie 4 · Cumple &lt;Juan&gt;', '  · sáb 5 · 08:00 Pagar arriendo']);

  const muchas = Array.from({ length: 12 }, (_, i) => ({
    titulo: `x${i}`, inicio: '2026-12-04T05:00:00.000Z', todo_el_dia: true,
  }));
  const r = lineasProximas(muchas, TZ);
  assert.equal(r.length, 9);
  assert.equal(r[8], '  · y 4 más');
});
