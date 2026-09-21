/**
 * Rachel Móvil · barra superior
 *
 * Marca, reloj y el punto de conexión. El punto es el único indicador de si hay datos en vivo: gris sin backend,
 * ámbar parpadeando mientras carga, verde con datos, rojo si falló.
 */

import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';

import { COLORES, E, F } from '../tema';

const COLOR_ESTADO = {
  off: COLORES.textoDebil,
  carga: COLORES.ambar,
  ok: COLORES.verde,
  error: COLORES.rojo,
};

export default function Barra({ conexion = 'off' }) {
  const [ahora, setAhora] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setAhora(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const hora = ahora.toLocaleTimeString('es-CO', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const fecha = ahora.toLocaleDateString('es-CO', {
    weekday: 'short', day: 'numeric', month: 'short',
  });

  const color = COLOR_ESTADO[conexion] ?? COLORES.textoDebil;

  return (
    <View style={s.barra}>
      <View style={s.marca}>
        <View style={[s.punto, { backgroundColor: color, shadowColor: color }]} />
        <Text style={s.titulo}>RACHEL</Text>
      </View>
      <View style={s.meta}>
        <Text style={s.reloj}>{hora}</Text>
        <Text style={s.fecha}>{fecha.toUpperCase()}</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  barra: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: E[3],
    paddingVertical: E[2],
  },
  marca: { flexDirection: 'row', alignItems: 'center', gap: E[2] },
  punto: {
    width: 7, height: 7, borderRadius: 4,
    shadowOpacity: 0.9, shadowRadius: 8, shadowOffset: { width: 0, height: 0 },
    elevation: 4,
  },
  titulo: {
    fontFamily: F.hudFuerte,
    fontSize: 15,
    letterSpacing: 6,     // .42em sobre 15px
    color: COLORES.texto,
  },
  meta: { alignItems: 'flex-end' },
  reloj: {
    fontFamily: F.hud, fontSize: 15, letterSpacing: 1.2, color: COLORES.cian,
    fontVariant: ['tabular-nums'],
  },
  fecha: {
    fontFamily: F.textoFino, fontSize: 11, letterSpacing: 1.1,
    color: COLORES.textoDebil, marginTop: 1,
  },
});
