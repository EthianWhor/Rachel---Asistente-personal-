/**
 * Rachel · comprobación del agente financiero
 *
 * Ejecuta las herramientas de verdad contra la base, como las ejecutaría
 * Gemini, y comprueba lo que devuelven. Lo que de verdad se prueba aquí es lo
 * que no se ve leyendo el código:
 *
 *   · que llamar dos veces a registrar_transaccion con lo mismo NO cree dos
 *     filas —el fallo que ya ocurrió con las tareas—;
 *   · que "$30.000" acabe siendo treinta mil y no treinta;
 *   · que una tarjeta a medias pida lo que falta con palabras en vez de
 *     reventar contra el CHECK.
 *
 * Todo lo que crea lleva el prefijo ZZ-prueba- y se borra al final.
 *
 *   node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-agente-finanzas.ts
 */

import { admin } from '../supabase/functions/_shared/db.ts';
import { crearHerramientasFinanzas } from '../supabase/functions/_shared/tools-finanzas.ts';

const sb = admin();
const TZ = 'America/Bogota';
const P = 'ZZ-prueba-';
let fallos = 0;

const herramientas = crearHerramientasFinanzas(sb, TZ, 'voz');
const usar = (nombre: string) => {
  const h = herramientas.find((x) => x.nombre === nombre);
  if (!h) throw new Error(`No existe la herramienta ${nombre}`);
  return (args: Record<string, unknown>) => h.ejecutar(args) as Promise<any>;
};

function comprobar(que: string, condicion: boolean, detalle: unknown = '') {
  console.log(`${condicion ? '  ok  ' : ' FALLA'}  ${que}${detalle ? `  ·  ${detalle}` : ''}`);
  if (!condicion) fallos += 1;
}

async function limpiar() {
  // El comodín va a los DOS lados. `registrar_pago_tarjeta` compone el
  // comercio como "Abono <tarjeta>", así que el prefijo queda en medio y un
  // `${P}%` lo dejaba atrás — y una fila de prueba olvidada en la base de
  // producción ensucia el flujo de caja de verdad.
  await sb.from('transactions').delete().like('comercio', `%${P}%`);
  await sb.from('savings_goals').delete().like('nombre', `%${P}%`);
  await sb.from('accounts').delete().like('nombre', `%${P}%`);
}

console.log('\n── Agente financiero: las herramientas, ejecutadas ──\n');
console.log(`  ${herramientas.length} herramientas: ${herramientas.map((h) => h.nombre).join(', ')}\n`);

try {
  await limpiar();

  /* 1 · Crear una cuenta */
  const cuenta = await usar('crear_cuenta')({
    nombre: `${P}Bancolombia`, tipo: 'ahorros', saldo_inicial: '1.500.000',
  });
  comprobar('crear_cuenta acepta "1.500.000" como millón y medio', !!cuenta.creada, JSON.stringify(cuenta.creada ?? cuenta));

  /* 2 · Una tarjeta a la que le faltan datos: pide, no revienta */
  const coja = await usar('crear_cuenta')({ nombre: `${P}Visa`, tipo: 'credito' });
  comprobar(
    'una tarjeta incompleta pide lo que falta',
    Array.isArray(coja.faltan) && coja.faltan.length === 3,
    (coja.faltan ?? []).join(', '),
  );

  /* 3 · La tarjeta completa */
  const visa = await usar('crear_cuenta')({
    nombre: `${P}Visa`, tipo: 'credito',
    cupo_total: 3_000_000, dia_corte: 15, dia_limite_pago: 5,
  });
  comprobar('crear_cuenta registra la tarjeta completa', !!visa.creada);

  /* 4 · El gasto por voz, con el monto escrito como lo diría un colombiano */
  const gasto = await usar('registrar_transaccion')({
    monto: '$30.000', comercio: `${P}almuerzo`, categoria: 'Comida fuera',
    cuenta: `${P}Bancolombia`, medio: 'efectivo',
  });
  comprobar('registrar_transaccion registra el gasto', !!gasto.registrado, gasto.registrado?.monto);
  comprobar(
    '"$30.000" se guardó como treinta mil, no como treinta',
    gasto.registrado?.monto?.includes('30.000'),
    gasto.registrado?.monto,
  );

  /* 5 · LA PRUEBA IMPORTANTE: el mismo gasto otra vez */
  const repetido = await usar('registrar_transaccion')({
    monto: 30000, comercio: `${P}almuerzo`, categoria: 'Comida fuera',
    cuenta: `${P}Bancolombia`, medio: 'efectivo',
  });
  comprobar('el mismo gasto dos veces NO se duplica', !!repetido.ya_estaba, JSON.stringify(repetido.ya_estaba ?? repetido));

  const { count } = await sb.from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('comercio', `${P}almuerzo`);
  comprobar('y en la base hay exactamente una fila', count === 1, `${count} fila(s)`);

  /* 6 · Un ingreso y un gasto con la tarjeta */
  await usar('registrar_transaccion')({
    monto: 2_000_000, tipo: 'ingreso', comercio: `${P}nomina`,
    categoria: 'Salario', cuenta: `${P}Bancolombia`,
  });
  await usar('registrar_transaccion')({
    monto: 450_000, comercio: `${P}mercado`, categoria: 'Mercado',
    cuenta: `${P}Visa`, medio: 'credito',
  });

  /* 7 · El saldo */
  const saldo = await usar('consultar_saldo')({});
  const mia = saldo.cuentas.find((c: any) => c.nombre === `${P}Bancolombia`);
  comprobar('consultar_saldo suma bien', mia?.saldo?.includes('3.470.000'), mia?.saldo);
  comprobar('y avisa de que el cupo no es dinero', typeof saldo.nota === 'string');

  /* 8 · La tarjeta */
  const tarjetas = await usar('estado_tarjetas')({});
  const visaEstado = tarjetas.tarjetas.find((t: any) => t.nombre === `${P}Visa`);
  comprobar('estado_tarjetas calcula el disponible', visaEstado?.disponible?.includes('2.550.000'), visaEstado?.disponible);
  comprobar('y dice cuándo corta y cuándo se paga',
    /en \d+ días/.test(visaEstado?.proximo_corte ?? '') && /en \d+ días/.test(visaEstado?.fecha_limite_pago ?? ''),
    visaEstado?.proximo_corte);

  /* 9 · El abono a la tarjeta baja la deuda */
  const abono = await usar('registrar_pago_tarjeta')({ tarjeta: `${P}Visa`, monto: 150_000 });
  comprobar('registrar_pago_tarjeta baja la deuda', abono.abonado?.deuda_ahora?.includes('300.000'), abono.abonado?.deuda_ahora);

  /* 10 · Los listados */
  const lista = await usar('listar_transacciones')({ dias: 1 });
  comprobar('listar_transacciones devuelve los movimientos', lista.movimientos.length >= 3, `${lista.movimientos.length}`);
  comprobar('y no suelta timestamps crudos al modelo',
    lista.movimientos.every((m: any) => !/\d{4}-\d{2}-\d{2}T/.test(m.cuando)),
    lista.movimientos[0]?.cuando);

  const resumen = await usar('resumen_gastos')({});
  comprobar('resumen_gastos agrupa por categoría', resumen.mes_en_curso.length > 0, `${resumen.mes_en_curso.length} categorías`);

  /* 11 · Metas */
  const meta = await usar('crear_meta_ahorro')({ nombre: `${P}viaje`, objetivo: 1_000_000 });
  comprobar('crear_meta_ahorro funciona', !!meta.creada, meta.creada?.objetivo);

  const abonoMeta = await usar('abonar_meta')({ meta: `${P}viaje`, monto: 250_000 });
  comprobar('abonar_meta suma y dice cuánto falta',
    abonoMeta.abonado?.falta?.includes('750.000'), abonoMeta.abonado?.falta);

  const metas = await usar('consultar_metas')({});
  comprobar('consultar_metas devuelve el porcentaje',
    metas.metas.find((m: any) => m.nombre === `${P}viaje`)?.pct === 25,
    metas.metas.find((m: any) => m.nombre === `${P}viaje`)?.pct);

  /* 12 · Errores que se devuelven en vez de reventar */
  const sinMonto = await usar('registrar_transaccion')({ monto: 'no sé', comercio: `${P}x` });
  comprobar('un monto ilegible se devuelve como error, no lanza', typeof sinMonto.error === 'string');

  const noExiste = await usar('registrar_pago_tarjeta')({ tarjeta: 'ZZZ-inexistente', monto: 1000 });
  comprobar('una tarjeta que no existe se explica con palabras', typeof noExiste.error === 'string');
} finally {
  await limpiar();
  console.log('\n  (datos de prueba borrados)');
}

console.log(
  fallos === 0
    ? '\n✔ El agente financiero hace lo que dice.\n'
    : `\n✖ ${fallos} comprobación(es) fallaron.\n`,
);
process.exit(fallos === 0 ? 0 : 1);
