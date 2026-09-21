/**
 * Rachel Móvil · fondo
 *
 * Tres capas apiladas: negro azulado con dos halos radiales,
 * uno alto y otro bajo. Es estático —no se redibuja nunca— así que aunque sea
 * un canvas de Skia no cuesta nada.
 */

import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { Canvas, Rect, RadialGradient, vec } from '@shopify/react-native-skia';

import { COLORES, FONDO_CAPAS } from '../tema';

export default function Fondo() {
  const { width: w, height: h } = useWindowDimensions();

  return (
    <Canvas style={[StyleSheet.absoluteFill, { backgroundColor: COLORES.fondo }]}>
      {/* Halo alto, centrado un poco por encima de la mitad */}
      <Rect x={0} y={0} width={w} height={h}>
        <RadialGradient
          c={vec(w * 0.5, h * 0.45)}
          r={w * 1.2}
          colors={[FONDO_CAPAS.alto, 'rgba(13,7,37,0)']}
          positions={[0, 0.7]}
        />
      </Rect>

      {/* Halo bajo, casi fuera de pantalla: levanta el morado desde abajo */}
      <Rect x={0} y={0} width={w} height={h}>
        <RadialGradient
          c={vec(w * 0.5, h * 1.1)}
          r={w * 0.9}
          colors={[FONDO_CAPAS.bajo, 'rgba(26,10,56,0)']}
          positions={[0, 0.65]}
        />
      </Rect>
    </Canvas>
  );
}
