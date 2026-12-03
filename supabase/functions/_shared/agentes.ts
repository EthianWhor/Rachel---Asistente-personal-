/**
 * Rachel · el orquestador y sus agentes
 *
 * Rachel dejó de tener un solo oficio. Ahora lleva la agenda, lleva el dinero
 * y lee el correo, y cada oficio trae sus herramientas. El problema es que
 * Gemini recibe TODAS las herramientas en una sola lista plana: quince de
 * agenda más diez de dinero más las de correo son treinta declaraciones
 * compitiendo por la atención del modelo, y ahí `crear_tarea` y
 * `registrar_transaccion` empiezan a confundirse.
 *
 * Así que antes de conversar se decide de qué va la frase, y solo se cargan
 * las herramientas de los agentes que hagan falta.
 *
 * POR QUÉ UN CLASIFICADOR CON IA Y NO UNA TABLA DE PALABRAS
 *
 * Una tabla de palabras clave es gratis y responde en cero milisegundos, y
 * está aquí abajo — como respaldo. Pero como decisión principal falla justo en
 * el caso que importa: «¿cuánto gasté en almuerzos esta semana y me alcanza el
 * tiempo para el parcial?» toca dos agentes a la vez, y ninguna lista de
 * palabras sabe combinar. Devolver un ARRAY de agentes, y no uno solo, es lo
 * que permite cruzar el saldo con la agenda en una sola respuesta.
 *
 * LO QUE CUESTA
 *
 * Una petición más por turno, sin historial, sin herramientas y con tope de 40
 * tokens: la más barata que la API admite. Un turno de voz ya costaba entre
 * dos y cuatro. Lo que sí se vigila es la latencia, con un presupuesto propio
 * de 6 segundos que no puede comerse el de la conversación.
 *
 * Y si el enrutador falla —429, saturación, se pasa de tiempo— se cae a las
 * palabras clave, y si esas tampoco deciden, se cargan todos los agentes.
 * Nunca se rompe el turno. Es la misma filosofía que `responderLocal()` en el
 * cliente: degradar, no morir.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { extraer, ErrorGemini, type Herramienta } from './gemini.ts';
import {
  crearHerramientas, promptBase, seccionPlaneacion, type Ajustes,
} from './tools.ts';
import { crearHerramientasFinanzas, SECCION_FINANZAS } from './tools-finanzas.ts';
import { crearHerramientasCalendario } from './tools-calendario.ts';

export type IdAgente = 'planeacion' | 'finanzas' | 'secretaria';

export const IDS: IdAgente[] = ['planeacion', 'finanzas', 'secretaria'];

/* ═══════════════ El registro ═══════════════ */

interface Descripcion {
  id: IdAgente;
  /** Una línea para el enrutador: de qué se ocupa. */
  competencia: string;
  /** Respaldo sin IA. Sin tildes: el texto se normaliza antes de comparar. */
  pistas: RegExp;
}

export const AGENTES: Descripcion[] = [
  {
    id: 'planeacion',
    competencia:
      'tareas, entregas, parciales, clases, turnos de trabajo, citas, ' +
      'cumpleaños, pagos que hay que recordar, horarios, planificar la semana, ' +
      'y cualquier pregunta sobre si le alcanza el TIEMPO',
    /* El `\w*` del final no es adorno: sin él, «tareas» no casa con «tarea» ni
       «pendientes» con «pendiente», y el respaldo devolvía vacío justo en la
       frase más común que existe. */
    pistas: /\b(tarea|entrega|parcial|clase|turno|agenda|horario|semana|planific|organiz|cita|cumplean|pendient|examen|trabajo|vence|plazo|hoy|manana|calendario|reunion)\w*/,
  },
  {
    id: 'finanzas',
    competencia:
      'gastos, ingresos, compras, pagos hechos, cuentas, saldos, tarjetas de ' +
      'crédito, cupos, fechas de corte, metas de ahorro, presupuesto, y ' +
      'cualquier pregunta sobre si le alcanza el DINERO',
    pistas: /\b(gast|pagu|pago|compr|plata|dinero|peso|mil|saldo|cuenta|tarjeta|cupo|banco|ahorr|presupuest|deuda|ingres|sueldo|nomina|factura|cost|vale|precio)\w*/,
  },
  {
    id: 'secretaria',
    competencia:
      'correos electrónicos: leer los no leídos, resumir un hilo, redactar un ' +
      'borrador de respuesta',
    pistas: /\b(correo|email|mail|bandeja|remitent|respond|redact|borrador|inbox|adjunt)\w*/,
  },
];

/* ═══════════════ El enrutador ═══════════════ */

/** No puede comerse el presupuesto de la conversación que viene después. */
const PRESUPUESTO_RUTEO_MS = 6_000;

const INSTRUCCION_RUTEO = `
Clasificas la frase de un usuario para decidir qué especialistas deben
atenderla. Respondes solo con el JSON pedido.

Los especialistas son:
${AGENTES.map((a) => `- ${a.id}: ${a.competencia}`).join('\n')}

Reglas:
- Devuelve TODOS los que hagan falta. Si la frase mezcla dos temas —"anota que
  pagué el arriendo y recuérdame renovarlo"— devuelve los dos.
- "¿Me alcanza para salir el sábado?" toca los dos: hay que mirar el dinero y
  la agenda. Ante esa ambigüedad, devuelve los dos; sobra información, no falta.
- Si no queda claro, devuelve planeacion.
- La razón va en español, en menos de diez palabras, explicando qué pide la
  frase. No expliques tu criterio: describe la petición.
`.trim();

const ESQUEMA_RUTEO = {
  type: 'object',
  properties: {
    agentes: {
      type: 'array',
      items: { type: 'string', enum: IDS },
    },
    razon: { type: 'string' },
  },
  required: ['agentes', 'razon'],
};

export interface Ruta {
  agentes: IdAgente[];
  razon: string;
  /** Cómo se decidió. Se registra para poder auditar el enrutamiento. */
  como: 'ia' | 'palabras' | 'respaldo';
}

const sinTildes = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

/** El respaldo sin IA: mira qué agentes reconocen palabras de la frase. */
export function enrutarPorPalabras(mensaje: string): IdAgente[] {
  const texto = sinTildes(mensaje);
  return AGENTES.filter((a) => a.pistas.test(texto)).map((a) => a.id);
}

/**
 * Decide qué agentes atienden la frase.
 *
 * Nunca lanza: un fallo de enrutamiento degrada a algo peor pero utilizable,
 * porque quedarse sin responder es la única salida inaceptable.
 */
export async function enrutar(mensaje: string): Promise<Ruta> {
  try {
    const salida = await extraer<{ agentes: string[]; razon: string }>({
      instruccion: INSTRUCCION_RUTEO,
      partes: [{ text: mensaje }],
      esquema: ESQUEMA_RUTEO,
      maxTokens: 60,
      presupuestoMs: PRESUPUESTO_RUTEO_MS,
    });

    const agentes = (salida.agentes ?? []).filter(
      (a): a is IdAgente => (IDS as string[]).includes(a),
    );

    if (agentes.length) {
      return {
        agentes: [...new Set(agentes)],
        razon: salida.razon ?? '',
        como: 'ia',
      };
    }
  } catch (err) {
    // La cuota agotada se propaga: el cliente tiene que enterarse para caer a
    // su motor local, y seguir hasta `conversar()` solo gastaría otro 429.
    if (err instanceof ErrorGemini && err.status === 429) throw err;
    console.warn('[enrutador]', (err as Error).message);
  }

  const porPalabras = enrutarPorPalabras(mensaje);
  if (porPalabras.length) {
    return { agentes: porPalabras, razon: '', como: 'palabras' };
  }

  return { agentes: ['planeacion'], razon: '', como: 'respaldo' };
}

/* ═══════════════ La composición ═══════════════ */

export interface Externo {
  herramientas: Herramienta[];
  seccion: string;
}

/**
 * Arma el prompt y el juego de herramientas de los agentes elegidos.
 *
 * `conversar()` sigue recibiendo un array plano y no se entera de que existen
 * los agentes. Eso es lo que hace que todo esto sea barato: el bucle de
 * function calling no se toca.
 *
 * @param externos agentes que no viven en `_shared/`. El de correo es el caso:
 *                 IMAP necesita una conexión TCP cruda, que las Edge Functions
 *                 no dan, así que solo existe cuando quien llama es el backend
 *                 local. Si el enrutador lo pide y no está, se descarta en vez
 *                 de prometer algo que no se puede hacer.
 */
export function componer(opciones: {
  sb: SupabaseClient;
  ajustes: Ajustes;
  agentes: IdAgente[];
  canal?: 'web' | 'telegram';
  origen?: 'voz' | 'foto' | 'notificacion' | 'manual' | 'telegram';
  externos?: Partial<Record<IdAgente, Externo>>;
}): { sistema: string; herramientas: Herramienta[]; maxRondas: number; activos: IdAgente[] } {
  const { sb, ajustes, canal = 'web', origen = 'manual', externos = {} } = opciones;
  const tz = ajustes.timezone;

  const herramientas: Herramienta[] = [];
  const secciones: string[] = [];
  const activos: IdAgente[] = [];

  for (const id of opciones.agentes) {
    if (id === 'planeacion') {
      herramientas.push(...crearHerramientas(sb, tz, canal), ...crearHerramientasCalendario(sb, tz));
      secciones.push(seccionPlaneacion(ajustes.nombre));
      activos.push(id);
    } else if (id === 'finanzas') {
      herramientas.push(...crearHerramientasFinanzas(sb, tz, origen));
      secciones.push(SECCION_FINANZAS);
      activos.push(id);
    } else if (externos[id]) {
      herramientas.push(...externos[id]!.herramientas);
      secciones.push(externos[id]!.seccion);
      activos.push(id);
    }
  }

  // Si el enrutador solo pidió agentes que no están disponibles aquí, queda
  // la planeación: es la Rachel de siempre y siempre sabe responder algo.
  if (!activos.length) {
    herramientas.push(...crearHerramientas(sb, tz, canal), ...crearHerramientasCalendario(sb, tz));
    secciones.push(seccionPlaneacion(ajustes.nombre));
    activos.push('planeacion');
  }

  return {
    sistema: [promptBase(ajustes), ...secciones].join('\n\n'),
    herramientas,
    // Una frase que toca dos agentes gasta dos rondas solo en ejecutar.
    maxRondas: activos.length > 1 ? 4 : 3,
    activos,
  };
}
