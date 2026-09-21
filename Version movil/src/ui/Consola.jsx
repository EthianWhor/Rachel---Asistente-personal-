/**
 * Rachel Móvil · barra de entrada
 *
 * El campo de texto no es un adorno: si el permiso de micrófono se deniega, si
 * el salón está ruidoso, o si Gemini se queda sin cuota, esto sigue
 * funcionando. Ha salvado más de una prueba.
 */

import React, { useState } from 'react';
import { View, TextInput, Pressable, Text, StyleSheet } from 'react-native';

import { COLORES, E, F, R } from '../tema';

export default function Consola({ onEnviar, onFoto, deshabilitada }) {
  const [texto, setTexto] = useState('');

  const enviar = () => {
    const t = texto.trim();
    if (!t || deshabilitada) return;
    setTexto('');
    onEnviar(t);
  };

  const listo = texto.trim().length > 0 && !deshabilitada;

  return (
    <View style={s.fila}>
      {/* La cámara va a la izquierda del campo y no dentro de un menú:
          fotografiar una factura tiene que costar un toque, o se acaba
          apuntando el gasto a mano, que es lo que esto venía a evitar. */}
      {onFoto && (
        <Pressable
          onPress={onFoto}
          style={s.enviar}
          hitSlop={8}
          disabled={deshabilitada}
          accessibilityLabel="Fotografiar una factura"
        >
          <Text style={s.camara}>◉</Text>
        </Pressable>
      )}
      <TextInput
        style={s.campo}
        value={texto}
        onChangeText={setTexto}
        onSubmitEditing={enviar}
        placeholder="Escríbele a Rachel…"
        placeholderTextColor={COLORES.textoDebil}
        returnKeyType="send"
        editable={!deshabilitada}
        blurOnSubmit={false}
      />
      <Pressable
        onPress={enviar}
        style={[s.enviar, listo && s.enviarListo]}
        hitSlop={8}
        disabled={!listo}
      >
        <Text style={[s.flecha, listo && { color: COLORES.fondo }]}>↑</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  fila: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: E[2],
    paddingHorizontal: E[3],
    paddingBottom: E[2],
    paddingTop: E[1],
  },
  campo: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    paddingHorizontal: E[3],
    backgroundColor: COLORES.panelFondo,
    borderWidth: 1,
    borderColor: COLORES.panelBorde,
    color: COLORES.texto,
    fontFamily: F.texto,
    fontSize: 14,
  },
  enviar: {
    width: 42, height: 42, borderRadius: 21,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: COLORES.panelBorde,
  },
  enviarListo: { backgroundColor: COLORES.cian, borderColor: COLORES.cian },
  flecha: { fontSize: 18, color: COLORES.textoDebil, lineHeight: 20 },
  camara: { fontSize: 17, color: COLORES.textoDebil, lineHeight: 20 },
});
