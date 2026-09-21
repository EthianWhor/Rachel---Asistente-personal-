/**
 * Rachel Móvil · grabación de voz
 *
 * Hay UN solo consumidor del micrófono, y es a propósito: cuando el motor que
 * transcribe y el que mide el nivel de audio son dos cosas distintas, en
 * Android se pelean por el micrófono y el resultado es una onda que se mueve
 * sin que se transcriba nada.
 *
 * `expo-audio` graba y, de paso, publica el nivel
 * de audio (metering, en dBFS) que alimenta la onda del orbe. La transcripción
 * la hace Gemini en el servidor cuando la grabación termina.
 *
 * Corte automático: se para sola tras un silencio, una vez que ha oído algo.
 * Sin eso habría que pulsar dos veces por frase, que es justo lo que Ethian
 * pidió evitar.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  useAudioRecorder,
  useAudioRecorderState,
  setAudioModeAsync,
  requestRecordingPermissionsAsync,
  IOSOutputFormat,
  AudioQuality,
} from 'expo-audio';
import { File } from 'expo-file-system';

import { CONFIG } from '../config';

/**
 * Mono a 16 kHz: de sobra para voz y deja 20 s en unos 80 KB, que es lo que
 * hay que subir en cada frase. Más calidad no mejora la transcripción, solo
 * alarga la espera.
 *
 * Constante de módulo y no un objeto nuevo por render: `useAudioRecorder`
 * guarda las opciones al construirse y recrearlo cortaría la grabación.
 */
export const OPCIONES_GRABACION = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  isMeteringEnabled: true,
  android: {
    outputFormat: 'mpeg4',
    audioEncoder: 'aac',
  },
  ios: {
    outputFormat: IOSOutputFormat.MPEG4AAC,
    audioQuality: AudioQuality.MEDIUM,
  },
};

/** El contenedor que produce el preset de arriba. Gemini acepta audio/mp4. */
export const MIME = 'audio/mp4';

/**
 * Cada cuánto se consulta el nivel. `useAudioRecorderState` sondea y provoca
 * un render por muestra, así que 60 ms (≈16 Hz) es el equilibrio: suficiente
 * para que la onda se sienta viva sin renderizar la pantalla sin parar.
 * El orbe no sufre — su animación va por el hilo de UI.
 */
const MS_MUESTREO = 60;

/**
 * dBFS → 0..1. El metering va de −160 (silencio absoluto) a 0 (saturación),
 * pero la voz normal vive entre −50 y −5. Estirar ese tramo es lo que hace que
 * la onda reaccione de verdad en vez de quedarse casi plana.
 */
function normalizarNivel(db) {
  if (db == null || !Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db + 50) / 45));
}

/**
 * @param {object} opts
 * @param {{value:number}} opts.nivel  shared value que alimenta la onda
 * @param {(a:{base64:string, mimeType:string})=>void} opts.alTerminar
 * @param {(msg:string)=>void} opts.alFallar
 */
export function useGrabadora({ nivel, alTerminar, alFallar }) {
  const grabadora = useAudioRecorder(OPCIONES_GRABACION);
  const estado = useAudioRecorderState(grabadora, MS_MUESTREO);
  const [grabando, setGrabando] = useState(false);
  const [permitido, setPermitido] = useState(null);

  // Refs, no estado: se leen en cada muestra y no deben provocar renders.
  const oyoAlgo = useRef(false);
  const ultimaVoz = useRef(0);
  const inicio = useRef(0);
  const cerrando = useRef(false);

  /* ── Permiso y modo de audio, una sola vez ── */
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const { granted } = await requestRecordingPermissionsAsync();
        if (!vivo) return;
        setPermitido(granted);
        if (!granted) {
          alFallar?.('Sin permiso de micrófono. Puedes escribirle a Rachel abajo.');
          return;
        }
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      } catch (e) {
        if (!vivo) return;
        setPermitido(false);
        alFallar?.(`No pude preparar el micrófono: ${e.message}`);
      }
    })();
    return () => { vivo = false; };
  }, []);

  /** Cierra la grabación y entrega el audio. Idempotente. */
  const detener = useCallback(async () => {
    if (cerrando.current) return;
    cerrando.current = true;
    setGrabando(false);
    nivel.value = 0;

    try {
      await grabadora.stop();
      const uri = grabadora.uri;

      if (!uri) {
        alFallar?.('La grabación salió vacía.');
        return;
      }
      if (!oyoAlgo.current) {
        alFallar?.('No te oí. Acércate un poco al micrófono.');
        return;
      }

      const base64 = await new File(uri).base64();
      alTerminar?.({ base64, mimeType: MIME });
    } catch (e) {
      alFallar?.(`No pude cerrar la grabación: ${e.message}`);
    }
  }, [grabadora, nivel, alTerminar, alFallar]);

  /* ── Cada muestra: mueve la onda y decide si ya terminó la frase ── */
  useEffect(() => {
    if (!grabando) return;

    const v = normalizarNivel(estado?.metering);
    nivel.value = v;

    const ahora = Date.now();
    if (v > CONFIG.umbralVoz) {
      oyoAlgo.current = true;
      ultimaVoz.current = ahora;
    }

    const llevaGrabando = ahora - inicio.current;

    if (llevaGrabando >= CONFIG.msMaximosGrabando) {
      detener();
      return;
    }

    /* Solo se corta por silencio si ANTES hubo voz. Si no, empezar a grabar en
       una habitación callada cancelaría la frase antes de que dé tiempo a
       hablar. */
    if (
      oyoAlgo.current &&
      llevaGrabando >= CONFIG.msMinimoGrabando &&
      ahora - ultimaVoz.current >= CONFIG.msSilencioParaCortar
    ) {
      detener();
    }
  }, [estado?.metering, grabando, detener]);

  const iniciar = useCallback(async () => {
    if (grabando || permitido === false) return;
    try {
      cerrando.current = false;
      oyoAlgo.current = false;
      inicio.current = Date.now();
      ultimaVoz.current = Date.now();

      await grabadora.prepareToRecordAsync(OPCIONES_GRABACION);
      grabadora.record();
      setGrabando(true);
    } catch (e) {
      alFallar?.(`No pude empezar a grabar: ${e.message}`);
    }
  }, [grabadora, grabando, permitido, alFallar]);

  return { grabando, permitido, iniciar, detener };
}
