/**
 * Rachel · comprobación de la ingesta sin fricción
 *
 * Manda notificaciones de bancos colombianos al webhook, como las mandaría
 * MacroDroid desde el celular, y comprueba qué acabó en la base.
 *
 * Lo que de verdad se prueba son los tres modos de fallo que arruinarían la
 * demo en vivo:
 *
 *   · que la misma notificación dos veces no cree dos gastos;
 *   · que un aviso de saldo o un código de verificación NO se registren como
 *     compras —registrar un cobro que no ocurrió es peor que no registrar
 *     nada, porque nadie lo va a ir a buscar—;
 *   · que "$85.400" sean ochenta y cinco mil cuatrocientos.
 *
 * Necesita el servidor levantado:  npm start
 *
 *   node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-ingesta.ts
 */

import { admin } from '../supabase/functions/_shared/db.ts';

const sb = admin();
const URL = `http://127.0.0.1:${process.env.RACHEL_PUERTO ?? 8791}`;
const SECRETO = process.env.RACHEL_WEBHOOK_SECRETO ?? '';
const MARCA = 'ZZPRUEBA';
let fallos = 0;

function comprobar(que: string, condicion: boolean, detalle: unknown = '') {
  console.log(`${condicion ? '  ok  ' : ' FALLA'}  ${que}${detalle ? `  ·  ${detalle}` : ''}`);
  if (!condicion) fallos += 1;
}

/** Cada notificación lleva la marca para poder borrar solo lo de la prueba. */
const enviar = (texto: string, app: string) =>
  fetch(`${URL}/webhook/banco`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rachel-Secreto': SECRETO },
    body: JSON.stringify({ texto, app }),
  });

async function limpiar() {
  /* Se borra por el texto CRUDO, no por el comercio.
   *
   * El comercio lo escribe Gemini leyendo la notificación, y limpia lo que le
   * sobra: de "ZZPRUEBA MARIA LOPEZ" se queda con "MARIA LOPEZ" — hace bien su
   * trabajo, pero se lleva la marca por delante. Esas filas sobrevivían a la
   * limpieza, y en la siguiente corrida su huella coincidía y el gasto entraba
   * como duplicado, haciendo fallar un test por algo que funcionaba.
   *
   * `crudo` guarda la notificación tal como llegó, y ahí la marca sigue. */
  await sb.from('transactions').delete().filter('crudo->>texto', 'ilike', `%${MARCA}%`);
  await sb.from('transactions').delete().ilike('comercio', `%${MARCA}%`);
  await sb.from('bank_notifications').delete().ilike('texto', `%${MARCA}%`);
}

/** El webhook contesta antes de procesar, así que hay que esperar el efecto. */
async function esperarNotificaciones(cuantas: number) {
  for (let i = 0; i < 40; i++) {
    const { count } = await sb
      .from('bank_notifications')
      .select('id', { count: 'exact', head: true })
      .ilike('texto', `%${MARCA}%`)
      .eq('procesada', true);
    if ((count ?? 0) >= cuantas) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}

console.log('\n── Ingesta sin fricción ──\n');

if (!SECRETO) {
  console.log(' FALLA  No hay RACHEL_WEBHOOK_SECRETO en .env.local\n');
  process.exit(1);
}

try {
  await fetch(`${URL}/salud`);
} catch {
  console.log(`  El servidor no responde en ${URL}. Levántalo con: npm start\n`);
  process.exit(1);
}

try {
  await limpiar();

  /* 1 · El secreto es lo único que separa esto de que cualquiera invente gastos */
  const sinSecreto = await fetch(`${URL}/webhook/banco`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texto: 'lo que sea' }),
  });
  comprobar('sin el secreto responde 401', sinSecreto.status === 401, `HTTP ${sinSecreto.status}`);

  const malSecreto = await fetch(`${URL}/webhook/banco`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rachel-Secreto': 'equivocado' },
    body: JSON.stringify({ texto: 'lo que sea' }),
  });
  comprobar('con un secreto falso responde 401', malSecreto.status === 401, `HTTP ${malSecreto.status}`);

  /* 2 · Una compra de verdad */
  const compra = `Bancolombia: Compra por $85.400 en ${MARCA} SUPERMERCADO con tu Tarjeta de Credito *1234. Si no fuiste tu, llamanos.`;
  const r1 = await enviar(compra, 'Bancolombia');
  comprobar('el webhook contesta 200 enseguida', r1.status === 200, `HTTP ${r1.status}`);

  /* 3 · La misma, otra vez: MacroDroid reintenta cuando algo falla */
  await esperarNotificaciones(1);
  await enviar(compra, 'Bancolombia');

  /* 4 · Cosas que NO son compras */
  await enviar(`Bancolombia: Tu saldo disponible ${MARCA} es de $1.240.500 al corte de hoy.`, 'Bancolombia');
  await enviar(`Tu codigo de verificacion ${MARCA} es 884201. No lo compartas.`, 'Bancolombia');
  await enviar(`Nequi: Enviaste $23.000 a ${MARCA} MARIA LOPEZ. Tu saldo es $412.300.`, 'Nequi');

  await esperarNotificaciones(5);

  /* ── Lo que quedó ── */
  const { data: txs } = await sb
    .from('transactions')
    .select('monto, comercio, medio, origen, estado, huella')
    .filter('crudo->>texto', 'ilike', `%${MARCA}%`);

  const filas = txs ?? [];
  comprobar('quedaron 2 gastos, no 5', filas.length === 2, `${filas.length} fila(s)`);

  const mercado = filas.find((t) => t.comercio?.includes('SUPERMERCADO'));
  comprobar('"$85.400" son ochenta y cinco mil cuatrocientos', Number(mercado?.monto) === 85400, mercado?.monto);
  comprobar('la compra con tarjeta se marcó como crédito', mercado?.medio === 'credito', mercado?.medio ?? '—');
  comprobar('y su origen es la notificación', mercado?.origen === 'notificacion', mercado?.origen);

  const nequi = filas.find((t) => t.comercio?.includes('MARIA'));
  comprobar('el envío de Nequi se registró', Number(nequi?.monto) === 23000, nequi?.monto);
  comprobar('y con medio nequi', nequi?.medio === 'nequi', nequi?.medio ?? '—');

  /* ── Que las descartadas quedaran registradas como tales ── */
  const { data: notifs } = await sb
    .from('bank_notifications')
    .select('texto, procesada, error')
    .ilike('texto', `%${MARCA}%`);

  const todas = notifs ?? [];
  comprobar('se guardaron las 5 notificaciones', todas.length === 5, `${todas.length}`);
  comprobar(
    'el aviso de saldo se descartó, no se registró',
    todas.some((n) => n.texto.includes('saldo disponible') && n.error?.includes('No era un movimiento')),
  );
  comprobar(
    'el código de verificación se descartó',
    todas.some((n) => n.texto.includes('codigo de verificacion') && n.error?.includes('No era un movimiento')),
  );
  comprobar(
    'el duplicado se detectó por la huella',
    todas.some((n) => n.error?.includes('ya estaban registrados')),
  );
  comprobar('ninguna quedó sin procesar', todas.every((n) => n.procesada), '');
} finally {
  await limpiar();
  console.log('\n  (datos de prueba borrados)');
}

console.log(
  fallos === 0
    ? '\n✔ La ingesta registra lo que es un gasto y descarta lo que no.\n'
    : `\n✖ ${fallos} comprobación(es) fallaron.\n`,
);
process.exit(fallos === 0 ? 0 : 1);
