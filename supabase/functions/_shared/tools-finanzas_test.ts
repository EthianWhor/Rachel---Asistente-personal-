/**
 * Rachel · pruebas del saneamiento financiero
 *
 *   node --test supabase/functions/_shared/tools-finanzas_test.ts
 *
 * Mismo criterio que planner_test.ts y events_test.ts: aquí solo se prueba lo
 * que es puro —convertir a número lo que el modelo dice que es dinero, y armar
 * la huella— porque es lo único que se puede verificar sin red y sin base.
 *
 * Que estas dos funciones existan por separado y estén probadas no es un
 * capricho: son las dos que, al fallar, fallan EN SILENCIO. Un monto mal leído
 * no lanza ningún error, solo registra mil veces menos dinero del que se gastó;
 * una huella mal armada no rompe nada, solo deja pasar el duplicado. Ninguna de
 * las dos avisa. Por eso se fijan por escrito.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { huellaDe, normalizarMonto } from './tools-finanzas.ts';

const TZ = 'America/Bogota';   // UTC-5 todo el año: sin horario de verano

/* ═══════════════ normalizarMonto ═══════════════ */

test('un número entero pasa tal cual', () => {
  assert.equal(normalizarMonto(30000), 30000);
});

test('el punto de miles colombiano no parte el número', () => {
  // Es EL caso que obliga a que esta función exista: Number('30.000') da 30,
  // y treinta mil pesos entrarían como treinta sin que nada falle.
  assert.equal(normalizarMonto('30.000'), 30000);
  assert.equal(normalizarMonto('1.234.567'), 1234567);
});

test('quita el símbolo de moneda y los espacios', () => {
  assert.equal(normalizarMonto('$ 30.000 COP'), 30000);
  assert.equal(normalizarMonto('$45000'), 45000);
});

test('la coma decimal sí es decimal', () => {
  assert.equal(normalizarMonto('30.000,50'), 30000.5);
  assert.equal(normalizarMonto('12,5'), 12.5);
});

test('un punto con dos dígitos detrás es decimal, no miles', () => {
  assert.equal(normalizarMonto('12.50'), 12.5);
});

test('rechaza lo que no es un monto', () => {
  assert.equal(normalizarMonto('no sé'), null);
  assert.equal(normalizarMonto(''), null);
  assert.equal(normalizarMonto(null), null);
  assert.equal(normalizarMonto(undefined), null);
  assert.equal(normalizarMonto({}), null);
});

test('rechaza cero y negativos: un gasto de -5000 no existe', () => {
  // El signo lo pone `tipo` en la base. Si un negativo colara, un resumen
  // mensual restaría dos veces.
  assert.equal(normalizarMonto(0), null);
  assert.equal(normalizarMonto(-5000), null);
  assert.equal(normalizarMonto('-5000'), 5000);   // el signo se descarta, no se hereda
});

test('acota lo absurdo en vez de dejar que reviente el insert', () => {
  assert.equal(normalizarMonto(9_999_999_999_999), 1_000_000_000);
});

/* ═══════════════ huellaDe ═══════════════ */

const base = {
  monto: 30000,
  comercio: 'Almuerzo',
  ocurrio_en: '2026-09-17T18:30:00Z',   // 13:30 en Bogotá
  medio: 'efectivo',
};

test('la misma compra da la misma huella', () => {
  assert.equal(huellaDe(base, TZ), huellaDe({ ...base }, TZ));
});

test('el comercio se compara sin tildes ni mayúsculas', () => {
  // "Almuerzo", "almuerzo" y "ALMUÉRZO" son el mismo almuerzo. Si no, la
  // notificación del banco y la foto de la factura entrarían las dos.
  assert.equal(
    huellaDe({ ...base, comercio: 'ALMUÉRZO' }, TZ),
    huellaDe({ ...base, comercio: 'almuerzo' }, TZ),
  );
});

test('la hora no entra en la huella, pero el día sí', () => {
  // El banco notifica a una hora y Ethian lo cuenta media hora después.
  assert.equal(
    huellaDe({ ...base, ocurrio_en: '2026-09-17T19:45:00Z' }, TZ),
    huellaDe(base, TZ),
  );
  assert.notEqual(
    huellaDe({ ...base, ocurrio_en: '2026-09-18T18:30:00Z' }, TZ),
    huellaDe(base, TZ),
  );
});

test('el día se cuenta en Bogotá, no en UTC', () => {
  // 2026-09-18T02:00Z son las 21:00 del 17 en Bogotá. Si la huella se armara
  // en UTC, el mismo gasto de la noche daría dos claves distintas y el
  // duplicado de medianoche se colaría todas las veces.
  const nocheEnBogota = { ...base, ocurrio_en: '2026-09-18T02:00:00Z' };
  assert.ok(huellaDe(nocheEnBogota, TZ).includes('2026-09-17'));
});

test('distinto monto, distinta huella', () => {
  assert.notEqual(huellaDe({ ...base, monto: 31000 }, TZ), huellaDe(base, TZ));
});

test('sin comercio y sin medio sigue dando una huella utilizable', () => {
  const h = huellaDe({ ...base, comercio: null, medio: null }, TZ);
  assert.ok(h.includes('sin-comercio'));
  assert.ok(h.includes('sin-medio'));
});

test('la huella es legible: se puede ver por qué dos filas colisionaron', () => {
  assert.equal(huellaDe(base, TZ), '30000.00|almuerzo|2026-09-17|efectivo');
});
