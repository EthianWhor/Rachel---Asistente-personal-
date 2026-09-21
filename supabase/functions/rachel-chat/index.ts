/**
 * Rachel · endpoint de conversación (web y app)
 *
 * Recibe lo que Ethian dijo o escribió, se lo pasa a Gemini con las
 * herramientas, y devuelve la respuesta ya redactada.
 *
 * Acepta el mensaje de dos formas:
 *   · `mensaje` — texto. Es lo que manda la web.
 *   · `audio`   — un archivo en base64. Es lo que manda la app de Expo Go,
 *                 que no tiene dictado nativo. Se transcribe aquí y la
 *                 transcripción vuelve en la respuesta para que la app pueda
 *                 enseñar en pantalla qué se entendió.
 *
 * Es aquí donde vive la clave de Gemini. La app nunca la ve.
 */

import { conversar, transcribir, ErrorGemini } from '../_shared/gemini.ts';
import { componer, enrutar, type Ruta } from '../_shared/agentes.ts';
import {
  extraerFactura, redactarEncargoDeFactura, type Extraccion,
} from '../_shared/extraccion.ts';
import {
  admin, guardarTurno, json, leerAjustes, leerCategorias, leerHistorial, preflight,
} from '../_shared/db.ts';

Deno.serve(async (req: Request) => {
  const opciones = preflight(req);
  if (opciones) return opciones;

  if (req.method !== 'POST') {
    return json({ error: 'Solo POST.' }, 405);
  }

  try {
    const { mensaje, audio, imagen, origen = 'web' } = await req.json();

    const hayTexto = typeof mensaje === 'string' && mensaje.trim().length > 0;
    const hayAudio = audio && typeof audio.datos === 'string' && audio.datos.length > 0;
    const hayImagen = imagen && typeof imagen.datos === 'string' && imagen.datos.length > 0;

    if (!hayTexto && !hayAudio && !hayImagen) {
      return json({ error: 'Falta `mensaje`, `audio` o `imagen`.' }, 400);
    }

    /* Si viene audio, primero se transcribe. Es una llamada aparte y sin
       herramientas: mezclar transcripción y razonamiento en una sola pasada
       ahorraría un segundo, pero perderíamos la transcripción cuando el
       modelo decide llamar directamente a una herramienta sin escribir texto.
       Y ver qué entendió es justo lo que hacía falta. */
    let transcripcion: string | null = null;
    if (hayAudio) {
      transcripcion = await transcribir({
        mimeType: audio.mimeType ?? 'audio/mp4',
        datos: audio.datos,
      });

      if (!transcripcion) {
        return json({
          texto: 'No alcancé a entender lo que dijiste. ¿Lo repites?',
          acciones: [],
          alerta: false,
          transcripcion: '',
        });
      }
    }

    const sb = admin();
    const ajustes = await leerAjustes(sb);
    // Solo 6 turnos: con más, el modelo se apoya en respuestas viejas en vez de
    // volver a consultar, y acaba dando datos que ya caducaron.
    const historial = await leerHistorial(sb, 6);

    /* Si viene una foto, se lee aparte y lo que entra en la conversación es lo
       que se sacó de ella, en texto. Meter la imagen en el bucle de
       `conversar()` reenviaría sus 250 KB en cada ronda — tres cuartos de mega
       por turno, subiendo desde datos móviles. Mismo motivo por el que el
       audio se transcribe antes en vez de ir dentro. */
    let factura: Extraccion | null = null;
    if (hayImagen) {
      factura = await extraerFactura({
        imagen: { mimeType: imagen.mimeType ?? 'image/jpeg', datos: imagen.datos },
        categorias: await leerCategorias(sb),
      });

      if (!factura.reconocido) {
        return json({
          texto: factura.que_es
            ? `Eso no parece una factura: veo ${factura.que_es}. ¿Me mandas la foto del recibo?`
            : 'No alcancé a leer ningún total en esa foto. ¿La intentas de nuevo con mejor luz?',
          acciones: [],
          alerta: false,
          factura: { reconocido: false, que_es: factura.que_es },
        });
      }
    }

    const dicho = hayTexto ? mensaje : (transcripcion ?? '');

    // "__saludo__" es lo que manda el frontend cuando Ethian solo dice
    // "Rachel" sin pedir nada. Se traduce a algo que el modelo entienda.
    const texto = dicho === '__saludo__'
      ? 'Solo te llamé por tu nombre. Salúdame en una frase corta.'
      : (factura ? redactarEncargoDeFactura(factura, dicho) : dicho);

    /* Antes de conversar se decide de qué va la frase. Sin esto, el modelo
       recibiría las quince herramientas de agenda y las diez de dinero en una
       sola lista y empezaría a confundirlas. Ver _shared/agentes.ts.

       Una factura no se enruta: una foto de un recibo es dinero por
       definición, y preguntárselo al modelo sería gastar una petición en algo
       que ya sabemos. */
    const ruta: Ruta = factura
      ? { agentes: ['finanzas'], razon: 'Foto de una factura', como: 'ia' }
      : await enrutar(texto);

    const { sistema, herramientas, maxRondas, activos } = componer({
      sb,
      ajustes,
      agentes: ruta.agentes,
      // 'web' es el nombre interno del canal "cliente con pantalla propia",
      // es decir la app, por oposición a 'telegram'. Va fijo y no depende de
      // `origen`: la app ya pinta la agenda, así que mandarle además la
      // rejilla formateada para Telegram sobraría.
      canal: 'web',
      // De dónde salió un gasto, para poder distinguir después lo que dictó,
      // lo que fotografió, y lo que entró solo por el webhook del banco.
      origen: hayImagen ? 'foto' : (hayAudio ? 'voz' : 'manual'),
    });

    const salida = await conversar({
      sistema,
      historial,
      mensaje: texto,
      herramientas,
      maxRondas,
    });

    /* Guardar el turno es memoria, no la respuesta. Si falla —por ejemplo
       porque llega un `origen` que la restricción de la tabla aún no admite—
       Rachel pierde el contexto de esta frase, pero contesta igual. Antes un
       fallo aquí devolvía un 500 y el usuario se quedaba sin nada. */
    try {
      await guardarTurno(sb, 'user', dicho, origen);
      await guardarTurno(sb, 'assistant', salida.texto, origen);
    } catch (e) {
      console.warn('[rachel-chat] no pude guardar el turno:', (e as Error).message);
    }

    /* La UI solo necesita saber si algo cambió en la base para refrescar el
       HUD. Se listan las de LECTURA y se invierte, en vez de enumerar las de
       escritura: así una herramienta nueva refresca de más mientras nadie
       actualice esta lista, en vez de refrescar de menos. Equivocarse hacia
       una consulta de sobra es barato; hacia una pantalla desactualizada, no.
       La lista anterior llevaba meses sin incluir actualizar_tarea. */
    const LECTURAS = /^(listar_|consultar_|resumen_|estado_|mostrar_)/;
    const escrituras = salida.acciones.filter((a) => !LECTURAS.test(a.nombre));

    return json({
      texto: salida.texto,
      acciones: escrituras.map((a) => a.nombre),
      alerta: detectarAlerta(salida.acciones),
      /* Qué agentes atendieron la frase y por qué. La app lo pinta debajo de
         la respuesta: hace visible en cada turno que el enrutamiento lo decide
         el modelo, en vez de tener que creérselo. */
      enrutamiento: { agentes: activos, razon: ruta.razon, como: ruta.como },
      // Solo va cuando hubo audio. La web lo ignora; la app lo pinta.
      ...(transcripcion !== null ? { transcripcion } : {}),
      /* Lo que se leyó de la foto, para que la app pueda enseñarlo aparte de
         la frase de Rachel. Que el total salga en pantalla es lo que permite
         corregir una lectura mala antes de que se quede en la base. */
      ...(factura ? { factura: { reconocido: true, movimientos: factura.movimientos } } : {}),
    });
  } catch (e) {
    const err = e as Error;
    console.error('[rachel-chat]', err);

    if (err instanceof ErrorGemini) {
      // 429 le dice al cliente que caiga a su motor de reglas local.
      return json({ error: err.message }, err.status === 429 ? 429 : 502);
    }
    return json({ error: err.message }, 500);
  }
});

/** ¿Hay algo que justifique poner el orbe en ámbar? */
function detectarAlerta(
  acciones: { nombre: string; resultado: unknown }[],
): boolean {
  for (const a of acciones) {
    const r = a.resultado as Record<string, unknown> | null;
    if (!r) continue;

    if (Array.isArray(r.riesgos) && r.riesgos.length) return true;

    if (Array.isArray(r.en_riesgo)) {
      const criticas = r.en_riesgo as { imposible?: boolean; vencida?: boolean }[];
      if (criticas.some((x) => x.imposible || x.vencida)) return true;
    }

    if (Array.isArray(r.carga)) {
      const dias = r.carga as { sobrecargado?: boolean }[];
      if (dias.some((d) => d.sobrecargado)) return true;
    }
  }
  return false;
}
