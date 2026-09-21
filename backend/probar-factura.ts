/**
 * Rachel · leer una factura desde una foto que ya tengas
 *
 * Lo que hace la app cuando disparas la cámara, pero desde el PC y con un
 * archivo. Sirve para comprobar que Gemini lee bien tus facturas de verdad
 * —las de tu ciudad, tus comercios, tu papel— sin tener que montar el celular
 * cada vez.
 *
 * NO escribe nada en la base: solo enseña lo que se leyó. Registrarlo es cosa
 * de la conversación, y para eso está la app.
 *
 *   node --import ./src/compat/arranque.ts --env-file=../.env.local probar-factura.ts C:\ruta\factura.jpg
 */

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { admin, leerCategorias } from '../supabase/functions/_shared/db.ts';
import { extraerFactura } from '../supabase/functions/_shared/extraccion.ts';

const ruta = process.argv[2];

if (!ruta) {
  console.log('\n  Falta la foto.\n');
  console.log('  node --import ./src/compat/arranque.ts --env-file=../.env.local \\');
  console.log('       probar-factura.ts C:\\ruta\\a\\tu\\factura.jpg\n');
  process.exit(1);
}

const TIPOS: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
};

const mimeType = TIPOS[extname(ruta).toLowerCase()];
if (!mimeType) {
  console.log(`\n  No sé leer un ${extname(ruta)}. Usa jpg, png, webp o heic.\n`);
  process.exit(1);
}

const bytes = await readFile(ruta);
const kb = Math.round(bytes.length / 1024);

console.log(`\n── ${ruta} (${kb} KB) ──\n`);
if (kb > 3000) {
  console.log('  Aviso: pesa bastante. Desde el celular la app la comprime antes de subirla.\n');
}

const sb = admin();
const categorias = await leerCategorias(sb);

const inicio = Date.now();
const leido = await extraerFactura({
  imagen: { mimeType, datos: bytes.toString('base64') },
  categorias,
});
const segundos = ((Date.now() - inicio) / 1000).toFixed(1);

if (!leido.reconocido) {
  console.log(`  No es una factura. Lo que se ve: ${leido.que_es ?? 'no sabría decir'}`);
  console.log(`\n  (${segundos}s)\n`);
  process.exit(0);
}

console.log(`  ${leido.movimientos.length} movimiento(s), leídos en ${segundos}s:\n`);

for (const m of leido.movimientos) {
  const plata = new Intl.NumberFormat('es-CO', {
    style: 'currency', currency: m.moneda, maximumFractionDigits: 0,
  }).format(m.total);

  console.log(`  ${plata}`);
  console.log(`     comercio   ${m.comercio ?? '—'}`);
  console.log(`     fecha      ${m.fecha ?? '— (no venía en la factura)'}`);
  console.log(`     categoría  ${m.categoria ?? '—'}`);
  console.log(`     medio      ${m.medio ?? '—'}`);
  console.log(
    `     confianza  ${m.confianza}` +
    (m.confianza < 0.8 ? '  ← entraría como "por revisar"' : ''),
  );
  console.log('');
}
