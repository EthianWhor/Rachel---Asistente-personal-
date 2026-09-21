/**
 * Rachel · pruebas de fechas y compromisos
 *
 *   node --test supabase/functions/_shared/events_test.ts
 *
 * Mismo criterio que planner_test.ts: `events.ts` es un módulo puro —sin red,
 * sin base de datos, sin IA— y por eso se puede verificar en aislamiento a
 * costo cero. Todas las pruebas fijan el día y el instante: un test que falla
 * el 31 de enero pero pasa el 1 de febrero no sirve de nada.
 *
 * La mitad de estas pruebas existen por una sola razón: el pago del 31 no
 * puede desaparecer en febrero. Esa regla —anclar al último día del mes en vez
 * de saltárselo— vive duplicada en SQL (`rachel_ocurre`) y aquí, y este
 * archivo es lo que impide que las dos copias se separen.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  instantesDeAviso, ocurreEn, proximaOcurrencia, redactarAviso,
  type AjustesAviso, type Evento,
} from './events.ts';

/* ═══════════════ Escenario ═══════════════ */

const TZ = 'America/Bogota';   // UTC-5 todo el año: sin horario de verano

/** Miércoles 9 de septiembre de 2026. */
const HOY = '2026-09-09';

/** Ese mismo miércoles, 08:00 en Bogotá. */
const AHORA = new Date('2026-09-09T13:00:00Z');

const ajustes: AjustesAviso = {
  timezone: TZ,
  hora_resumen_diario: '07:00:00',
};

const evento = (parche: Partial<Evento> = {}): Evento => ({
  id: 'evento-1',
  titulo: 'Cumpleaños de mamá',
  tipo: 'cumpleanos',
  fecha: '2026-12-24',
  hora_inicio: null,
  duracion_min: null,
  repetir: 'no',
  ...parche,
});

/** El día de la próxima ocurrencia, o null. Ahorra un `?.dia` por prueba. */
const proximoDia = (e: Evento, hoy = HOY) =>
  proximaOcurrencia(e, hoy)?.dia ?? null;

/* ═══════════════ Sin repetición ═══════════════ */

test('una fecha futura sin repetición ocurre en su propio día', () => {
  assert.equal(proximoDia(evento({ fecha: '2026-12-24' })), '2026-12-24');
});

test('una fecha pasada sin repetición no revive', () => {
  assert.equal(proximoDia(evento({ fecha: '2026-08-01' })), null);
});

/* ═══════════════ Repetición anual ═══════════════ */

test('un anual cuyo día aún no llega este año cae este año', () => {
  const e = evento({ fecha: '2024-12-24', repetir: 'anual' });
  assert.equal(proximoDia(e), '2026-12-24');
});

test('un anual cuyo día ya pasó salta al año siguiente', () => {
  const e = evento({ fecha: '2024-03-04', repetir: 'anual', titulo: 'Aniversario' });
  assert.equal(proximoDia(e), '2027-03-04');
});

test('un anual del 29 de febrero se avisa el 28 en los años no bisiestos', () => {
  // El fallo caro sería devolver null —callarse— o saltar al 1 de marzo.
  const e = evento({ fecha: '2024-02-29', repetir: 'anual' });
  assert.equal(proximoDia(e), '2027-02-28');
});

/* ═══════════════ Repetición mensual ═══════════════ */

test('un mensual del 31 cae el 30 en un mes de treinta días', () => {
  const e = evento({ fecha: '2026-01-31', repetir: 'mensual', titulo: 'Arriendo' });
  assert.equal(proximoDia(e, '2026-04-01'), '2026-04-30');
});

test('un mensual del 31 cae el 28 en febrero', () => {
  const e = evento({ fecha: '2026-01-31', repetir: 'mensual', titulo: 'Arriendo' });
  assert.equal(proximoDia(e, '2027-02-01'), '2027-02-28');
});

test('un mensual que cae hoy devuelve hoy, no el mes que viene', () => {
  // Un `>` donde va un `>=` se lleva por delante el aviso del mismo día.
  const e = evento({ fecha: '2026-01-09', repetir: 'mensual', titulo: 'Arriendo' });
  assert.equal(proximoDia(e), HOY);
});

test('una repetición no inventa ocurrencias antes de su primera fecha', () => {
  const e = evento({ fecha: '2026-11-15', repetir: 'mensual' });
  assert.equal(proximoDia(e), '2026-11-15');
});

/* ═══════════════ Instantes de aviso ═══════════════ */

test('un compromiso con hora genera los tres avisos, en la zona de Ethian', () => {
  const e = evento({
    titulo: 'Cita odontólogo', tipo: 'cita',
    fecha: '2026-09-20', hora_inicio: '15:00:00', duracion_min: 60,
  });
  const avisos = instantesDeAviso(proximaOcurrencia(e, HOY)!, ajustes, AHORA);

  assert.deepEqual(
    avisos.map((a) => [a.tipo, a.enviar_en]),
    [
      // 07:00 en Bogotá = 12:00 UTC. Si esto sale a las 07:00Z, el desfase
      // se perdió por el camino y Ethian recibe el aviso a las 2 de la mañana.
      ['evento_7d', '2026-09-13T12:00:00.000Z'],
      ['evento_1d', '2026-09-19T12:00:00.000Z'],
      // 15:00 en Bogotá = 20:00 UTC, menos media hora.
      ['evento_30min', '2026-09-20T19:30:00.000Z'],
    ],
  );
});

test('una fecha de todo el día no genera aviso de 30 minutos', () => {
  const e = evento({ fecha: '2026-09-20' });
  const avisos = instantesDeAviso(proximaOcurrencia(e, HOY)!, ajustes, AHORA);

  assert.deepEqual(avisos.map((a) => a.tipo), ['evento_7d', 'evento_1d']);
});

test('no se encola ningún aviso cuyo instante ya pasó', () => {
  // Es hoy a las 06:00 y ya son las 08:00: los tres avisos quedaron atrás.
  const e = evento({
    titulo: 'Reunión temprana', tipo: 'reunion',
    fecha: HOY, hora_inicio: '06:00:00', duracion_min: 30,
  });
  const avisos = instantesDeAviso(proximaOcurrencia(e, HOY)!, ajustes, AHORA);

  assert.deepEqual(avisos, []);
});

test('un compromiso de hoy más tarde conserva solo el aviso de 30 minutos', () => {
  const e = evento({
    titulo: 'Cita odontólogo', tipo: 'cita',
    fecha: HOY, hora_inicio: '18:00:00', duracion_min: 60,
  });
  const avisos = instantesDeAviso(proximaOcurrencia(e, HOY)!, ajustes, AHORA);

  assert.deepEqual(
    avisos.map((a) => [a.tipo, a.enviar_en]),
    [['evento_30min', '2026-09-09T22:30:00.000Z']],
  );
});

/* ═══════════════ Paridad con rachel_ocurre() en SQL ═══════════════ */

test('un mensual del 31 ocurre exactamente una vez en enero', () => {
  const e = evento({ fecha: '2026-01-31', repetir: 'mensual' });
  const dias = [];
  for (let d = 1; d <= 31; d++) {
    const dia = `2027-01-${String(d).padStart(2, '0')}`;
    if (ocurreEn(e, dia)) dias.push(dia);
  }
  assert.deepEqual(dias, ['2027-01-31']);
});

/* ═══════════════ Redacción ═══════════════ */

test('el aviso escapa el título: un & sin escapar rompe el HTML de Telegram', () => {
  const e = evento({ titulo: 'Entrega Redes & Cía <final>', fecha: '2026-09-20' });
  const o = proximaOcurrencia(e, HOY)!;
  const [primero] = instantesDeAviso(o, ajustes, AHORA);

  const texto = redactarAviso(primero, o, TZ);
  assert.ok(texto.includes('Redes &amp; C&iacute;a &lt;final&gt;')
         || texto.includes('Redes &amp; Cía &lt;final&gt;'),
    `El título salió sin escapar: ${texto}`);
  assert.ok(!texto.includes('<final>'));
});

test('el aviso de 30 minutos dice cuánto falta y a qué hora es', () => {
  const e = evento({
    titulo: 'Cita odontólogo', tipo: 'cita',
    fecha: HOY, hora_inicio: '18:00:00', duracion_min: 60,
  });
  const o = proximaOcurrencia(e, HOY)!;
  const [aviso] = instantesDeAviso(o, ajustes, AHORA);

  const texto = redactarAviso(aviso, o, TZ);
  assert.ok(texto.includes('30 minutos'), texto);
  assert.ok(texto.includes('18:00'), texto);
});
