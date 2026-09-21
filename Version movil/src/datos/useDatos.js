/**
 * Rachel Móvil · los datos, en un solo sitio
 *
 * Las tres pestañas leen lo mismo, así que el estado vive arriba y baja por
 * props. Si cada pantalla cargase por su cuenta se harían nueve consultas
 * cada vez que Ethian cambia de pestaña.
 *
 * Tres formas de mantenerse al día, en este orden:
 *   1. Realtime, para lo que cambia desde fuera (Telegram, la web, triggers).
 *   2. Refresco manual al arrastrar hacia abajo.
 *   3. Un intervalo de 5 min como red de seguridad, porque en móvil el
 *      WebSocket se cae al suspender la app y no siempre avisa.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { cargarTodo, leerSugerencias, escucharCambios } from './agenda';
import { HAY_BACKEND } from '../config';

const MS_REFRESCO = 5 * 60 * 1000;

export function useDatos() {
  const [datos, setDatos] = useState({ agenda: [], carga: [], riesgo: [] });
  const [sugerencias, setSugerencias] = useState({ ids: [], minutos: 0, dias: 0 });
  const [conexion, setConexion] = useState(HAY_BACKEND ? 'carga' : 'off');
  const ocupada = useRef(false);

  const refrescar = useCallback(async () => {
    if (!HAY_BACKEND) { setConexion('off'); return; }
    setConexion('carga');
    const r = await cargarTodo();
    setDatos({ agenda: r.agenda, carga: r.carga, riesgo: r.riesgo });
    setConexion(r.ok ? 'ok' : 'error');
    setSugerencias(await leerSugerencias());
  }, []);

  useEffect(() => { refrescar(); }, [refrescar]);

  // Cambios provocados desde fuera de la app.
  useEffect(() => escucharCambios(() => { if (!ocupada.current) refrescar(); }), [refrescar]);

  // Red de seguridad periódica.
  useEffect(() => {
    const id = setInterval(() => { if (!ocupada.current) refrescar(); }, MS_REFRESCO);
    return () => clearInterval(id);
  }, [refrescar]);

  // Volver a la app tras un rato: el WebSocket pudo morir mientras tanto.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (estado) => {
      if (estado === 'active' && !ocupada.current) refrescar();
    });
    return () => sub.remove();
  }, [refrescar]);

  /**
   * El estado `alert` del orbe NO se fija a mano en ningún sitio: se deriva de
   * los datos. Si un día deja de estar sobrecargado, el ámbar se va solo.
   */
  const haySobrecarga = datos.carga.some((d) => d.sobrecargado);
  const hayImposibles = datos.riesgo.some((r) => r.imposible || r.vencida);

  return {
    datos,
    sugerencias,
    conexion,
    hayAlerta: haySobrecarga || hayImposibles,
    refrescar,
    /** Para no refrescar mientras Rachel está a mitad de una respuesta. */
    marcarOcupada: (v) => { ocupada.current = v; },
  };
}
