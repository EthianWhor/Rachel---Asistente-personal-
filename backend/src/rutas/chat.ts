/**
 * Rachel · conversación desde el backend local
 *
 * El mismo contrato que la Edge Function `rachel-chat`: entra `mensaje`,
 * `audio` o `imagen`, sale `texto` con lo que Rachel contesta. La app móvil
 * puede apuntar a cualquiera de los dos sin cambiar una línea de su cliente.
 *
 * Lo que cambia es de dónde cuelga: esto corre en el PC de Ethian y se alcanza
 * por la IP privada de Tailscale, que es lo que pide el taller. Y es el único
 * sitio donde puede vivir el agente de correo, porque IMAP necesita una
 * conexión TCP cruda que las Edge Functions no permiten.
 *
 * El cuerpo de la lógica no está aquí: está en `_shared/`, los mismos archivos
 * que ejecuta Supabase. Este módulo solo traduce entre Express y esa lógica.
 */

import type { Request, Response } from 'express';

import { conversar, transcribir, ErrorGemini } from '../../../supabase/functions/_shared/gemini.ts';
import { componer, enrutar, type Ruta } from '../../../supabase/functions/_shared/agentes.ts';
import {
  extraerFactura, redactarEncargoDeFactura, type Extraccion,
} from '../../../supabase/functions/_shared/extraccion.ts';
import {
  admin, guardarTurno, leerAjustes, leerCategorias, leerHistorial,
} from '../../../supabase/functions/_shared/db.ts';

export async function chat(req: Request, res: Response) {
  try {
    const { mensaje, audio, imagen, origen = 'movil' } = req.body ?? {};

    const hayTexto = typeof mensaje === 'string' && mensaje.trim().length > 0;
    const hayAudio = audio && typeof audio.datos === 'string' && audio.datos.length > 0;
    const hayImagen = imagen && typeof imagen.datos === 'string' && imagen.datos.length > 0;

    if (!hayTexto && !hayAudio && !hayImagen) {
      res.status(400).json({ error: 'Falta `mensaje`, `audio` o `imagen`.' });
      return;
    }

    let transcripcion: string | null = null;
    if (hayAudio) {
      transcripcion = await transcribir({
        mimeType: audio.mimeType ?? 'audio/mp4',
        datos: audio.datos,
      });
      if (!transcripcion) {
        res.json({
          texto: 'No alcancé a entender lo que dijiste. ¿Lo repites?',
          acciones: [], alerta: false, transcripcion: '',
        });
        return;
      }
    }

    const sb = admin();
    const ajustes = await leerAjustes(sb);
    const historial = await leerHistorial(sb, 6);

    let factura: Extraccion | null = null;
    if (hayImagen) {
      factura = await extraerFactura({
        imagen: { mimeType: imagen.mimeType ?? 'image/jpeg', datos: imagen.datos },
        categorias: await leerCategorias(sb),
      });

      if (!factura.reconocido) {
        res.json({
          texto: factura.que_es
            ? `Eso no parece una factura: veo ${factura.que_es}. ¿Me mandas la foto del recibo?`
            : 'No alcancé a leer ningún total en esa foto. ¿La intentas de nuevo con mejor luz?',
          acciones: [], alerta: false,
          factura: { reconocido: false, que_es: factura.que_es },
        });
        return;
      }
    }

    const dicho = hayTexto ? mensaje : (transcripcion ?? '');
    const texto = dicho === '__saludo__'
      ? 'Solo te llamé por tu nombre. Salúdame en una frase corta.'
      : (factura ? redactarEncargoDeFactura(factura, dicho) : dicho);

    const ruta: Ruta = factura
      ? { agentes: ['finanzas'], razon: 'Foto de una factura', como: 'ia' }
      : await enrutar(texto);

    const { sistema, herramientas, maxRondas, activos } = componer({
      sb,
      ajustes,
      agentes: ruta.agentes,
      canal: 'web',
      origen: hayImagen ? 'foto' : (hayAudio ? 'voz' : 'manual'),
      // Aquí irá el agente de correo cuando exista: es el único que necesita
      // estar en Node, porque IMAP no cabe en una Edge Function.
      externos: {},
    });

    const salida = await conversar({ sistema, historial, mensaje: texto, herramientas, maxRondas });

    try {
      await guardarTurno(sb, 'user', dicho || '(foto)', origen);
      await guardarTurno(sb, 'assistant', salida.texto, origen);
    } catch (e) {
      console.warn('[chat] no pude guardar el turno:', (e as Error).message);
    }

    const LECTURAS = /^(listar_|consultar_|resumen_|estado_|mostrar_)/;
    const escrituras = salida.acciones.filter((a) => !LECTURAS.test(a.nombre));

    res.json({
      texto: salida.texto,
      acciones: escrituras.map((a) => a.nombre),
      alerta: false,
      enrutamiento: { agentes: activos, razon: ruta.razon, como: ruta.como },
      ...(transcripcion !== null ? { transcripcion } : {}),
      ...(factura ? { factura: { reconocido: true, movimientos: factura.movimientos } } : {}),
    });
  } catch (e) {
    const err = e as Error;
    console.error('[chat]', err.message);

    if (err instanceof ErrorGemini) {
      // El 429 le dice al cliente que caiga a su motor de reglas local.
      res.status(err.status === 429 ? 429 : 502).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err.message });
  }
}
