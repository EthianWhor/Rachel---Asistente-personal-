/**
 * Rachel · pruebas del dibujo de la agenda
 *
 *   node --test supabase/functions/_shared/agenda-visual_test.ts
 *
 * Lo que se prueba aquí es lo que de verdad se rompe en un móvil: una línea
 * demasiado larga hace *wrap* dentro del <pre> y la rejilla entera se
 * desalinea. Eso no se ve en un test de "devuelve algo", así que se mide el
 * ancho de cada línea.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ANCHO_MAX,
  pintarDia,
  pintarSemana,
  type FilaAgenda,
  type FilaCarga,
} from './agenda-visual.ts';

const TZ = 'America/Bogota';

/**
 * Las líneas del bloque monoespaciado, que son las que tienen que encajar.
 *
 * Se deshace el escapado antes de devolverlas: lo que ocupa columnas en la
 * pantalla es el '&', no los cinco caracteres de '&amp;'. Medir el HTML crudo
 * daría por larga una línea que se ve corta.
 */
function lineasDeRejilla(texto: string): string[] {
  const pre = texto.match(/<pre>([\s\S]*?)<\/pre>/);
  if (!pre) return [];
  return pre[1].split('\n').map((l) =>
    l.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  );
}

const bloque = (parche: Partial<FilaAgenda> = {}): FilaAgenda => ({
  origen: 'tarea',
  titulo: 'Laboratorio de redes',
  contexto: 'Universidad',
  inicio: '2026-09-11T13:30:00Z',   // 08:30 en Bogotá
  fin: '2026-09-11T15:00:00Z',      // 10:00
  estado: 'sugerido',
  minutos: 90,
  ...parche,
});

const dia = (parche: Partial<FilaCarga> = {}): FilaCarga => ({
  dia: '2026-09-09',
  horas_agendadas: 1.5,
  horas_fijas: 6.5,
  horas_max_por_dia: 3,
  es_hoy: false,
  sobrecargado: false,
  ...parche,
});

/** Una fecha de todo el día: cero minutos, e inicio = fin. */
const fecha = (parche: Partial<FilaAgenda> = {}): FilaAgenda => ({
  origen: 'evento',
  titulo: 'Cumpleaños de mamá',
  contexto: 'Fechas',
  inicio: '2026-09-11T05:00:00Z',   // 00:00 en Bogotá
  fin: '2026-09-11T05:00:00Z',
  estado: 'confirmado',
  minutos: 0,
  ...parche,
});

/* ═══════════════ Vista de un día ═══════════════ */

test('una fecha de todo el día no desalinea la rejilla', () => {
  // '◆◆' son dos columnas como '██', y 'día' cuatro como '1h30'. Si alguna de
  // las dos creciera, la rejilla entera haría wrap en el móvil.
  const vista = pintarDia('2026-09-11', [fecha(), bloque()], TZ);

  for (const linea of lineasDeRejilla(vista.texto)) {
    assert.ok(
      [...linea].length <= ANCHO_MAX,
      `línea de ${[...linea].length} columnas: ${linea}`,
    );
  }
});

test('una fecha no se dibuja como un bloque de estudio aceptado', () => {
  // Llega con estado 'confirmado', así que sin la rama por origen caería en la
  // marca de "aceptado" y parecería trabajo que Ethian se comprometió a hacer.
  const vista = pintarDia('2026-09-11', [fecha()], TZ);

  assert.ok(vista.texto.includes('◆◆'), vista.texto);
  assert.ok(!vista.texto.includes('▓▓'), vista.texto);
  assert.ok(vista.texto.includes('1 fecha'), vista.texto);
});

test('ninguna línea del día se pasa del ancho, ni con títulos larguísimos', () => {
  const vista = pintarDia('2026-09-11', [
    bloque(),
    bloque({
      titulo: 'Entrega final del proyecto integrador de bases de datos II',
      inicio: '2026-09-11T19:00:00Z',
      fin: '2026-09-11T23:00:00Z',
      minutos: 240,
      origen: 'fijo',
      contexto: 'EKS',
      estado: 'confirmado',
    }),
  ], TZ);

  const largas = lineasDeRejilla(vista.texto)
    .filter((l) => [...l].length > ANCHO_MAX);

  assert.deepEqual(largas, [], `estas líneas hacen wrap en el móvil`);
});

test('escapa el HTML de los títulos', () => {
  const vista = pintarDia('2026-09-11', [
    bloque({ titulo: 'Taller <b>A</b> & B' }),
  ], TZ);

  assert.ok(
    !vista.texto.includes('<b>A</b>'),
    'un título con etiquetas rompería el parseo HTML de Telegram',
  );
  assert.ok(vista.texto.includes('&amp;'), 'el & tiene que ir escapado');
});

test('un día vacío lo dice, sin dejar una rejilla en blanco', () => {
  const vista = pintarDia('2026-09-13', [], TZ);

  assert.equal(lineasDeRejilla(vista.texto).length, 0, 'no debe emitir <pre> vacío');
  assert.match(vista.texto, /nada agendado/i);
});

test('muestra las horas en la zona de Ethian, no en UTC', () => {
  // 13:30 UTC son las 08:30 en Bogotá. Mostrar "13:30" sería el bug que ya
  // ocurrió una vez con las horas que se le pasaban al modelo.
  const vista = pintarDia('2026-09-11', [bloque()], TZ);

  assert.ok(vista.texto.includes('08:30'), 'esperaba la hora local');
  assert.ok(!vista.texto.includes('13:30'), 'no debe aparecer la hora UTC');
});

/* ═══════════════ Navegación ═══════════════ */

test('el primer día del horizonte no ofrece ir hacia atrás', () => {
  const vista = pintarDia('2026-09-09', [bloque()], TZ, {
    hoy: '2026-09-09',
    ultimo: '2026-09-22',
  });

  const datos = vista.botones.flat().map((b) => b.dato);
  assert.ok(!datos.includes('ag:2026-09-08'), 'no hay agenda antes de hoy');
  assert.ok(datos.includes('ag:2026-09-10'), 'sí debe poder avanzar');
});

test('el último día del horizonte no ofrece ir hacia delante', () => {
  const vista = pintarDia('2026-09-22', [bloque()], TZ, {
    hoy: '2026-09-09',
    ultimo: '2026-09-22',
  });

  const datos = vista.botones.flat().map((b) => b.dato);
  assert.ok(!datos.includes('ag:2026-09-23'), 'el horizonte son 14 días');
  assert.ok(datos.includes('ag:2026-09-21'), 'sí debe poder retroceder');
});

/* ═══════════════ Vista de la semana ═══════════════ */

test('ninguna línea de la semana se pasa del ancho', () => {
  const vista = pintarSemana([
    dia({ es_hoy: true }),
    dia({ dia: '2026-09-10', horas_agendadas: 3 }),
    dia({ dia: '2026-09-11', horas_agendadas: 12.5, sobrecargado: true }),
    dia({ dia: '2026-09-12', horas_agendadas: 0 }),
  ], TZ);

  const largas = lineasDeRejilla(vista.texto)
    .filter((l) => [...l].length > ANCHO_MAX);

  assert.deepEqual(largas, [], 'la rejilla de la semana se desalinea');
});

test('un día sobrecargado se marca y su barra no desborda', () => {
  const vista = pintarSemana([
    dia({ dia: '2026-09-11', horas_agendadas: 12.5, sobrecargado: true }),
  ], TZ);

  const linea = lineasDeRejilla(vista.texto)[0];

  assert.ok(linea.includes('⚠'), 'esperaba la marca de sobrecarga');
  assert.equal(
    (linea.match(/█/g) ?? []).length,
    10,
    'la barra se llena pero no crece más allá de su ancho',
  );
});

test('cada día de la semana es un botón para ver su detalle', () => {
  const vista = pintarSemana([
    dia({ dia: '2026-09-09', es_hoy: true }),
    dia({ dia: '2026-09-10' }),
  ], TZ);

  const datos = vista.botones.flat().map((b) => b.dato);
  assert.deepEqual(datos, ['ag:2026-09-09', 'ag:2026-09-10']);
});
