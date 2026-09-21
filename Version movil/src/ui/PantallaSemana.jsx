/**
 * Rachel Móvil · carga semanal y tareas en riesgo
 *
 * Es la pantalla que justifica el proyecto: no
 * dice qué tienes que hacer, dice si te cabe.
 *
 * Las dos listas vienen calculadas de Postgres (`v_carga_semanal` y
 * `v_tareas_en_riesgo`). Aquí no se hace aritmética de horarios a propósito:
 * si se duplicara, la app y Telegram acabarían diciendo cosas distintas.
 */

import React, { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, RefreshControl } from 'react-native';

import { COLORES, E, F, R } from '../tema';

/**
 * El nombre del día se calcula aquí y no se usa `dia_corto` de la vista,
 * que viene en inglés. El mediodía en el constructor evita que la zona
 * horaria corra la fecha un día hacia atrás.
 */
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const nombreDia = (fecha) => DIAS[new Date(`${fecha}T12:00:00`).getDay()];

export default function PantallaSemana({ datos, refrescar }) {
  const [refrescando, setRefrescando] = useState(false);

  const { carga, riesgo } = datos;
  const apretados = carga.filter((d) => d.sobrecargado).length;
  const criticas = riesgo.filter((r) => r.imposible || r.vencida).slice(0, 5);

  const alTirar = async () => {
    setRefrescando(true);
    await refrescar();
    setRefrescando(false);
  };

  return (
    <ScrollView
      style={s.raiz}
      contentContainerStyle={s.contenido}
      refreshControl={
        <RefreshControl
          refreshing={refrescando}
          onRefresh={alTirar}
          tintColor={COLORES.cian}
          colors={[COLORES.cian]}
          progressBackgroundColor={COLORES.fondoElev}
        />
      }
    >
      <View style={s.cabecera}>
        <Text style={s.titulo}>CARGA SEMANAL</Text>
        <Text style={[s.contador, apretados > 0 && { color: COLORES.ambar }]}>
          {apretados > 0
            ? `${apretados} día${apretados > 1 ? 's' : ''} al límite`
            : 'equilibrada'}
        </Text>
      </View>

      {!carga.length && <Text style={s.vacio}>Sin datos de carga.</Text>}

      {carga.map((d) => <Dia key={d.dia} d={d} />)}

      <View style={[s.cabecera, { marginTop: E[3] }]}>
        <Text style={s.titulo}>EN RIESGO</Text>
      </View>

      {!criticas.length && (
        <Text style={s.vacio}>Todo cabe en el tiempo disponible.</Text>
      )}

      {criticas.map((r) => <Riesgo key={r.id} r={r} />)}
    </ScrollView>
  );
}

function Dia({ d }) {
  // Porcentaje de las horas despierto que ya están comprometidas.
  const pct = Math.min(100, (d.horas_comprometidas / Math.max(1, d.horas_despierto)) * 100);

  return (
    <View style={s.dia}>
      <Text style={[s.diaNombre, d.es_hoy && { color: COLORES.cian }]}>
        {nombreDia(d.dia)}
      </Text>
      <View style={s.pista}>
        <View
          style={[
            s.relleno,
            { width: `${pct}%` },
            d.sobrecargado ? s.rellenoAlerta : s.rellenoNormal,
          ]}
        />
      </View>
      <Text style={s.diaHoras}>{Number(d.horas_comprometidas).toFixed(1)}h</Text>
    </View>
  );
}

function Riesgo({ r }) {
  const detalle = r.vencida
    ? `${r.contexto} · vencida`
    : `${r.contexto} · faltan ${Math.abs(Math.round(r.holgura_min / 60))} h de margen`;

  return (
    <View style={[s.riesgo, r.imposible && { borderLeftColor: COLORES.rojo }]}>
      <Text style={s.riesgoTitulo} numberOfLines={2}>{r.titulo}</Text>
      <Text style={s.riesgoDetalle}>{detalle}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  raiz: { flex: 1 },
  contenido: { padding: E[3], gap: E[2], paddingBottom: E[5] },

  cabecera: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  titulo: { fontFamily: F.hud, fontSize: 10, letterSpacing: 1.6, color: COLORES.cian },
  contador: { fontFamily: F.hud, fontSize: 10, letterSpacing: 0.8, color: COLORES.textoDebil },
  vacio: { fontFamily: F.textoFino, fontSize: 12.5, color: COLORES.textoDebil, paddingVertical: E[1] },

  dia: { flexDirection: 'row', alignItems: 'center', gap: E[2] },
  diaNombre: {
    fontFamily: F.hud, fontSize: 10, letterSpacing: 0.8,
    color: COLORES.textoDebil, width: 34,
  },
  pista: {
    flex: 1, height: 7, borderRadius: 4,
    backgroundColor: 'rgba(139,143,168,0.12)', overflow: 'hidden',
  },
  relleno: { height: '100%', borderRadius: 4 },
  rellenoNormal: { backgroundColor: COLORES.morado },
  rellenoAlerta: { backgroundColor: COLORES.ambar },
  diaHoras: {
    fontFamily: F.hud, fontSize: 10, letterSpacing: 0.5,
    color: COLORES.textoTenue, width: 40, textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },

  riesgo: {
    borderLeftWidth: 2,
    borderLeftColor: COLORES.ambar,
    paddingLeft: E[2],
    paddingVertical: E[1],
  },
  riesgoTitulo: { fontFamily: F.textoMedio, fontSize: 12.5, color: COLORES.texto },
  riesgoDetalle: {
    fontFamily: F.textoFino, fontSize: 10.5, color: COLORES.textoTenue, marginTop: 2,
  },
});
