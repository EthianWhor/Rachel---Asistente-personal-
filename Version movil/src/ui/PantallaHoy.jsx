/**
 * Rachel Móvil · agenda de hoy
 *
 * Lee de la vista `v_agenda_hoy`, que ya
 * mezcla clases, turnos y bloques agendados en una sola lista ordenada. La
 * app no decide qué es "hoy": eso lo resuelve Postgres con la zona horaria de
 * Ethian, y así el bot de Telegram y la app nunca discrepan.
 *
 * Abajo van las acciones del plan, que solo aparecen cuando Rachel tiene algo
 * que proponer.
 */

import React, { useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, RefreshControl, ActivityIndicator,
} from 'react-native';

import { accionarPlan } from '../rachel/cliente';
import { descartarSugerencias } from '../datos/tareas';
import { COLORES, E, F, R } from '../tema';

const hhmm = (iso) => new Date(iso).toLocaleTimeString('es-CO', {
  hour: '2-digit', minute: '2-digit', hour12: false,
});

export default function PantallaHoy({ datos, sugerencias, refrescar, onAviso }) {
  const [refrescando, setRefrescando] = useState(false);
  const [trabajando, setTrabajando] = useState(false);

  const filas = datos.agenda;
  const horas = (filas.reduce((s, f) => s + (f.minutos ?? 0), 0) / 60).toFixed(1);

  const alTirar = async () => {
    setRefrescando(true);
    await refrescar();
    setRefrescando(false);
  };

  /** Envuelve las tres acciones: bloquea los botones y reporta el resultado. */
  const conBotones = async (fn) => {
    if (trabajando) return;
    setTrabajando(true);
    try {
      onAviso(await fn());
    } catch (e) {
      onAviso(e.message);
    } finally {
      setTrabajando(false);
      await refrescar();
    }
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
        <Text style={s.titulo}>AGENDA DE HOY</Text>
        <Text style={s.contador}>
          {filas.length ? `${filas.length} · ${horas} h` : '0'}
        </Text>
      </View>

      {!filas.length && <Text style={s.vacio}>Nada agendado para hoy.</Text>}

      {filas.map((f) => <Evento key={`${f.origen}-${f.ref_id}`} f={f} />)}

      {sugerencias.ids.length > 0 && (
        <View style={s.acciones}>
          <Text style={s.aviso}>
            {`Rachel propone ${sugerencias.ids.length} bloque${sugerencias.ids.length > 1 ? 's' : ''} `
             + `(${(sugerencias.minutos / 60).toFixed(1)} h) repartidos en `
             + `${sugerencias.dias} día${sugerencias.dias > 1 ? 's' : ''}. `
             + 'Al aceptar se activan los recordatorios.'}
          </Text>
          <View style={s.botones}>
            <Boton
              texto="ACEPTAR" principal deshabilitado={trabajando}
              onPress={() => conBotones(async () => {
                const r = await accionarPlan('confirmar');
                return `Plan aceptado: ${r.confirmados} bloques y ${r.recordatorios} recordatorios.`;
              })}
            />
            <Boton
              texto="DESCARTAR" deshabilitado={trabajando}
              onPress={() => conBotones(async () => {
                const n = await descartarSugerencias();
                return `Descarté ${n} propuestas.`;
              })}
            />
          </View>
        </View>
      )}

      <Boton
        texto={trabajando ? '…' : 'REPLANIFICAR'}
        ancho deshabilitado={trabajando}
        onPress={() => conBotones(async () => {
          const r = await accionarPlan('planificar');
          return r.resumen ?? 'Plan recalculado.';
        })}
      />

      {trabajando && <ActivityIndicator color={COLORES.morado} style={{ marginTop: E[2] }} />}
    </ScrollView>
  );
}

function Evento({ f }) {
  const sugerido = f.estado === 'sugerido';
  const esFecha = f.origen === 'evento';
  // Una fecha de todo el día empieza y termina a las 00:00, así que su `fin`
  // ya está en el pasado al primer minuto del día. Sin esta excepción, el
  // cumpleaños saldría tachado justo el día que hay que verlo.
  const todoElDia = esFecha && !f.minutos;
  const pasado = f.estado === 'cumplido'
    || (!todoElDia && new Date(f.fin) < new Date());

  const detalle = esFecha
    ? (todoElDia ? 'todo el día' : `${f.contexto} · ${f.minutos} min`)
    : f.origen === 'fijo'
      ? f.contexto
      : `${f.contexto} · ${f.minutos} min${sugerido ? ' · sugerido' : ''}`;

  return (
    <View style={[
      s.evento, esFecha && s.eventoFecha,
      sugerido && s.eventoSugerido, pasado && s.eventoPasado,
    ]}>
      <View style={[s.barra, { backgroundColor: f.color, shadowColor: f.color }]} />
      <Text style={[s.hora, esFecha && s.horaFecha]}>
        {todoElDia ? '—' : hhmm(f.inicio)}
      </Text>
      <View style={s.cuerpo}>
        <Text style={[s.eventoTitulo, pasado && s.tachado]} numberOfLines={2}>
          {f.titulo}
        </Text>
        <Text style={s.eventoContexto}>{detalle}</Text>
      </View>
    </View>
  );
}

function Boton({ texto, onPress, principal, ancho, deshabilitado }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={deshabilitado}
      style={[
        s.pastilla,
        principal && s.pastillaPrincipal,
        ancho && { alignSelf: 'stretch' },
        deshabilitado && { opacity: 0.4 },
      ]}
    >
      <Text style={[s.pastillaTexto, principal && { color: COLORES.fondo }]}>
        {texto}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  raiz: { flex: 1 },
  contenido: { padding: E[3], gap: E[2], paddingBottom: E[5] },

  cabecera: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  titulo: { fontFamily: F.hud, fontSize: 10, letterSpacing: 1.6, color: COLORES.cian },
  contador: { fontFamily: F.hud, fontSize: 10, letterSpacing: 0.8, color: COLORES.textoDebil },
  vacio: { fontFamily: F.textoFino, fontSize: 12.5, color: COLORES.textoDebil, paddingVertical: E[2] },

  evento: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: E[2],
    paddingVertical: E[2],
    paddingRight: E[2],
    borderRadius: R.sm,
    backgroundColor: COLORES.panelFondo,
    borderWidth: 1,
    borderColor: COLORES.linea,
  },
  eventoSugerido: {
    backgroundColor: 'transparent',
    borderStyle: 'dashed',
    borderColor: COLORES.morado,
  },
  eventoPasado: { opacity: 0.4 },
  tachado: { textDecorationLine: 'line-through' },

  /* Una fecha no se planifica, no se acepta y no se tacha. El ámbar la separa
     del morado (estudio) y del color de cada trabajo. */
  eventoFecha: { backgroundColor: 'rgba(245, 158, 11, 0.06)' },
  horaFecha: { color: COLORES.ambar },

  barra: {
    width: 4, alignSelf: 'stretch', borderTopLeftRadius: R.sm, borderBottomLeftRadius: R.sm,
    shadowOpacity: 0.8, shadowRadius: 10, shadowOffset: { width: 0, height: 0 },
  },
  hora: {
    fontFamily: F.hud, fontSize: 11, color: COLORES.textoTenue,
    width: 44, fontVariant: ['tabular-nums'],
  },
  cuerpo: { flex: 1 },
  eventoTitulo: { fontFamily: F.texto, fontSize: 12.5, lineHeight: 17, color: COLORES.texto },
  eventoContexto: {
    fontFamily: F.textoFino, fontSize: 10, letterSpacing: 0.6,
    color: COLORES.textoDebil, marginTop: 2,
  },

  acciones: {
    marginTop: E[2], padding: E[2], gap: E[2],
    borderRadius: R.sm, borderWidth: 1, borderColor: COLORES.panelBorde,
    backgroundColor: COLORES.panelBrillo,
  },
  aviso: { fontFamily: F.textoFino, fontSize: 11.5, lineHeight: 17, color: COLORES.textoTenue },
  botones: { flexDirection: 'row', gap: E[2] },

  pastilla: {
    flex: 1, paddingVertical: E[2], borderRadius: 999,
    alignItems: 'center', borderWidth: 1, borderColor: COLORES.panelBorde,
  },
  pastillaPrincipal: { backgroundColor: COLORES.cian, borderColor: COLORES.cian },
  pastillaTexto: { fontFamily: F.hud, fontSize: 9.5, letterSpacing: 1.2, color: COLORES.textoTenue },
});
