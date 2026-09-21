/**
 * Rachel · sacar movimientos de una foto o de una notificación
 *
 * Las dos entradas automáticas del agente financiero. Comparten forma —algo
 * entra, un JSON sale— y por eso comparten archivo:
 *
 *   · una FOTO de una factura, que Ethian toma en el momento;
 *   · el TEXTO de una notificación del banco, que llega sola desde el celular
 *     sin que él haga nada.
 *
 * Las dos usan `extraer()` de gemini.ts, con `responseSchema`, temperatura 0 y
 * sin herramientas. Y las dos devuelven un campo `confianza`, porque en las dos
 * el modelo puede equivocarse y el sistema tiene que poder no creérselo del
 * todo: lo que llega con poca confianza entra como 'por_revisar' y no cuenta
 * para el flujo de caja hasta que alguien lo mire.
 *
 * POR QUÉ ESTO NO ENTRA EN EL BUCLE DE `conversar()`
 *
 * Sería más corto pasarle la imagen directamente a la conversación y dejar que
 * el modelo llame él mismo a `registrar_transaccion`. Pero `conversar()`
 * reenvía TODO el historial en cada ronda, y una factura en base64 son unos
 * 250 KB: con tres rondas, tres cuartos de mega por turno, subiendo desde un
 * celular con datos móviles. Se extrae una vez, y a la conversación va el
 * resultado en texto — que son cuatro líneas.
 *
 * Es el mismo patrón que ya seguía la voz: `transcribir()` primero, `conversar()`
 * después.
 */

import { extraer, type Parte } from './gemini.ts';

/* ═══════════════ Lo que se saca ═══════════════ */

export interface Movimiento {
  comercio: string | null;
  total: number;
  moneda: string;
  /** Fecha civil YYYY-MM-DD. */
  fecha: string | null;
  categoria: string | null;
  medio: string | null;
  /** 0 a 1. Por debajo de 0.8 la fila entra como 'por_revisar'. */
  confianza: number;
}

export interface Extraccion {
  /** false cuando la foto no era una factura o el texto no era un cobro. */
  reconocido: boolean;
  /** Qué se vio, cuando no se reconoció. Para poder decírselo a Ethian. */
  que_es: string | null;
  movimientos: Movimiento[];
}

const MEDIOS = [
  'efectivo', 'debito', 'credito', 'transferencia', 'pse', 'nequi', 'daviplata',
];

/**
 * Los enumerados van como `{ type: 'string', enum: [...] }`: es el subconjunto
 * de OpenAPI que Gemini acepta, no JSON Schema completo.
 */
const esquemaCon = (categorias: string[]) => ({
  type: 'object',
  properties: {
    reconocido: { type: 'boolean' },
    que_es: { type: 'string' },
    movimientos: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          comercio: { type: 'string' },
          total: { type: 'number' },
          moneda: { type: 'string' },
          fecha: { type: 'string' },
          categoria: { type: 'string', enum: categorias },
          medio: { type: 'string', enum: MEDIOS },
          confianza: { type: 'number' },
        },
        required: ['total', 'confianza'],
      },
    },
  },
  required: ['reconocido', 'movimientos'],
});

/** Lo que el modelo devuelve no se guarda: primero se recorta a lo posible. */
function sanear(crudo: Partial<Extraccion>): Extraccion {
  const movimientos = (crudo.movimientos ?? [])
    .filter((m) => typeof m?.total === 'number' && m.total > 0)
    .map((m) => ({
      comercio: m.comercio?.trim() || null,
      total: m.total,
      moneda: (m.moneda || 'COP').toUpperCase().slice(0, 3),
      fecha: typeof m.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.fecha) ? m.fecha : null,
      categoria: m.categoria?.trim() || null,
      medio: m.medio && MEDIOS.includes(m.medio) ? m.medio : null,
      // Sin confianza declarada se asume la peor: que lo revise un humano.
      confianza: typeof m.confianza === 'number'
        ? Math.min(1, Math.max(0, m.confianza))
        : 0.5,
    }));

  return {
    // Decir "reconocido" y no traer nada es una contradicción; gana el hecho.
    reconocido: Boolean(crudo.reconocido) && movimientos.length > 0,
    que_es: crudo.que_es?.trim() || null,
    movimientos,
  };
}

/* ═══════════════ Facturas ═══════════════ */

const INSTRUCCION_FACTURA = `
Lees fotos de facturas, recibos y comprobantes de pago colombianos, y sacas de
ellas los movimientos de dinero.

Reglas:
- El TOTAL es lo que se pagó de verdad: el total a pagar, no el subtotal ni la
  base gravable. Si aparecen varios, quédate con el mayor que esté marcado como
  total.
- En Colombia el punto separa miles: "30.000" son treinta mil pesos.
- Si en la foto se ven VARIAS facturas distintas, devuelve un movimiento por
  cada una.
- La fecha va como YYYY-MM-DD. Si la factura no la trae, déjala vacía; no la
  inventes ni pongas la de hoy.
- La confianza refleja lo que ves: 0.9 o más si el total se lee sin dudar, 0.5
  si la foto está borrosa o tuviste que interpretar, 0.3 si casi lo adivinas.
- Si la imagen NO es una factura —una persona, un paisaje, una pantalla, un
  documento cualquiera— devuelve reconocido=false, la lista vacía, y describe
  en dos palabras qué se ve. No te inventes un movimiento por quedar bien.
`.trim();

export async function extraerFactura(opciones: {
  imagen: { mimeType: string; datos: string };
  categorias: string[];
}): Promise<Extraccion> {
  const partes: Parte[] = [
    { inlineData: { mimeType: opciones.imagen.mimeType, data: opciones.imagen.datos } },
    { text: 'Saca los movimientos de dinero de esta imagen.' },
  ];

  const crudo = await extraer<Partial<Extraccion>>({
    instruccion: `${INSTRUCCION_FACTURA}\n\nCategorías disponibles: ${opciones.categorias.join(', ')}.`,
    partes,
    esquema: esquemaCon(opciones.categorias),
    // Varias facturas en una foto necesitan sitio; una sola no llega a 200.
    maxTokens: 1200,
    // Una imagen tarda más que un texto en procesarse. El presupuesto por
    // defecto de 20 s se queda corto con una factura larga y mal iluminada.
    presupuestoMs: 30_000,
  });

  return sanear(crudo);
}

/**
 * Convierte lo leído de una factura en el encargo que recibe el modelo.
 *
 * Va como texto, no como datos: `conversar()` recibe una frase igual que si
 * Ethian la hubiera dicho, y el modelo decide qué herramienta usar. Así la foto
 * no necesita ni un camino aparte ni una herramienta propia — y de paso, si la
 * lectura fue dudosa, eso viaja en la misma frase y Rachel lo menciona.
 */
export function redactarEncargoDeFactura(factura: Extraccion, dijo: string): string {
  const lineas = factura.movimientos.map((m, i) => [
    `${i + 1}. total ${m.total} ${m.moneda}`,
    m.comercio ? `en ${m.comercio}` : null,
    m.fecha ? `el ${m.fecha}` : null,
    m.categoria ? `categoría ${m.categoria}` : null,
    m.medio ? `pagado con ${m.medio}` : null,
    m.confianza < 0.8 ? '(lectura dudosa)' : null,
  ].filter(Boolean).join(', '));

  const dudosos = factura.movimientos.filter((m) => m.confianza < 0.8).length;

  return [
    `Ethian mandó una foto de ${factura.movimientos.length === 1 ? 'una factura' : 'varias facturas'}.`,
    dijo ? `Al mandarla dijo: "${dijo}".` : null,
    'Esto es lo que se leyó:',
    ...lineas,
    '',
    'Regístralo con registrar_transaccion, uno por cada línea, y confírmaselo en',
    'una frase diciendo el total y dónde fue.',
    dudosos
      ? `Ojo: ${dudosos} de esas lecturas no fueron claras. Dile que las confirme.`
      : null,
  ].filter(Boolean).join('\n');
}

/* ═══════════════ Notificaciones del banco ═══════════════ */

const INSTRUCCION_BANCO = `
Lees notificaciones de bancos y billeteras colombianas —Bancolombia, Nequi,
Daviplata, Davivienda, Banco de Bogotá, Falabella— y sacas de ellas el
movimiento de dinero.

Reglas:
- En Colombia el punto separa miles: "$30.000" son treinta mil pesos.
- El comercio es dónde se hizo la compra, tal como aparece. Si el texto trae un
  código de establecimiento junto al nombre, quédate solo con el nombre.
- El medio: "tarjeta de crédito" es credito, "débito" o "tu cuenta de ahorros"
  es debito, Nequi es nequi, Daviplata es daviplata, una transferencia o PSE va
  como corresponde.
- La fecha va como YYYY-MM-DD, solo si el texto la trae. Si no, déjala vacía.
- La confianza baja cuando el texto está cortado o el monto es ambiguo.
- IMPORTANTE: muchas notificaciones NO son compras. Un aviso de saldo, una
  promoción, un código de verificación, un recordatorio de pago que todavía no
  se ha hecho o un intento rechazado NO son movimientos: devuelve
  reconocido=false y di en dos palabras qué era. Registrar un cobro que no
  ocurrió es peor que no registrar nada, porque nadie lo va a ir a buscar.
`.trim();

export async function extraerMovimientoBancario(opciones: {
  texto: string;
  categorias: string[];
  app?: string | null;
}): Promise<Extraccion> {
  const contexto = opciones.app ? `Notificación de ${opciones.app}:\n` : '';

  const crudo = await extraer<Partial<Extraccion>>({
    instruccion: `${INSTRUCCION_BANCO}\n\nCategorías disponibles: ${opciones.categorias.join(', ')}.`,
    partes: [{ text: `${contexto}${opciones.texto}` }],
    esquema: esquemaCon(opciones.categorias),
    maxTokens: 400,
    /* Más generoso que el resto porque aquí no hay nadie esperando: el webhook
       ya contestó 200 y esto corre en segundo plano. Lo que importa es que el
       gasto acabe registrado, no que sea rápido — y con la cascada de seis
       modelos, veinte segundos se quedan cortos si los primeros van lentos. */
    presupuestoMs: 40_000,
  });

  return sanear(crudo);
}
