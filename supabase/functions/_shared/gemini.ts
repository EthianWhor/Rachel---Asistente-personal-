/**
 * Rachel · cerebro conversacional (Google Gemini)
 *
 * Gemini hace dos cosas y solo dos:
 *   1. Convertir lo que Ethian dice en llamadas a funciones concretas.
 *   2. Redactar la respuesta en un español natural y breve.
 *
 * NO calcula horarios. Eso es de planner.ts. Ver el comentario de cabecera
 * de ese archivo para el porqué.
 *
 * Capa gratuita: los modelos Flash permiten del orden de 15 peticiones por
 * minuto y 1500 al día sin tarjeta. Si se agota, la función devuelve 429 y el
 * cliente cae solo al motor de reglas local.
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Modelos en orden de preferencia. Se prueba el primero y se baja por la
 * lista solo si el servicio responde que está saturado.
 *
 * NO se usa `gemini-flash-latest` como primera opción a propósito: es un
 * alias al modelo de moda, que es justamente el más congestionado. En
 * pruebas devolvió 503 dos de cada tres veces, mientras que la versión
 * fijada respondió siempre. Un alias da novedad; una versión fija da
 * reproducibilidad, y para una demo lo segundo vale más.
 */
export const MODELOS = [
  // Los "lite" van primero por disponibilidad, no por calidad. Medido en
  // esta cuenta: los Flash devolvieron 503 dos de cada tres veces mientras
  // los lite respondieron siempre. Para extraer datos estructurados y
  // redactar tres frases en español, la diferencia de calidad no se nota;
  // la de disponibilidad sí, y arruina una demo.
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  // Si los lite fallaran, se sube a los Flash.
  'gemini-3.5-flash',
  'gemini-flash-latest',
  // Y al final, la generación anterior. No por calidad: por cuota. En la capa
  // gratuita los 3.x Flash andan por las 20 peticiones diarias y los 3.x lite
  // por las 500, mientras que los 2.5 siguen en 1500. Con el enrutador, las
  // facturas por foto y el correo, un turno pasó de costar 2 peticiones a
  // costar 4; este par es el colchón para el día que se agote lo de arriba, y
  // no cuesta nada tenerlo aquí.
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];

/** Códigos que significan «vuelve a intentar», no «lo hiciste mal». */
const SATURADO = new Set([500, 502, 503, 504]);

/* ── Memoria de cuotas agotadas ───────────────────────────────
 *
 * Cuando un modelo devuelve 429, su cuota diaria se acabó: no se recupera en
 * los próximos segundos. Volver a preguntarle en cada petición gasta lo único
 * que de verdad escasea aquí, que es TIEMPO — un intento fallido puede costar
 * doce segundos, y con el presupuesto en veinte, dos modelos agotados dejan la
 * cascada sin margen para llegar a los que sí tienen cuota.
 *
 * Pasó de verdad probando la ingesta: 3.5-flash-lite sin cuota, los dos
 * siguientes saturados, y el presupuesto agotado antes de llegar a los 2.5,
 * que estaban perfectamente disponibles.
 *
 * Esto vive en memoria del proceso a propósito. En el backend local dura lo
 * que dure el servidor, que es donde importa; en una Edge Function cada
 * invocación empieza de cero, y tampoco pasa nada. No merece una tabla. */
const sinCuota = new Map<string, number>();

/** Tras esto se le vuelve a dar una oportunidad, por si el día cambió. */
const OLVIDO_CUOTA_MS = 30 * 60_000;

function tieneCuota(modelo: string): boolean {
  const cuando = sinCuota.get(modelo);
  if (cuando === undefined) return true;
  if (Date.now() - cuando > OLVIDO_CUOTA_MS) {
    sinCuota.delete(modelo);
    return true;
  }
  return false;
}

/**
 * Rondas de conversación con herramientas. Tres bastan para el caso más
 * largo que se da en la práctica: crear una tarea, replanificar y redactar
 * la respuesta.
 */
const MAX_RONDAS = 3;

/**
 * El techo que `maxRondas` no puede pasar, aunque quien llame pida más.
 *
 * El límite real no son las rondas sino PRESUPUESTO_MS, y una ronda de más
 * solo sirve para que la conversación muera por tiempo en vez de responder.
 * Cuatro cubre el caso de dos agentes; más que eso es un bucle disfrazado.
 */
const MAX_RONDAS_TOPE = 4;

/**
 * Presupuesto total de la conversación.
 *
 * Sin esto, las rondas y los modelos de respaldo se multiplicaban
 * (3 rondas × 3 modelos × un fetch sin límite) y una petición llegó a
 * agotar el timeout de 150 s de Supabase. Para una interfaz de voz eso es
 * inaceptable: el orbe se queda en «procesando» hasta que el usuario se
 * rinde. Es preferible una respuesta parcial a tiempo que una perfecta
 * que no llega.
 */
const PRESUPUESTO_MS = 45_000;
// Medido: un lite responde en 1,5-2,6 s. Los Flash saturados NO fallan
// rapido, se cuelgan ~25 s antes de devolver 503, asi que un limite
// generoso se come el presupuesto entero esperando a un modelo muerto.
const TIMEOUT_PETICION_MS = 12_000;

export interface Herramienta {
  nombre: string;
  descripcion: string;
  /** JSON Schema de los parámetros (subconjunto que acepta Gemini). */
  parametros: Record<string, unknown>;
  ejecutar: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface Turno {
  rol: 'user' | 'assistant';
  contenido: string;
}

export interface Salida {
  texto: string;
  /** Herramientas que se ejecutaron, para que la UI sepa si refrescar. */
  acciones: { nombre: string; args: Record<string, unknown>; resultado: unknown }[];
}

/** Exportada para que quien llame a `extraer()` pueda montar una imagen. */
export interface Parte {
  text?: string;
  /** Audio (u otro binario) incrustado en base64. Lo usa `transcribir`. */
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: unknown };
}

interface Contenido { role: 'user' | 'model'; parts: Parte[] }

/** Solo la parte de la respuesta de Gemini que realmente leemos. */
interface RespuestaGemini {
  candidates?: { content?: { parts?: Parte[] } }[];
}

/** Error con código HTTP, para que el endpoint pueda propagar el 429. */
export class ErrorGemini extends Error {
  // El campo va declarado y asignado a mano, en vez de como parámetro de
  // constructor con `public`. Esa forma abreviada obliga a TRANSFORMAR el
  // código, no solo a borrarle los tipos, y Node —que ejecuta estos mismos
  // archivos para el backend local— solo hace lo segundo. Deno acepta las dos.
  status: number;

  constructor(mensaje: string, status: number) {
    super(mensaje);
    this.name = 'ErrorGemini';
    this.status = status;
  }
}

export async function conversar(opciones: {
  sistema: string;
  historial: Turno[];
  mensaje: string;
  herramientas: Herramienta[];
  /**
   * Rondas máximas. Se sube cuando hay varios agentes en juego: una frase como
   * «registra el almuerzo y agéndame ir al banco» gasta dos rondas solo en
   * ejecutar, y con el tope de tres se quedaría sin ninguna para redactar la
   * respuesta.
   */
  maxRondas?: number;
}): Promise<Salida> {
  const clave = Deno.env.get('GEMINI_API_KEY');
  if (!clave) throw new ErrorGemini('Falta GEMINI_API_KEY. Ver docs/SETUP.md.', 500);

  const porNombre = new Map(opciones.herramientas.map((h) => [h.nombre, h]));

  const contents: Contenido[] = [
    ...opciones.historial.map((t): Contenido => ({
      role: t.rol === 'user' ? 'user' : 'model',
      parts: [{ text: t.contenido }],
    })),
    { role: 'user', parts: [{ text: opciones.mensaje }] },
  ];

  const cuerpoBase = {
    systemInstruction: { parts: [{ text: opciones.sistema }] },
    tools: opciones.herramientas.length
      ? [{
        functionDeclarations: opciones.herramientas.map((h) => ({
          name: h.nombre,
          description: h.descripcion,
          parameters: h.parametros,
        })),
      }]
      : undefined,
    generationConfig: {
      temperature: 0.6,
      maxOutputTokens: 600,
    },
  };

  const acciones: Salida['acciones'] = [];
  const limite = Date.now() + PRESUPUESTO_MS;
  const rondas = Math.min(opciones.maxRondas ?? MAX_RONDAS, MAX_RONDAS_TOPE);

  for (let ronda = 0; ronda < rondas; ronda++) {
    // Si ya se ejecutaron herramientas, el trabajo real está hecho aunque no
    // haya frase redactada: mejor devolver eso que quedarse colgado.
    if (Date.now() > limite) {
      return {
        texto: acciones.length
          ? 'Lo hice, pero me quedé sin tiempo para contártelo bien.'
          : 'Me está costando responder ahora mismo. ¿Lo intentamos otra vez?',
        acciones,
      };
    }

    const datos = await pedir({ ...cuerpoBase, contents }, clave, limite);
    const partes: Parte[] = datos?.candidates?.[0]?.content?.parts ?? [];
    const llamadas = partes.filter((p) => p.functionCall);

    // Sin llamadas a herramientas: esto ya es la respuesta final.
    if (!llamadas.length) {
      const texto = partes.map((p) => p.text ?? '').join('').trim();
      return {
        texto: texto || 'Listo.',
        acciones,
      };
    }

    // Gemini pidió ejecutar cosas. Se anota su turno tal cual...
    contents.push({ role: 'model', parts: partes });

    // ...se ejecutan todas, y se le devuelven los resultados.
    const respuestas: Parte[] = [];
    for (const p of llamadas) {
      const { name, args } = p.functionCall!;
      const h = porNombre.get(name);

      let resultado: unknown;
      if (!h) {
        resultado = { error: `La herramienta ${name} no existe.` };
      } else {
        try {
          resultado = await h.ejecutar(args ?? {});
          acciones.push({ nombre: name, args: args ?? {}, resultado });
        } catch (e) {
          // El error va de vuelta al modelo para que lo explique en español,
          // en vez de reventar la conversación entera.
          resultado = { error: (e as Error).message };
        }
      }
      respuestas.push({ functionResponse: { name, response: { resultado } } });
    }

    // En v1beta el rol de una functionResponse es 'user'.
    contents.push({ role: 'user', parts: respuestas });
  }

  // Sin acciones, de verdad se dio vueltas sin llegar a nada.
  if (!acciones.length) {
    return {
      texto: 'Me enredé dando vueltas con esa petición. ¿La puedes decir más simple?',
      acciones,
    };
  }

  // Se acabaron las rondas DESPUÉS de hacer algo: el trabajo está hecho y
  // solo faltó contarlo. Una petición más, con las herramientas apagadas,
  // para que el modelo redacte con los resultados a la vista. Antes aquí se
  // respondía «me enredé» y Ethian creía que había fallado lo que sí se hizo
  // (cerrar las clases del semestre: consultar, proponer, y sin ronda para
  // decirlo).
  try {
    if (limite - Date.now() > 3000) {
      const datos = await pedir({
        ...cuerpoBase,
        toolConfig: { functionCallingConfig: { mode: 'NONE' } },
        contents,
      }, clave, limite);
      const texto = (datos?.candidates?.[0]?.content?.parts ?? [])
        .map((p: Parte) => p.text ?? '').join('').trim();
      if (texto) return { texto, acciones };
    }
  } catch (e) {
    console.warn('[gemini] no pude redactar el cierre:', (e as Error).message);
  }

  return {
    texto: 'Lo hice, pero me quedé sin vueltas para contártelo bien. ¿Te cuento qué quedó?',
    acciones,
  };
}

/* ═══════════════════════════════════════════════════════════
   Transcripción de audio
   ═══════════════════════════════════════════════════════════

   Expo Go no trae dictado nativo: no existe ningún módulo de voz a texto
   compilado dentro de la app, y añadirlo obligaría a compilar un development
   build con Android Studio.

   Así que la app graba y manda el archivo. Gemini ya acepta audio como
   entrada y cuesta lo mismo que una petición de texto. De paso deja un solo
   consumidor del micrófono en el teléfono, que es lo que en Android marca la
   diferencia entre transcribir y no transcribir nada.
*/

/**
 * Menos presupuesto que una conversación: aquí no hay rondas ni herramientas,
 * es una sola petición. Si tarda más de 20 s, algo va mal y es mejor decirlo
 * que sumarlo a los 45 s de la conversación que viene después.
 */
const PRESUPUESTO_TRANSCRIPCION_MS = 20_000;

const PROMPT_TRANSCRIPCION = `
Transcribes audio en español de Colombia. Devuelves ÚNICAMENTE la transcripción
literal de lo que se oye.

Reglas:
- No respondas a lo que dice el audio. No opines. No resumas. Solo transcribe.
- No añadas comillas, ni "Transcripción:", ni ninguna explicación.
- Puntúa de forma natural (comas, tildes, signos de interrogación).
- Los números y las horas escríbelos como se dicen: "las cuatro y media",
  "el treinta por ciento".
- "Rachel" es un nombre propio; escríbelo así aunque suene a "Raquel".
- Si el audio está vacío, es ruido, o no se entiende nada, responde
  exactamente: SIN_VOZ
`.trim();

/**
 * Convierte audio en texto. Reutiliza la misma cadena de modelos y el mismo
 * manejo de saturación que el resto.
 *
 * @returns la transcripción, o cadena vacía si no se entendió nada.
 */
export async function transcribir(
  audio: { mimeType: string; datos: string },
): Promise<string> {
  const clave = Deno.env.get('GEMINI_API_KEY');
  if (!clave) throw new ErrorGemini('Falta GEMINI_API_KEY. Ver docs/SETUP.md.', 500);

  const cuerpo = {
    systemInstruction: { parts: [{ text: PROMPT_TRANSCRIPCION }] },
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType: audio.mimeType, data: audio.datos } },
        { text: 'Transcribe este audio.' },
      ],
    }],
    // Temperatura 0: transcribir no es una tarea creativa. Cualquier libertad
    // aquí se traduce en palabras que nadie dijo.
    generationConfig: { temperature: 0, maxOutputTokens: 300 },
  };

  const datos = await pedir(cuerpo, clave, Date.now() + PRESUPUESTO_TRANSCRIPCION_MS);
  const partes: Parte[] = datos?.candidates?.[0]?.content?.parts ?? [];
  const texto = partes.map((p) => p.text ?? '').join('').trim();

  return texto === 'SIN_VOZ' ? '' : texto;
}

/* ═══════════════ Extracción estructurada ═══════════════
 *
 * Una sola petición que devuelve JSON con la forma que se le pide, en vez de
 * texto libre. Tres cosas del sistema la usan y por eso está aquí y no
 * repartida: el enrutador, que decide a qué agente va la frase; la foto de una
 * factura; y la notificación del banco que llega por el webhook.
 *
 * Las tres tienen la misma forma —una entrada, un JSON de salida, sin
 * conversación— y ninguna necesita herramientas. Eso último no es casualidad:
 * `responseSchema` y `tools` no se pueden combinar en la misma petición.
 */

/** Menos que una conversación: es una petición sola, sin rondas. */
const PRESUPUESTO_EXTRACCION_MS = 20_000;

export async function extraer<T>(opciones: {
  /** Qué es y qué tiene que sacar. Va como systemInstruction. */
  instruccion: string;
  /** Texto, imagen o audio. Se pasa tal cual a la petición. */
  partes: Parte[];
  /**
   * JSON Schema de la respuesta, en el subconjunto de OpenAPI que acepta
   * Gemini: los enumerados van como `{ type: 'string', enum: [...] }`.
   */
  esquema: Record<string, unknown>;
  maxTokens?: number;
  presupuestoMs?: number;
}): Promise<T> {
  const clave = Deno.env.get('GEMINI_API_KEY');
  if (!clave) throw new ErrorGemini('Falta GEMINI_API_KEY. Ver docs/SETUP.md.', 500);

  const cuerpo = {
    systemInstruction: { parts: [{ text: opciones.instruccion }] },
    contents: [{ role: 'user', parts: opciones.partes }],
    generationConfig: {
      // Cero, por el mismo motivo que en transcribir: extraer no es una tarea
      // creativa. Cualquier libertad aquí son datos que nadie escribió.
      temperature: 0,
      maxOutputTokens: opciones.maxTokens ?? 800,
      responseMimeType: 'application/json',
      responseSchema: opciones.esquema,
    },
  };

  const datos = await pedir(
    cuerpo,
    clave,
    Date.now() + (opciones.presupuestoMs ?? PRESUPUESTO_EXTRACCION_MS),
  );

  const partes: Parte[] = datos?.candidates?.[0]?.content?.parts ?? [];
  const crudo = partes.map((p) => p.text ?? '').join('').trim();

  if (!crudo) throw new ErrorGemini('Gemini devolvió una respuesta vacía.', 502);

  try {
    return JSON.parse(crudo) as T;
  } catch {
    // Con responseSchema esto no debería pasar nunca. Si pasa, el mensaje
    // lleva el principio de lo que llegó: adivinarlo desde un log costaría
    // más que los 200 caracteres que ocupa.
    throw new ErrorGemini(
      `Gemini devolvió algo que no es JSON: ${crudo.slice(0, 200)}`,
      502,
    );
  }
}

/**
 * Una petición a Gemini, bajando por la lista de modelos si el servicio está
 * saturado O si se agotó la cuota de ese modelo.
 *
 * ANTES EL 429 CORTABA LA CASCADA, Y ESO ERA UN ERROR
 *
 * El código daba por hecho que la cuota gratuita era de la cuenta, así que
 * insistir con otro modelo solo gastaría tiempo. No es así: en la capa
 * gratuita el límite diario va POR MODELO, y son muy distintos entre sí —los
 * 3.x Flash andan por las 20 peticiones al día y los 2.5 por las 1500.
 *
 * Con la cascada cortada, Rachel se quedaba muda en cuanto se agotaba el
 * primer modelo de la lista, teniendo mil peticiones disponibles dos líneas
 * más abajo. Se descubrió probando la ingesta: el webhook registró la primera
 * compra y perdió las dos siguientes por un 429 que no era definitivo.
 *
 * Ahora el 429 se anota y se prueba el siguiente. Solo cuando TODOS los
 * modelos lo devuelven se propaga, que es cuando de verdad significa "hoy ya
 * no hay" y el cliente debe caer a su motor de reglas local.
 */
async function pedir(
  cuerpo: unknown,
  clave: string,
  limite: number,
): Promise<RespuestaGemini> {
  let ultimoFallo = '';
  let algunoSinCuota = false;

  /* Los que se sabe agotados se saltan. Si resulta que son todos, se prueban
     igual: quedarse sin ninguno al que preguntar sería peor que gastar el
     tiempo comprobándolo. */
  const candidatos = MODELOS.filter(tieneCuota);
  const lista = candidatos.length ? candidatos : MODELOS;

  for (const modelo of lista) {
    // Sin margen para otro intento, se corta aquí en vez de arriesgarse a
    // agotar el timeout de la plataforma y no devolver nada en absoluto.
    const restante = limite - Date.now();
    if (restante < 3000) {
      throw new ErrorGemini('Se agotó el tiempo esperando a Gemini.', 504);
    }

    let r: Response;
    try {
      r = await fetch(`${BASE}/${modelo}:generateContent?key=${clave}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(Math.min(restante, TIMEOUT_PETICION_MS)),
      });
    } catch (e) {
      // Un fetch abortado o caído se trata igual que un modelo saturado:
      // se prueba el siguiente si queda presupuesto.
      ultimoFallo = `${modelo} → ${(e as Error).name}`;
      console.warn(`[gemini] ${ultimoFallo}, probando el siguiente modelo`);
      continue;
    }

    if (r.ok) return await r.json();

    const detalle = (await r.text().catch(() => '')).slice(0, 300);

    if (r.status === 429) {
      // Cuota de ESTE modelo. Abajo en la lista quedan otros con la suya.
      // Se anota para no volver a gastarle tiempo en las próximas peticiones.
      sinCuota.set(modelo, Date.now());
      algunoSinCuota = true;
      ultimoFallo = `${modelo} → sin cuota`;
      console.warn(`[gemini] ${ultimoFallo}, probando el siguiente modelo`);
      continue;
    }
    if (!SATURADO.has(r.status)) {
      throw new ErrorGemini(`Gemini (${modelo}) respondió ${r.status}: ${detalle}`, r.status);
    }

    // Saturado: se anota y se prueba el siguiente de la lista.
    ultimoFallo = `${modelo} → ${r.status}`;
    console.warn(`[gemini] ${ultimoFallo}, probando el siguiente modelo`);
  }

  // Un 429 al final de la cascada sí es definitivo: es lo que le dice al
  // cliente que hoy ya no hay IA y que toca el motor de reglas local.
  if (algunoSinCuota) {
    throw new ErrorGemini('Cuota de Gemini agotada por hoy en todos los modelos.', 429);
  }

  throw new ErrorGemini(
    `Todos los modelos están saturados (último: ${ultimoFallo}).`,
    503,
  );
}
