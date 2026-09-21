/**
 * Rachel Móvil · la cámara
 *
 * Hermano de `voz/grabadora.js`, y con el mismo contrato: se le pasan dos
 * callbacks y devuelve una función para disparar. Lo que sale es lo mismo que
 * sale del micrófono —base64 y mimeType— para que el resto de la app no tenga
 * que distinguir de dónde vino.
 *
 * POR QUÉ `launchCameraAsync` Y NO `expo-camera`
 *
 * expo-camera obliga a montar una pantalla de vista previa, con sus permisos,
 * su estado y su botón de disparo. `launchCameraAsync` abre la cámara del
 * sistema, la que Ethian ya sabe usar, y devuelve la foto. Para fotografiar
 * una factura no hace falta nada más, y es una pantalla menos que mantener.
 *
 * LA COMPRESIÓN IMPORTA MÁS DE LO QUE PARECE
 *
 * Una foto de un celular moderno son varios megas, y en base64 crece un tercio
 * más. Eso hay que subirlo desde datos móviles antes de que Gemini empiece
 * siquiera a mirarla. Con `quality: 0.5` una factura queda en unos 200 KB y el
 * texto se sigue leyendo perfectamente: lo que se pierde son detalles del
 * papel, no los números.
 */

import { useCallback, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';

export const MIME = 'image/jpeg';

/** Por encima de esto, subir la foto tarda más que leerla. */
const MAX_BYTES = 4 * 1024 * 1024;

export function useCamara({ alTerminar, alFallar } = {}) {
  const [ocupada, setOcupada] = useState(false);

  const tomar = useCallback(async (desdeGaleria = false) => {
    if (ocupada) return;
    setOcupada(true);

    try {
      const permiso = desdeGaleria
        ? await ImagePicker.requestMediaLibraryPermissionsAsync()
        : await ImagePicker.requestCameraPermissionsAsync();

      if (!permiso.granted) {
        alFallar?.(
          desdeGaleria
            ? 'Necesito permiso para ver tus fotos.'
            : 'Necesito permiso para usar la cámara.',
        );
        return;
      }

      const abrir = desdeGaleria
        ? ImagePicker.launchImageLibraryAsync
        : ImagePicker.launchCameraAsync;

      const r = await abrir({
        mediaTypes: ['images'],
        // La factura entera importa: recortar a mano se come el tiempo que
        // esto venía a ahorrar, y un total cortado no se puede adivinar.
        allowsEditing: false,
        quality: 0.5,
        // Lo pide el picker directamente y evita una lectura de disco aparte.
        base64: true,
      });

      if (r.canceled) return;

      const foto = r.assets?.[0];
      if (!foto?.base64) {
        alFallar?.('No pude leer la foto. ¿La intentas otra vez?');
        return;
      }

      // base64 ocupa cuatro tercios de lo que ocupa el binario.
      if ((foto.base64.length * 3) / 4 > MAX_BYTES) {
        alFallar?.('Esa foto pesa demasiado. Prueba con una más cercana a la factura.');
        return;
      }

      alTerminar?.({ base64: foto.base64, mimeType: foto.mimeType ?? MIME });
    } catch (e) {
      alFallar?.(`No pude abrir la cámara: ${e.message}`);
    } finally {
      setOcupada(false);
    }
  }, [ocupada, alTerminar, alFallar]);

  return { tomar, ocupada };
}
