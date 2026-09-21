/**
 * Rachel Móvil · síntesis de voz
 *
 * Corto a propósito: el TTS del sistema no necesita ninguno de los parches que
 * exige el de un navegador (cortar a los 15 segundos, el latido de
 * pause/resume, esperar a que carguen las voces).
 *
 * `onBoundary` es la pieza que importa: la síntesis no expone su audio, así que
 * la onda del orbe mientras Rachel habla la mueven los eventos de palabra, uno
 * por cada una.
 */

import * as Speech from 'expo-speech';
import { CONFIG } from '../config';

/**
 * Preferencia de voces, de mejor a peor. Se busca la primera que exista.
 * Colombiano primero; si no, otro español latino antes que el de España,
 * porque el acento peninsular canta mucho leyendo nombres de sus materias.
 */
const PREFERENCIAS = ['es-CO', 'es-MX', 'es-US', 'es-419', 'es-AR', 'es-ES', 'es'];

let vozElegida = null;
let preparada = false;

/** Busca la mejor voz disponible. Se llama una vez al arrancar. */
export async function prepararVoz() {
  if (preparada) return vozElegida;
  preparada = true;
  try {
    const voces = await Speech.getAvailableVoicesAsync();
    const enEspanol = voces.filter((v) => v.language?.toLowerCase().startsWith('es'));
    if (!enEspanol.length) return null;

    for (const pref of PREFERENCIAS) {
      const hit = enEspanol.find(
        (v) => v.language?.toLowerCase() === pref.toLowerCase(),
      );
      if (hit) { vozElegida = hit; return hit; }
    }
    vozElegida = enEspanol[0];
    return vozElegida;
  } catch {
    return null;   // sin voces, el sistema usará la que tenga por defecto
  }
}

/**
 * Dice `texto` y resuelve cuando termina.
 *
 * @param {string} texto
 * @param {{onPalabra?:()=>void}} opts
 */
export function hablar(texto, { onPalabra } = {}) {
  return new Promise((resolve) => {
    if (!texto?.trim()) { resolve(); return; }

    Speech.speak(texto, {
      language: vozElegida?.language ?? CONFIG.idiomaVoz,
      voice: vozElegida?.identifier,
      rate: CONFIG.velocidadVoz,
      pitch: 1.0,
      onBoundary: onPalabra,
      // `onDone` y `onError` resuelven la misma promesa: si la voz falla, el
      // orbe debe salir de `speaking` igual, no quedarse ahí para siempre.
      onDone: resolve,
      onError: resolve,
      onStopped: resolve,
    });
  });
}

/** Corta lo que esté diciendo. */
export function callar() {
  Speech.stop();
}
