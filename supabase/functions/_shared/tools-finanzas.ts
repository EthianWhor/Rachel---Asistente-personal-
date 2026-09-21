/**
 * Rachel · herramientas del agente financiero
 *
 * Hermano de `tools.ts`, con las mismas reglas: cada herramienta devuelve
 * datos y nunca frases hechas, los errores de Ethian se devuelven y los de
 * Postgres se lanzan, y nada de lo que sale del modelo toca la base sin pasar
 * antes por el saneamiento.
 *
 * VIVE EN `_shared/` Y NO EN EL BACKEND LOCAL
 *
 * El orquestador nuevo corre en el PC, pero estas herramientas no necesitan
 * nada que solo Node tenga —eso es cosa del correo, que sí pide una conexión
 * TCP cruda—. Dejarlas aquí sale gratis y hace que registrar un gasto por
 * Telegram funcione igual, con el portátil apagado, que es cuando de verdad se
 * gasta el dinero: en la calle.
 *
 * EL DINERO NO SE CALCULA AQUÍ
 *
 * Saldos, cupos y porcentajes salen de las vistas de 0008, en `numeric`. Este
 * archivo lee y escribe; no suma. Es la misma división que hay entre
 * `planner.ts` y Gemini, con un motivo extra: los números de JavaScript son
 * binarios y 0.1 + 0.2 no da 0.3.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Herramienta } from './gemini.ts';
import {
  acotar, aNumero, diaLocal, normalizarDescripcion, normalizarFecha,
} from './sanear.ts';

/* ═══════════════ La parte del prompt que enseña a usarlas ═══════════════ */

export const SECCION_FINANZAS = `
CÓMO LLEVAS EL DINERO

- Cuando Ethian diga que gastó, pagó, compró o recibió algo, regístralo con
  registrar_transaccion. No preguntes por confirmación para algo que ya pasó:
  él está contando un hecho, no pidiendo permiso.
- Si no dice de qué cuenta salió, no lo inventes ni preguntes: regístralo sin
  cuenta. Es mejor un gasto registrado sin cuenta que un gasto perdido.
- Los montos en Colombia se dicen en miles: "treinta mil" son 30000 y "un
  millón doscientos" son 1200000. Nunca registres 30 cuando te dicen "treinta
  mil".
- Elige la categoría por lo que se compró, no por dónde. Un almuerzo en un
  supermercado es Comida fuera; el mercado de la semana es Mercado.
- Una TARJETA DE CRÉDITO no es una cuenta con dinero: es un cupo. Cuando
  pregunte cuánto tiene, no sumes el cupo disponible a sus ahorros — eso es
  deuda que puede pedir, no plata que tiene.
- Si pregunta si le alcanza para algo, mira el saldo Y lo que ya está
  comprometido este mes. Responder solo con el saldo de hoy es engañarle.
- Cada movimiento trae en "como_entro" de dónde salió. Que una compra haya
  entrado sola por la notificación del banco NO significa que esté en duda:
  significa que Ethian no tuvo que apuntarla. Puedes mencionarlo como algo
  bueno —"ya te la registré sola"— pero nunca como una advertencia.
- Lo que de verdad está en duda trae "por_revisar". Solo eso. Si no lo trae,
  está confirmado, y decir lo contrario es hacerle desconfiar de sus propias
  cuentas.
`.trim();

/* ═══════════════ Saneamiento ═══════════════ */

const TIPOS_MOV = new Set(['gasto', 'ingreso', 'transferencia', 'pago_tarjeta']);
const MEDIOS = new Set([
  'efectivo', 'debito', 'credito', 'transferencia', 'pse', 'nequi', 'daviplata',
]);
const ORIGENES = new Set(['voz', 'foto', 'notificacion', 'manual', 'telegram']);

/** Tope duro: mil millones. Por encima, el modelo se equivocó de escala. */
const MAX_MONTO = 1_000_000_000;

/** Cómo contarle a Gemini de dónde salió una fila, sin que lo interprete. */
const COMO_ENTRO: Record<string, string> = {
  voz: 'la dictó él',
  foto: 'la leí de una foto de la factura',
  notificacion: 'llegó sola por la notificación del banco',
  telegram: 'la escribió por Telegram',
  manual: 'registrada a mano',
};

/**
 * Convierte a número lo que el modelo diga que es dinero.
 *
 * El caso que obliga a escribir esto es colombiano: aquí el punto separa
 * miles, así que `Number('30.000')` devuelve 30 —treinta pesos en vez de
 * treinta mil— y el gasto entraría mil veces más pequeño sin que nada falle.
 * Un error silencioso de tres órdenes de magnitud es peor que un insert
 * rechazado.
 *
 * La regla: se mira el último separador. Si detrás quedan tres dígitos era de
 * miles; si quedan uno o dos, era decimal.
 *
 *   '$ 30.000 COP' → 30000      '30.000,50' → 30000.5
 *   '1.234.567'    → 1234567    '12,5'      → 12.5
 */
export function normalizarMonto(v: unknown): number | null {
  const redondear = (n: number) =>
    Number.isFinite(n) && n > 0 ? Math.round(acotar(n, 0.01, MAX_MONTO) * 100) / 100 : null;

  if (typeof v === 'number') return redondear(v);
  if (typeof v !== 'string') return null;

  const limpio = v.replace(/[^\d.,]/g, '');
  if (!limpio) return null;

  const sep = Math.max(limpio.lastIndexOf(','), limpio.lastIndexOf('.'));
  if (sep === -1) return redondear(Number(limpio));

  const traselSeparador = limpio.length - sep - 1;
  if (traselSeparador === 3) return redondear(Number(limpio.replace(/[.,]/g, '')));

  const entero = limpio.slice(0, sep).replace(/[.,]/g, '');
  return redondear(Number(`${entero || '0'}.${limpio.slice(sep + 1)}`));
}

const enConjunto = (v: unknown, conjunto: Set<string>, porDefecto: string | null) => {
  const s = typeof v === 'string' ? v.toLowerCase().trim() : '';
  return conjunto.has(s) ? s : porDefecto;
};

/* ── Presentación ──
 * Igual que con las horas en tools.ts: nada crudo hacia el modelo. Un 30000
 * pelado invita a leerlo como "trescientos" o "tres mil"; el texto formateado
 * no deja margen. */
const pesos = (n: number | string, moneda = 'COP') =>
  new Intl.NumberFormat('es-CO', {
    style: 'currency', currency: moneda, maximumFractionDigits: 0,
  }).format(Number(n));

const diaLargo = (iso: string, tz: string) =>
  new Date(iso).toLocaleDateString('es-CO', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: tz,
  });

/* ═══════════════ La huella ═══════════════ */

/**
 * La clave que impide registrar dos veces el mismo gasto.
 *
 * El mismo almuerzo puede llegar por tres caminos a la vez: la notificación
 * del banco que reenvía el celular, la foto de la factura, y el propio Gemini
 * llamando a la herramienta una vez por ronda. Con las tareas pasó de verdad:
 * cinco idénticas en 1,3 segundos, exactamente MAX_RONDAS.
 *
 * No se usa un hash a propósito. La columna es `text` y no hay nada que
 * proteger: dejarla legible permite mirar dos filas que colisionaron y ver de
 * un vistazo por qué. Un sha256 obligaría a adivinarlo.
 */
export function huellaDe(
  fila: { monto: number; comercio: string | null; ocurrio_en: string; medio: string | null },
  tz: string,
): string {
  const comercio = (fila.comercio ?? '')
    .toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ').trim() || 'sin-comercio';

  return [
    fila.monto.toFixed(2),
    comercio,
    diaLocal(fila.ocurrio_en, tz),
    fila.medio ?? 'sin-medio',
  ].join('|');
}

/* ═══════════════ Búsquedas ═══════════════ */

type Hallazgo<T> = { ok: true; fila: T } | { ok: false; respuesta: Record<string, unknown> };

/**
 * Resuelve un nombre aproximado contra una tabla. Mismo contrato que
 * `buscarUno()` de tools.ts: con varias coincidencias devuelve `ambiguo` para
 * que Gemini pregunte, en vez de elegir por su cuenta.
 */
async function buscarPorNombre(
  sb: SupabaseClient,
  tabla: 'accounts' | 'categories' | 'savings_goals',
  quees: string,
  nombre: string,
  filtro?: { columna: string; valor: unknown },
): Promise<Hallazgo<Record<string, any>>> {
  const texto = (nombre ?? '').trim();
  if (!texto) return { ok: false, respuesta: { error: `Necesito el nombre de la ${quees}.` } };

  let q = sb.from(tabla).select('*').ilike('nombre', `%${texto}%`).limit(3);
  if (filtro) q = q.eq(filtro.columna, filtro.valor);

  const { data, error } = await q;
  if (error) throw new Error(error.message);

  const filas = (data ?? []) as Record<string, any>[];
  if (!filas.length) {
    return { ok: false, respuesta: { error: `No encontré ninguna ${quees} como «${texto}».` } };
  }
  if (filas.length > 1) {
    return { ok: false, respuesta: { ambiguo: filas.map((f) => f.nombre as string) } };
  }
  return { ok: true, fila: filas[0] };
}

/** Igual que arriba pero sin ruido: si no hay nombre o no acierta, null. */
async function idPorNombre(
  sb: SupabaseClient,
  tabla: 'accounts' | 'categories',
  nombre?: unknown,
): Promise<string | null> {
  if (typeof nombre !== 'string' || !nombre.trim()) return null;
  const { data } = await sb.from(tabla).select('id').ilike('nombre', `%${nombre.trim()}%`).limit(1);
  return data?.[0]?.id ?? null;
}

/* ═══════════════ Las herramientas ═══════════════ */

/**
 * @param tz zona de Ethian. Obligatoria: la huella se calcula sobre el día
 *           LOCAL, y en UTC un gasto de las 8 de la noche cae al día siguiente,
 *           con lo que el duplicado de la medianoche se colaría.
 * @param origen por dónde llegó el movimiento. Lo fija quien construye las
 *           herramientas, no el modelo: si lo decidiera él, la trazabilidad de
 *           la ingesta automática dejaría de significar nada.
 */
export function crearHerramientasFinanzas(
  sb: SupabaseClient,
  tz: string,
  origen: 'voz' | 'foto' | 'notificacion' | 'manual' | 'telegram' = 'manual',
): Herramienta[] {
  const origenSeguro = enConjunto(origen, ORIGENES, 'manual')!;

  return [
    {
      nombre: 'registrar_transaccion',
      descripcion:
        'Registra un gasto o un ingreso. Úsala en cuanto Ethian cuente que ' +
        'gastó, pagó, compró o recibió dinero. No hace falta que dé la cuenta.',
      parametros: {
        type: 'object',
        properties: {
          monto: {
            type: 'number',
            description: 'Cuánto, en pesos. "Treinta mil" son 30000, no 30.',
          },
          tipo: {
            type: 'string',
            enum: ['gasto', 'ingreso', 'transferencia', 'pago_tarjeta'],
            description: 'gasto por defecto.',
          },
          comercio: {
            type: 'string',
            description: 'Dónde fue o de quién vino. "El almuerzo", "Éxito", "la nómina".',
          },
          categoria: {
            type: 'string',
            description: 'Mercado, Comida fuera, Transporte, Servicios, Arriendo, ' +
              'Suscripciones, Educación, Salud, Ocio, Otros gastos, Salario, Otros ingresos.',
          },
          cuenta: { type: 'string', description: 'Solo si la menciona.' },
          medio: {
            type: 'string',
            enum: ['efectivo', 'debito', 'credito', 'transferencia', 'pse', 'nequi', 'daviplata'],
          },
          fecha: {
            type: 'string',
            description: 'ISO 8601 con hora y zona. Si no lo dice, ahora mismo.',
          },
          descripcion: { type: 'string', description: 'Detalle, solo si aporta algo.' },
        },
        required: ['monto'],
      },
      async ejecutar(a) {
        const monto = normalizarMonto(a.monto);
        if (monto === null) {
          return { error: 'No entendí el monto. ¿Cuánto fue exactamente?' };
        }

        const ocurrio_en = normalizarFecha(a.fecha) ?? new Date().toISOString();
        const medio = enConjunto(a.medio, MEDIOS, null);
        const comercio = normalizarDescripcion(a.comercio);
        const fila = {
          monto,
          tipo: enConjunto(a.tipo, TIPOS_MOV, 'gasto')!,
          comercio,
          descripcion: normalizarDescripcion(a.descripcion),
          ocurrio_en,
          medio,
          origen: origenSeguro,
          account_id: await idPorNombre(sb, 'accounts', a.cuenta),
          category_id: await idPorNombre(sb, 'categories', a.categoria),
          huella: huellaDe({ monto, comercio, ocurrio_en, medio }, tz),
        };

        // Idempotencia, primera defensa: mirar si ya está. La segunda es el
        // índice único de 0008, que ataja la carrera que este SELECT no ve.
        const { data: ya } = await sb
          .from('transactions')
          .select('id, monto, comercio')
          .eq('huella', fila.huella)
          .neq('estado', 'descartada')
          .limit(1);

        if (ya?.length) {
          return {
            ya_estaba: {
              monto: pesos(ya[0].monto),
              comercio: ya[0].comercio,
              aviso: 'Este movimiento ya estaba registrado. No lo dupliques ni lo ' +
                'vuelvas a registrar; dile que ya lo tenías.',
            },
          };
        }

        const { data, error } = await sb
          .from('transactions').insert(fila).select('id').single();

        if (error) {
          if (error.code === '23505') {
            return { ya_estaba: { aviso: 'Ya estaba registrado.' } };
          }
          throw new Error(error.message);
        }

        return {
          registrado: {
            id: data.id,
            monto: pesos(monto),
            tipo: fila.tipo,
            comercio: fila.comercio,
            cuando: diaLargo(ocurrio_en, tz),
            sin_cuenta: fila.account_id ? undefined : true,
          },
        };
      },
    },

    {
      nombre: 'listar_transacciones',
      descripcion: 'Los últimos movimientos, para cuando pregunta en qué se le ha ido el dinero.',
      parametros: {
        type: 'object',
        properties: {
          dias: { type: 'integer', description: 'Hacia atrás. Por defecto 30.' },
          tipo: { type: 'string', enum: ['gasto', 'ingreso', 'transferencia', 'pago_tarjeta'] },
          categoria: { type: 'string', description: 'Filtrar por categoría.' },
          limite: { type: 'integer', description: 'Cuántos devolver. Por defecto 15.' },
        },
      },
      async ejecutar(a) {
        const dias = Math.round(acotar(aNumero(a.dias) ?? 30, 1, 365));
        const limite = Math.round(acotar(aNumero(a.limite) ?? 15, 1, 50));
        const desde = new Date(Date.now() - dias * 86_400_000).toISOString();

        let q = sb.from('transactions')
          .select('monto, tipo, comercio, ocurrio_en, estado, origen, categories(nombre)')
          .gte('ocurrio_en', desde)
          .neq('estado', 'descartada')
          .order('ocurrio_en', { ascending: false })
          .limit(limite);

        const tipo = enConjunto(a.tipo, TIPOS_MOV, null);
        if (tipo) q = q.eq('tipo', tipo);

        const catId = await idPorNombre(sb, 'categories', a.categoria);
        if (catId) q = q.eq('category_id', catId);

        const { data, error } = await q;
        if (error) throw new Error(error.message);

        const filas = (data ?? []) as Record<string, any>[];
        const porRevisar = filas.filter((t) => t.estado === 'por_revisar').length;

        return {
          dias,
          movimientos: filas.map((t) => ({
            monto: pesos(t.monto),
            tipo: t.tipo,
            comercio: t.comercio,
            categoria: t.categories?.nombre ?? null,
            cuando: diaLargo(t.ocurrio_en, tz),
            /* Texto y no un booleano llamado `entro_solo`: con ese nombre, el
               modelo leyó "entró sola" como "no está confirmada" y le dijo a
               Ethian que dos compras suyas estaban por revisar cuando no lo
               estaban. Un campo cuyo nombre admite dos lecturas acaba leído de
               las dos formas. */
            como_entro: COMO_ENTRO[t.origen as string] ?? 'registrada a mano',
            /* El estado va SIEMPRE y con todas las letras, en vez de omitir el
               campo cuando está confirmada. Con la ausencia como señal, el
               modelo rellenaba el hueco él solo y llamaba "por revisar" a
               compras confirmadas: leía "entró sola" y concluía que algo
               automático no puede estar verificado. Un dato presente se lee;
               uno ausente se interpreta. */
            estado: t.estado === 'por_revisar'
              ? 'POR REVISAR: no estoy seguro de haberla leído bien'
              : 'confirmada',
          })),
          ...(porRevisar ? {
            aviso: `Hay ${porRevisar} movimiento(s) por revisar: entraron solos y no ` +
              'estoy seguro de haberlos leído bien. Menciónalo.',
          } : {}),
        };
      },
    },

    {
      nombre: 'consultar_saldo',
      descripcion:
        'Cuánto dinero hay, cuenta por cuenta, y cómo va el mes. Úsala para ' +
        '"¿cuánto tengo?" y para "¿me alcanza para…?".',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const [{ data: saldos }, { data: flujo }] = await Promise.all([
          sb.from('v_saldos').select('nombre, tipo, saldo, moneda'),
          sb.from('v_flujo_mensual').select('*').limit(1),
        ]);

        const cuentas = (saldos ?? []) as Record<string, any>[];
        const total = cuentas.reduce((s, c) => s + Number(c.saldo), 0);
        const mes = (flujo ?? [])[0] as Record<string, any> | undefined;

        return {
          cuentas: cuentas.map((c) => ({
            nombre: c.nombre, tipo: c.tipo, saldo: pesos(c.saldo, c.moneda),
          })),
          total_disponible: pesos(total),
          ...(mes ? {
            este_mes: {
              ingresos: pesos(mes.ingresos),
              gastos: pesos(mes.gastos),
              neto: pesos(mes.neto),
            },
          } : {}),
          ...(cuentas.length ? {} : {
            aviso: 'No hay ninguna cuenta registrada todavía. Los gastos se están ' +
              'guardando igual, pero sin saldo que mostrar. Ofrécele crear una.',
          }),
          nota: 'El cupo de las tarjetas NO es parte de esto: es deuda disponible, no dinero.',
        };
      },
    },

    {
      nombre: 'resumen_gastos',
      descripcion: 'En qué se está yendo el dinero este mes, por categoría, contra el presupuesto.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const { data, error } = await sb
          .from('v_gasto_por_categoria')
          .select('nombre, gastado, presupuesto_mensual, pct_presupuesto, excedido');
        if (error) throw new Error(error.message);

        const filas = ((data ?? []) as Record<string, any>[]).filter((c) => Number(c.gastado) > 0);
        return {
          mes_en_curso: filas.map((c) => ({
            categoria: c.nombre,
            gastado: pesos(c.gastado),
            presupuesto: c.presupuesto_mensual ? pesos(c.presupuesto_mensual) : null,
            pct: c.pct_presupuesto,
            excedido: c.excedido || undefined,
          })),
          total: pesos(filas.reduce((s, c) => s + Number(c.gastado), 0)),
        };
      },
    },

    {
      nombre: 'estado_tarjetas',
      descripcion:
        'Cupo usado y disponible de cada tarjeta, con la próxima fecha de corte ' +
        'y la fecha límite de pago.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const { data, error } = await sb.from('v_tarjetas').select('*');
        if (error) throw new Error(error.message);

        const filas = (data ?? []) as Record<string, any>[];
        if (!filas.length) return { tarjetas: [], aviso: 'No hay tarjetas registradas.' };

        const hoy = new Date().toLocaleDateString('en-CA', { timeZone: tz });
        const dias = (f: string) =>
          Math.round((Date.parse(`${f}T00:00:00`) - Date.parse(`${hoy}T00:00:00`)) / 86_400_000);

        return {
          tarjetas: filas.map((t) => ({
            nombre: t.nombre,
            cupo_total: pesos(t.cupo_total, t.moneda),
            usado: pesos(t.cupo_usado, t.moneda),
            disponible: pesos(t.cupo_disponible, t.moneda),
            pct_usado: t.pct_usado,
            proximo_corte: `${diaLargo(`${t.proximo_corte}T12:00:00Z`, tz)} (en ${dias(t.proximo_corte)} días)`,
            fecha_limite_pago: `${diaLargo(`${t.proximo_pago}T12:00:00Z`, tz)} (en ${dias(t.proximo_pago)} días)`,
          })),
        };
      },
    },

    {
      nombre: 'registrar_pago_tarjeta',
      descripcion: 'Registra el abono a una tarjeta de crédito, que baja su deuda.',
      parametros: {
        type: 'object',
        properties: {
          tarjeta: { type: 'string', description: 'Nombre de la tarjeta.' },
          monto: { type: 'number', description: 'Cuánto abonó.' },
          fecha: { type: 'string', description: 'ISO 8601. Si no lo dice, ahora.' },
        },
        required: ['tarjeta', 'monto'],
      },
      async ejecutar(a) {
        const monto = normalizarMonto(a.monto);
        if (monto === null) return { error: 'No entendí cuánto abonó.' };

        const hallazgo = await buscarPorNombre(
          sb, 'accounts', 'tarjeta', String(a.tarjeta ?? ''),
          { columna: 'tipo', valor: 'credito' },
        );
        if (!hallazgo.ok) return hallazgo.respuesta;

        const ocurrio_en = normalizarFecha(a.fecha) ?? new Date().toISOString();
        const comercio = `Abono ${hallazgo.fila.nombre}`;

        const { error } = await sb.from('transactions').insert({
          account_id: hallazgo.fila.id,
          tipo: 'pago_tarjeta',
          monto,
          comercio,
          ocurrio_en,
          medio: 'transferencia',
          origen: origenSeguro,
          huella: huellaDe({ monto, comercio, ocurrio_en, medio: 'transferencia' }, tz),
        });
        if (error && error.code !== '23505') throw new Error(error.message);
        if (error) return { ya_estaba: { aviso: 'Ese abono ya estaba registrado.' } };

        const { data: tj } = await sb
          .from('v_tarjetas').select('cupo_usado, cupo_disponible')
          .eq('id', hallazgo.fila.id).single();

        return {
          abonado: {
            tarjeta: hallazgo.fila.nombre,
            monto: pesos(monto),
            deuda_ahora: tj ? pesos(tj.cupo_usado) : null,
            disponible_ahora: tj ? pesos(tj.cupo_disponible) : null,
          },
        };
      },
    },

    {
      nombre: 'crear_cuenta',
      descripcion:
        'Registra una cuenta, una billetera o una tarjeta de crédito. Para las ' +
        'tarjetas hacen falta el cupo, el día de corte y el día límite de pago.',
      parametros: {
        type: 'object',
        properties: {
          nombre: { type: 'string', description: 'Cómo la llama él. "Bancolombia", "Nequi".' },
          tipo: {
            type: 'string',
            enum: ['efectivo', 'ahorros', 'corriente', 'credito', 'billetera'],
          },
          saldo_inicial: { type: 'number', description: 'Lo que hay ahora. 0 si no lo dice.' },
          cupo_total: { type: 'number', description: 'Solo tarjetas de crédito.' },
          dia_corte: { type: 'integer', description: 'Solo tarjetas. Día del mes, 1-31.' },
          dia_limite_pago: { type: 'integer', description: 'Solo tarjetas. Día del mes, 1-31.' },
        },
        required: ['nombre', 'tipo'],
      },
      async ejecutar(a) {
        const nombre = normalizarDescripcion(a.nombre);
        if (!nombre) return { error: '¿Cómo quieres que le llame a esa cuenta?' };

        const tipo = enConjunto(a.tipo, new Set(
          ['efectivo', 'ahorros', 'corriente', 'credito', 'billetera'],
        ), 'efectivo')!;

        const esCredito = tipo === 'credito';
        const cupo = normalizarMonto(a.cupo_total);
        const corte = aNumero(a.dia_corte);
        const limite = aNumero(a.dia_limite_pago);

        // El CHECK de 0008 exige los tres juntos. Se comprueba aquí para poder
        // pedir lo que falta con palabras, en vez de devolver un error de
        // Postgres que el modelo tendría que traducir.
        if (esCredito && (cupo === null || corte === null || limite === null)) {
          return {
            error: 'Para una tarjeta de crédito necesito tres datos: el cupo total, ' +
              'el día del mes en que corta y el día límite de pago.',
            faltan: [
              cupo === null ? 'cupo_total' : null,
              corte === null ? 'dia_corte' : null,
              limite === null ? 'dia_limite_pago' : null,
            ].filter(Boolean),
          };
        }

        const { data, error } = await sb.from('accounts').insert({
          nombre,
          tipo,
          saldo_inicial: esCredito ? 0 : (normalizarMonto(a.saldo_inicial) ?? 0),
          cupo_total: esCredito ? cupo : null,
          dia_corte: esCredito ? Math.round(acotar(corte!, 1, 31)) : null,
          dia_limite_pago: esCredito ? Math.round(acotar(limite!, 1, 31)) : null,
        }).select('nombre, tipo').single();

        if (error) {
          if (error.code === '23505') return { ya_estaba: { nombre } };
          throw new Error(error.message);
        }
        return { creada: data };
      },
    },

    {
      nombre: 'crear_meta_ahorro',
      descripcion: 'Registra una meta de ahorro: para qué, cuánto y para cuándo.',
      parametros: {
        type: 'object',
        properties: {
          nombre: { type: 'string', description: 'Para qué ahorra. "Fondo de emergencia".' },
          objetivo: { type: 'number', description: 'Cuánto quiere reunir.' },
          ahorrado: { type: 'number', description: 'Lo que ya lleva, si lo dice.' },
          fecha_objetivo: { type: 'string', description: 'Fecha civil YYYY-MM-DD.' },
        },
        required: ['nombre', 'objetivo'],
      },
      async ejecutar(a) {
        const nombre = normalizarDescripcion(a.nombre);
        const objetivo = normalizarMonto(a.objetivo);
        if (!nombre) return { error: '¿Cómo llamamos a esa meta?' };
        if (objetivo === null) return { error: '¿Cuánto quiere reunir?' };

        const fecha = typeof a.fecha_objetivo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.fecha_objetivo)
          ? a.fecha_objetivo : null;

        const { data, error } = await sb.from('savings_goals').insert({
          nombre, objetivo, ahorrado: normalizarMonto(a.ahorrado) ?? 0, fecha_objetivo: fecha,
        }).select('nombre, objetivo, ahorrado, estado').single();

        if (error) {
          if (error.code === '23505') return { ya_estaba: { nombre } };
          throw new Error(error.message);
        }
        return {
          creada: {
            nombre: data.nombre,
            objetivo: pesos(data.objetivo),
            lleva: pesos(data.ahorrado),
            ya_cumplida: data.estado === 'cumplida' || undefined,
          },
        };
      },
    },

    {
      nombre: 'abonar_meta',
      descripcion: 'Suma dinero a una meta de ahorro.',
      parametros: {
        type: 'object',
        properties: {
          meta: { type: 'string', description: 'Nombre de la meta, aproximado.' },
          monto: { type: 'number', description: 'Cuánto abona.' },
        },
        required: ['meta', 'monto'],
      },
      async ejecutar(a) {
        const monto = normalizarMonto(a.monto);
        if (monto === null) return { error: 'No entendí cuánto quiere abonar.' };

        const hallazgo = await buscarPorNombre(
          sb, 'savings_goals', 'meta', String(a.meta ?? ''),
          { columna: 'estado', valor: 'activa' },
        );
        if (!hallazgo.ok) return hallazgo.respuesta;

        // La suma la hace Postgres sobre el valor leído; el trigger de 0008 es
        // quien decide si con esto la meta queda cumplida.
        const { data, error } = await sb.from('savings_goals')
          .update({ ahorrado: Number(hallazgo.fila.ahorrado) + monto })
          .eq('id', hallazgo.fila.id)
          .select('nombre, objetivo, ahorrado, estado').single();
        if (error) throw new Error(error.message);

        return {
          abonado: {
            meta: data.nombre,
            monto: pesos(monto),
            lleva: pesos(data.ahorrado),
            de: pesos(data.objetivo),
            falta: pesos(Math.max(0, Number(data.objetivo) - Number(data.ahorrado))),
            cumplida: data.estado === 'cumplida' || undefined,
          },
        };
      },
    },

    {
      nombre: 'consultar_metas',
      descripcion: 'Cómo van las metas de ahorro activas.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const { data, error } = await sb.from('v_metas').select('*');
        if (error) throw new Error(error.message);

        const filas = (data ?? []) as Record<string, any>[];
        return {
          metas: filas.map((m) => ({
            nombre: m.nombre,
            lleva: pesos(m.ahorrado),
            de: pesos(m.objetivo),
            falta: pesos(m.falta),
            pct: m.pct,
            dias_restantes: m.dias_restantes,
          })),
          ...(filas.length ? {} : { aviso: 'No hay metas de ahorro activas.' }),
        };
      },
    },
  ];
}
