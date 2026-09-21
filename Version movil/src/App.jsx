/**
 * Rachel Móvil · raíz de la app
 *
 * Barra propia de tres pestañas en lugar de expo-router o React Navigation:
 * son cuarenta líneas y evitan pelear con el tema claro por defecto de esas
 * librerías, que en una interfaz como esta se nota en cada borde.
 *
 * Los datos viven aquí y bajan por props. Si cada pantalla cargara por su
 * cuenta se harían nueve consultas cada vez que Ethian cambia de pestaña.
 */

import React, { useEffect, useState } from 'react';
import {
  View, Text, Pressable, StyleSheet, KeyboardAvoidingView, Platform,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useFonts, Orbitron_500Medium, Orbitron_700Bold } from '@expo-google-fonts/orbitron';
import { Inter_300Light, Inter_400Regular, Inter_500Medium } from '@expo-google-fonts/inter';

import { COLORES, E, F, R } from './tema';
import { useDatos } from './datos/useDatos';
import Fondo from './ui/Fondo';
import Barra from './ui/Barra';
import PantallaOrbe from './ui/PantallaOrbe';
import PantallaHoy from './ui/PantallaHoy';
import PantallaSemana from './ui/PantallaSemana';

const PESTANAS = [
  { id: 'orbe', etiqueta: 'RACHEL' },
  { id: 'hoy', etiqueta: 'HOY' },
  { id: 'semana', etiqueta: 'SEMANA' },
];

export default function App() {
  const [pestana, setPestana] = useState('orbe');
  const [aviso, setAviso] = useState(null);

  const {
    datos, sugerencias, conexion, hayAlerta, refrescar, marcarOcupada,
  } = useDatos();

  const [fuentesListas] = useFonts({
    Orbitron_500Medium, Orbitron_700Bold,
    Inter_300Light, Inter_400Regular, Inter_500Medium,
  });

  // El aviso de las acciones del plan se va solo. No merece un botón de
  // cerrar: es una confirmación, no algo que haya que atender.
  useEffect(() => {
    if (!aviso) return;
    const id = setTimeout(() => setAviso(null), 6000);
    return () => clearTimeout(id);
  }, [aviso]);

  // Sin las fuentes, la interfaz saltaría de una tipografía a otra al cargar.
  // Es medio segundo: mejor esperar sobre el fondo definitivo.
  if (!fuentesListas) {
    return (
      <SafeAreaProvider>
        <View style={{ flex: 1, backgroundColor: COLORES.fondo }} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View style={s.raiz}>
        <Fondo />
        <SafeAreaView style={s.seguro} edges={['top', 'bottom']}>
          <KeyboardAvoidingView
            style={s.seguro}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <Barra conexion={conexion} />

            <View style={s.contenido}>
              {pestana === 'orbe' && (
                <PantallaOrbe
                  datos={datos}
                  hayAlerta={hayAlerta}
                  refrescar={refrescar}
                  marcarOcupada={marcarOcupada}
                />
              )}
              {pestana === 'hoy' && (
                <PantallaHoy
                  datos={datos}
                  sugerencias={sugerencias}
                  refrescar={refrescar}
                  onAviso={setAviso}
                />
              )}
              {pestana === 'semana' && (
                <PantallaSemana datos={datos} refrescar={refrescar} />
              )}
            </View>

            {!!aviso && (
              <View style={s.aviso}>
                <Text style={s.avisoTexto}>{aviso}</Text>
              </View>
            )}

            <View style={s.pestanas}>
              {PESTANAS.map((p) => {
                const activa = p.id === pestana;
                return (
                  <Pressable
                    key={p.id}
                    onPress={() => setPestana(p.id)}
                    style={[s.pestana, activa && s.pestanaActiva]}
                    hitSlop={6}
                  >
                    <Text style={[s.pestanaTexto, activa && s.pestanaTextoActivo]}>
                      {p.etiqueta}
                    </Text>
                    {p.id === 'hoy' && sugerencias.ids.length > 0 && (
                      <View style={s.chincheta} />
                    )}
                  </Pressable>
                );
              })}
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  raiz: { flex: 1, backgroundColor: COLORES.fondo },
  seguro: { flex: 1 },
  contenido: { flex: 1 },

  aviso: {
    marginHorizontal: E[3],
    marginBottom: E[1],
    padding: E[2],
    borderRadius: R.sm,
    borderWidth: 1,
    borderColor: COLORES.panelBorde,
    backgroundColor: COLORES.panelFondo,
  },
  avisoTexto: {
    fontFamily: F.texto, fontSize: 12, lineHeight: 17, color: COLORES.texto,
  },

  pestanas: {
    flexDirection: 'row',
    gap: E[1],
    paddingHorizontal: E[3],
    paddingTop: E[2],
    paddingBottom: E[1],
    borderTopWidth: 1,
    borderTopColor: COLORES.linea,
  },
  pestana: {
    flex: 1,
    paddingVertical: E[2],
    borderRadius: R.sm,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  pestanaActiva: {
    borderColor: COLORES.panelBorde,
    backgroundColor: COLORES.panelBrillo,
  },
  pestanaTexto: {
    fontFamily: F.hud,
    fontSize: 10,
    letterSpacing: 1.6,
    color: COLORES.textoDebil,
  },
  pestanaTextoActivo: { color: COLORES.cian },

  // Marca que hay un plan esperando respuesta, sin robar sitio con un número.
  chincheta: {
    position: 'absolute', top: 6, right: 10,
    width: 6, height: 6, borderRadius: 3,
    backgroundColor: COLORES.morado,
  },
});
