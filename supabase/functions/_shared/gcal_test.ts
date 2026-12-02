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
  debeAvisarFalla, mapearEvento, notaDeFrescura, rruleConHasta,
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
