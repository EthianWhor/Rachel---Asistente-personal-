/**
 * Rachel Móvil · transcripción
 *
 * Tres roles: lo que dices tú, lo que
 * responde Rachel, y las líneas de sistema (errores, avisos), que van en
 * cursiva y sin etiqueta.
 *
 * Se poda a 40 líneas: el historial completo no aporta nada en una pantalla
 * de teléfono y la lista se vuelve pesada.
 */

import React, { useEffect, useRef } from 'react';
import { ScrollView, View, Text, StyleSheet } from 'react-native';

import { COLORES, E, F } from '../tema';

export const MAX_LINEAS = 40;

const ETIQUETAS = { user: 'ETHIAN', assistant: 'RACHEL', sistema: null };

export default function Transcripcion({ lineas, parcial }) {
  const scroll = useRef(null);

  // Al llegar una línea nueva, bajar al final. Sin esto hay que arrastrar
  // para leer la respuesta que acaba de aparecer.
  useEffect(() => {
    const id = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(id);
  }, [lineas.length, parcial]);

  const vacio = !lineas.length && !parcial;

  return (
    <ScrollView
      ref={scroll}
      style={s.caja}
      contentContainerStyle={s.contenido}
      showsVerticalScrollIndicator={false}
    >
      {vacio && (
        <Text style={s.sistema}>
          Toca el orbe y habla, o escríbele aquí abajo.
        </Text>
      )}

      {lineas.map((l) => (
        <Linea key={l.id} rol={l.rol} texto={l.texto} />
      ))}

      {!!parcial && <Linea rol="user" texto={parcial} atenuada />}
    </ScrollView>
  );
}

function Linea({ rol, texto, atenuada }) {
  const etiqueta = ETIQUETAS[rol];

  if (rol === 'sistema') {
    return <Text style={s.sistema}>{texto}</Text>;
  }

  return (
    <View style={[s.linea, atenuada && { opacity: 0.5 }]}>
      <Text style={[s.quien, rol === 'user' ? s.quienUser : s.quienRachel]}>
        {etiqueta}
      </Text>
      <Text style={s.texto}>{texto}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  caja: { maxHeight: 150 },
  contenido: { paddingHorizontal: E[3], paddingBottom: E[1], gap: E[1] },

  linea: { flexDirection: 'row', gap: E[2], alignItems: 'flex-start' },
  quien: {
    fontFamily: F.hud,
    fontSize: 9.5,
    letterSpacing: 1.3,
    marginTop: 3,
    width: 52,
  },
  quienUser: { color: COLORES.cian },
  quienRachel: { color: COLORES.morado },
  texto: {
    flex: 1,
    fontFamily: F.texto,
    fontSize: 13,
    lineHeight: 19,
    color: COLORES.texto,
  },
  sistema: {
    fontFamily: F.textoFino,
    fontSize: 11.5,
    fontStyle: 'italic',
    lineHeight: 17,
    color: COLORES.textoDebil,
  },
});
