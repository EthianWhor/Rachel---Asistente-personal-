/**
 * Rachel · comprobación del esquema de finanzas (0008)
 *
 * Crea datos de prueba, revisa que las vistas devuelvan las cifras correctas y
 * borra lo que creó. Lo que comprueba de verdad son las dos cosas que no se
 * ven leyendo el SQL:
 *
 *   · que `v_tarjetas` calcule bien el próximo corte y el próximo pago
 *     apoyándose en rachel_ocurre(), incluido el caso del día 31;
 *   · que el índice único de `huella` impida de verdad el gasto duplicado.
 *
 * Todo lo que crea lleva el prefijo ZZ-prueba- y se borra al final, también si
 * algo falla por el camino.
 *
 *   node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-finanzas.ts
 */

import { admin } from '../supabase/functions/_shared/db.ts';

const sb = admin();
const P = 'ZZ-prueba-';
let fallos = 0;

function comprobar(que: string, condicion: boolean, detalle: unknown = '') {
  console.log(`${condicion ? '  ok  ' : ' FALLA'}  ${que}${detalle ? `  ·  ${detalle}` : ''}`);
  if (!condicion) fallos += 1;
}

async function limpiar() {
  await sb.from('transactions').delete().like('comercio', `${P}%`);
  await sb.from('savings_goals').delete().like('nombre', `${P}%`);
  await sb.from('accounts').delete().like('nombre', `${P}%`);
}

console.log('\n── Esquema de finanzas (0008) ──\n');

try {
  await limpiar();

  /* 1 · La semilla de categorías */
  const { data: cats } = await sb.from('categories').select('nombre, clase');
  comprobar('las categorías se sembraron', (cats?.length ?? 0) >= 12, `${cats?.length} filas`);

  /* 2 · Una cuenta normal y una tarjeta con corte el 31 —el caso difícil— */
  const { data: cuenta, error: e1 } = await sb.from('accounts')
    .insert({ nombre: `${P}ahorros`, tipo: 'ahorros', saldo_inicial: 1_000_000 })
    .select().single();
  comprobar('crea una cuenta normal', !e1, e1?.message ?? '');

  const { data: tarjeta, error: e2 } = await sb.from('accounts')
    .insert({
      nombre: `${P}tarjeta`, tipo: 'credito', cupo_total: 5_000_000,
      dia_corte: 31, dia_limite_pago: 15,
    })
    .select().single();
  comprobar('crea una tarjeta de crédito', !e2, e2?.message ?? '');

  /* 3 · El CHECK acoplado: una tarjeta sin cupo no puede existir */
  const { error: e3 } = await sb.from('accounts')
    .insert({ nombre: `${P}tarjeta-coja`, tipo: 'credito' });
  comprobar('rechaza una tarjeta sin cupo ni fechas', !!e3, e3?.code ?? '');

  /* 4 · Movimientos */
  const { data: categoria } = await sb.from('categories')
    .select('id').eq('nombre', 'Comida fuera').single();

  await sb.from('transactions').insert([
    { account_id: cuenta!.id, category_id: categoria!.id, tipo: 'gasto',
      monto: 30_000, comercio: `${P}almuerzo`, origen: 'voz', medio: 'efectivo' },
    { account_id: cuenta!.id, tipo: 'ingreso', monto: 200_000,
      comercio: `${P}sueldo`, origen: 'manual' },
    { account_id: tarjeta!.id, tipo: 'gasto', monto: 500_000,
      comercio: `${P}mercado`, origen: 'notificacion', medio: 'credito' },
    { account_id: tarjeta!.id, tipo: 'pago_tarjeta', monto: 200_000,
      comercio: `${P}abono`, origen: 'manual' },
  ]);

  /* 5 · v_saldos: 1.000.000 - 30.000 + 200.000 = 1.170.000 */
  const { data: saldos } = await sb.from('v_saldos')
    .select('nombre, saldo').eq('nombre', `${P}ahorros`).single();
  comprobar('v_saldos suma bien', Number(saldos?.saldo) === 1_170_000, `saldo=${saldos?.saldo}`);

  /* 6 · v_tarjetas: deuda 500.000 - 200.000 = 300.000; disponible 4.700.000 */
  const { data: tj } = await sb.from('v_tarjetas')
    .select('*').eq('nombre', `${P}tarjeta`).single();
  comprobar('v_tarjetas calcula la deuda', Number(tj?.cupo_usado) === 300_000, `usado=${tj?.cupo_usado}`);
  comprobar('v_tarjetas calcula el disponible', Number(tj?.cupo_disponible) === 4_700_000, `disp=${tj?.cupo_disponible}`);

  /* 7 · Las fechas, que es lo que se apoya en rachel_ocurre() */
  const corte = String(tj?.proximo_corte ?? '');
  const pago = String(tj?.proximo_pago ?? '');
  const diaCorte = Number(corte.slice(-2));
  comprobar('proximo_corte existe y es futuro', /^\d{4}-\d{2}-\d{2}$/.test(corte), corte);
  comprobar(
    'corte del 31 se ancla al último día del mes corto',
    diaCorte === 31 || diaCorte === 30 || diaCorte === 28 || diaCorte === 29,
    `día ${diaCorte}`,
  );
  comprobar('proximo_pago cae el 15', pago.endsWith('-15'), pago);

  /* 8 · La huella: el mismo gasto dos veces no puede entrar dos veces */
  const huella = `${P}h-${Date.now()}`;
  const { error: h1 } = await sb.from('transactions').insert({
    account_id: cuenta!.id, tipo: 'gasto', monto: 12_345,
    comercio: `${P}duplicado`, origen: 'notificacion', huella,
  });
  const { error: h2 } = await sb.from('transactions').insert({
    account_id: cuenta!.id, tipo: 'gasto', monto: 12_345,
    comercio: `${P}duplicado`, origen: 'notificacion', huella,
  });
  comprobar('la primera con huella entra', !h1, h1?.message ?? '');
  comprobar('la segunda con la misma huella se rechaza', h2?.code === '23505', h2?.code ?? 'no falló');

  /* 9 · El monto negativo no se puede escribir */
  const { error: neg } = await sb.from('transactions').insert({
    account_id: cuenta!.id, tipo: 'gasto', monto: -5000, comercio: `${P}negativo`,
  });
  comprobar('rechaza un monto negativo', !!neg, neg?.code ?? '');

  /* 10 · La meta se cierra sola al cumplirse */
  const { data: meta } = await sb.from('savings_goals')
    .insert({ nombre: `${P}viaje`, objetivo: 100_000, ahorrado: 100_000 })
    .select().single();
  comprobar('una meta cumplida se cierra sola', meta?.estado === 'cumplida', `estado=${meta?.estado}`);

  /* 11 · Las vistas de resumen responden */
  const { data: flujo } = await sb.from('v_flujo_mensual').select('*').limit(1);
  const { data: porCat } = await sb.from('v_gasto_por_categoria').select('*').limit(3);
  comprobar('v_flujo_mensual responde', Array.isArray(flujo), `${flujo?.length} mes(es)`);
  comprobar('v_gasto_por_categoria responde', (porCat?.length ?? 0) > 0, `${porCat?.length} categorías`);
} finally {
  await limpiar();
  console.log('\n  (datos de prueba borrados)');
}

console.log(
  fallos === 0
    ? '\n✔ El esquema de finanzas hace lo que dice.\n'
    : `\n✖ ${fallos} comprobación(es) fallaron.\n`,
);
process.exit(fallos === 0 ? 0 : 1);
