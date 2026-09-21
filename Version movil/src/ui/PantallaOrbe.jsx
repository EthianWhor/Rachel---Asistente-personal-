/**
 * Rachel Móvil · pantalla principal
 *
 * La máquina de estados del ciclo de conversación:
 *   idle → (tocas el orbe) listening → (callas) thinking → speaking → reposo
 *
 * Ojo con `listening`: aquí significa "estoy grabando", no "estoy
 * transcribiendo en directo". La transcripción llega después, junto con la
 * respuesta, y por eso aparece en pantalla justo antes de que Rachel conteste.
 *
 * El estado de reposo NO se fija a mano: se deriva de los datos. Si hay
 * sobrecarga o tareas imposibles, el orbe se queda en ámbar solo.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Keyboard } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';

import Orbe from '../orbe/Orbe';
import { ESTADOS } from '../orbe/estados';
import Transcripcion, { MAX_LINEAS } from './Transcripcion';
import Consola from './Consola';
import { useGrabadora } from '../voz/grabadora';
import { useCamara } from '../foto/camara';
import { hablar, callar, prepararVoz } from '../voz/habla';
import { preguntarARachel } from '../rachel/cliente';
import { COLORES, E, F } from '../tema';

export default function PantallaOrbe({ datos, hayAlerta, refrescar, marcarOcupada }) {
  const [estado, setEstado] = useState('idle');
  const [lineas, setLineas] = useState([]);
  const [caja, setCaja] = useState({ ancho: 0, alto: 0 });

  const nivel = useSharedValue(0);
  const orbeRef = useRef(null);
  const ocupada = useRef(false);
  const contador = useRef(0);

  const reposo = useCallback(() => (hayAlerta ? 'alert' : 'idle'), [hayAlerta]);

  const agregar = useCallback((rol, texto) => {
    contador.current += 1;
    const linea = { id: contador.current, rol, texto };
    setLineas((prev) => [...prev, linea].slice(-MAX_LINEAS));
  }, []);

  useEffect(() => { prepararVoz(); }, []);

  // Si los datos cambian mientras el orbe está quieto, que refleje la alerta.
  useEffect(() => {
    if (!ocupada.current) setEstado(reposo());
  }, [hayAlerta, reposo]);

  /* ═══════════════ El ciclo de conversación ═══════════════ */

  const conversar = useCallback(async ({ mensaje, audio, imagen }) => {
    if (ocupada.current) return;
    ocupada.current = true;
    marcarOcupada?.(true);

    // El texto escrito se ve al instante. El dicho no puede: aún no sabemos
    // qué dijo, eso lo resuelve el servidor.
    if (mensaje) agregar('user', mensaje);
    if (imagen) agregar('user', '📷 Foto de una factura');

    setEstado('thinking');
    callar();   // que no se pise consigo misma si aún estaba hablando

    try {
      const r = await preguntarARachel({ mensaje, audio, imagen, contexto: datos });

      if (r.transcripcion) agregar('user', r.transcripcion);

      /* Qué agentes atendieron la frase, en gris y antes de la respuesta.
         No es depuración: es lo que hace visible que el enrutamiento lo
         decide el modelo en cada turno, en vez de haber que creérselo. */
      if (r.enrutamiento?.agentes?.length) {
        const quienes = r.enrutamiento.agentes.join(' + ');
        const porque = r.enrutamiento.razon ? `: ${r.enrutamiento.razon}` : '';
        agregar('sistema', `→ ${quienes}${porque}`);
      }

      agregar('assistant', r.texto);

      // Refrescar ANTES de hablar: así, cuando Rachel dice "ya la agendé",
      // la pestaña Hoy ya lo muestra.
      if (r.acciones?.length) await refrescar?.();

      setEstado('speaking');
      await hablar(r.texto, { onPalabra: () => orbeRef.current?.pulsoVoz() });
    } catch (e) {
      agregar('sistema', `No pude responder: ${e.message}`);
    } finally {
      ocupada.current = false;
      marcarOcupada?.(false);
      setEstado(reposo());
    }
  }, [datos, agregar, refrescar, marcarOcupada, reposo]);

  /* ═══════════════ Micrófono ═══════════════ */

  const { grabando, permitido, iniciar, detener } = useGrabadora({
    nivel,
    alTerminar: ({ base64, mimeType }) => {
      setEstado('thinking');
      conversar({ audio: { datos: base64, mimeType } });
    },
    alFallar: (msg) => {
      agregar('sistema', msg);
      if (!ocupada.current) setEstado(reposo());
    },
  });

  useEffect(() => {
    if (grabando) setEstado('listening');
  }, [grabando]);

  /* ═══════════════ Cámara ═══════════════ */

  const { tomar } = useCamara({
    alTerminar: ({ base64, mimeType }) => {
      conversar({ imagen: { datos: base64, mimeType } });
    },
    alFallar: (msg) => {
      agregar('sistema', msg);
      if (!ocupada.current) setEstado(reposo());
    },
  });

  const fotografiar = useCallback(() => {
    Keyboard.dismiss();
    if (ocupada.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    tomar();
  }, [tomar]);

  const alternarEscucha = useCallback(() => {
    Keyboard.dismiss();
    if (ocupada.current) {
      // Tocar mientras habla la interrumpe: útil cuando ya oíste lo que
      // necesitabas y no quieres esperar a que termine la frase.
      if (estado === 'speaking') callar();
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (grabando) detener(); else iniciar();
  }, [grabando, estado, iniciar, detener]);

  const def = ESTADOS[estado];

  return (
    <View style={s.raiz}>
      {/* La zona del orbe es el blanco táctil. El acierto se comprueba contra
          el centro (R*1.4), no contra el rectángulo: tocar una esquina vacía
          no debería activar el micrófono. */}
      <View
        style={s.zona}
        onLayout={(ev) => {
          const { width, height } = ev.nativeEvent.layout;
          setCaja({ ancho: Math.round(width), alto: Math.round(height) });
        }}
        onStartShouldSetResponder={() => true}
        onResponderRelease={(ev) => {
          const { locationX, locationY } = ev.nativeEvent;
          if (!orbeRef.current?.puntoEnOrbe(locationX, locationY)) return;
          alternarEscucha();
        }}
      >
        {caja.ancho > 0 && (
          <Orbe
            ref={orbeRef}
            estado={estado}
            ancho={caja.ancho}
            alto={caja.alto}
            nivel={nivel}
          />
        )}
      </View>

      <View style={s.info} pointerEvents="none">
        <Text style={[s.estado, { color: def.colorNucleo }]}>
          {def.etiqueta.toUpperCase()}
        </Text>
        {!!def.pista && (
          <Text style={s.pista}>
            {permitido === false && estado === 'idle'
              ? 'Sin micrófono · escríbele abajo'
              : def.pista}
          </Text>
        )}
      </View>

      <Transcripcion lineas={lineas} />

      <Consola
        onEnviar={(texto) => conversar({ mensaje: texto })}
        onFoto={fotografiar}
        deshabilitada={grabando}
      />
    </View>
  );
}

const s = StyleSheet.create({
  raiz: { flex: 1 },
  zona: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 220 },

  info: { alignItems: 'center', paddingBottom: E[3] },
  estado: {
    fontFamily: F.hud,
    fontSize: 13,
    letterSpacing: 3.6,          // .28em sobre 13px
    textShadowColor: 'rgba(255,255,255,0.3)',
    textShadowRadius: 16,
  },
  pista: {
    fontFamily: F.textoFino,
    fontSize: 12,
    color: COLORES.textoDebil,
    marginTop: E[1],
  },
});
