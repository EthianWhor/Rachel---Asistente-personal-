/**
 * Rachel · pruebas del bucle de conversación
 *
 *   node --test supabase/functions/_shared/gemini_test.ts
 *
 * Gemini se simula reemplazando `fetch`: cada prueba decide qué responde el
 * «modelo» en cada petición. No hay red.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).Deno = { env: { get: (k: string) => (k === 'GEMINI_API_KEY' ? 'x' : undefined) } };

const { conversar } = await import('./gemini.ts');

/** Responde con `responder(cuerpo, n)` y guarda los cuerpos recibidos. */
function simular(responder: (cuerpo: any, n: number) => unknown) {
  const cuerpos: any[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const cuerpo = JSON.parse(String(init.body));
    cuerpos.push(cuerpo);
    return new Response(JSON.stringify(responder(cuerpo, cuerpos.length)), { status: 200 });
  }) as typeof fetch;
  return cuerpos;
}

const llamada = (name: string) => ({ candidates: [{ content: { parts: [{ functionCall: { name, args: {} } }] } }] });
const texto = (t: string) => ({ candidates: [{ content: { parts: [{ text: t }] } }] });

const herramienta = (nombre: string) => ({
  nombre, descripcion: '', parametros: { type: 'object', properties: {} },
  ejecutar: async () => ({ ok: true }),
});

test('si se agotan las rondas tras hacer algo, se pide la respuesta sin herramientas', async () => {
  const cuerpos = simular((c) => (c.toolConfig ? texto('Te mandé la propuesta.') : llamada('h')));

  const r = await conversar({
    sistema: 's', historial: [], mensaje: 'm', herramientas: [herramienta('h')], maxRondas: 3,
  });

  assert.equal(r.texto, 'Te mandé la propuesta.');
  assert.equal(r.acciones.length, 3);
  const ultimo = cuerpos.at(-1);
  assert.deepEqual(ultimo.toolConfig, { functionCallingConfig: { mode: 'NONE' } });
  // El modelo ve los resultados de la última ronda antes de redactar.
  assert.ok(ultimo.contents.at(-1).parts[0].functionResponse);
});

test('si tampoco redacta, no dice que se enredó: dice que lo hizo', async () => {
  simular(() => llamada('h'));
  const r = await conversar({
    sistema: 's', historial: [], mensaje: 'm', herramientas: [herramienta('h')], maxRondas: 2,
  });
  assert.doesNotMatch(r.texto, /enred/i);
  assert.match(r.texto, /hice/i);
});

test('sin haber hecho nada, sigue pidiendo que lo diga más simple', async () => {
  simular(() => llamada('no_existe'));
  const r = await conversar({
    sistema: 's', historial: [], mensaje: 'm', herramientas: [herramienta('h')], maxRondas: 2,
  });
  assert.match(r.texto, /más simple/);
  assert.equal(r.acciones.length, 0);
});

test('una respuesta normal no gasta la petición extra', async () => {
  const cuerpos = simular((_c, n) => (n === 1 ? llamada('h') : texto('Listo, creado.')));
  const r = await conversar({
    sistema: 's', historial: [], mensaje: 'm', herramientas: [herramienta('h')], maxRondas: 3,
  });
  assert.equal(r.texto, 'Listo, creado.');
  assert.equal(cuerpos.length, 2);
});
