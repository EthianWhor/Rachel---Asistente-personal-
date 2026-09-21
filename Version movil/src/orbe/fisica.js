/**
 * Rachel Móvil · física del orbe
 *
 * Todo lo que lleva la directiva 'worklet' se ejecuta en el hilo de UI, 60
 * veces por segundo, sin pasar por JavaScript: por eso el orbe no se
 * entrecorta mientras la app espera una respuesta de Gemini.
 *
 * ── Por qué no hay arrays de bandas ──
 *
 * La entrada de audio es un solo número: el nivel en dB que publica
 * `expo-audio`. No hay espectro que suavizar banda por banda, así que se
 * suaviza ese único número y la forma de la onda se calcula analíticamente en
 * cada frame. Menos memoria, menos trabajo por frame, y de paso evita mutar
 * objetos dentro de un shared value, cosa que Reanimated no permite.
 *
 * La geometría (anillos y partículas) sí se genera UNA vez con un PRNG de
 * semilla fija: el orbe debe verse idéntico en cada arranque, no distinto
 * cada vez.
 */

export const TAU = Math.PI * 2;
export const PUNTOS = 128;

/** Semilla fija: la geometría del orbe sale igual en cada arranque. */
const SEMILLA = 20260908;

/** Códigos de fuente de audio. Números y no cadenas: es más barato en worklet. */
export const FUENTE = { ninguna: 0, nivel: 1, envolvente: 2 };

/**
 * Suavizado exponencial independiente del framerate: devuelve el factor de
 * interpolación para un paso `dt` y una constante de tiempo `tau`.
 * Con dt variable, un lerp de factor fijo correría más rápido a 120 Hz que a 60.
 */
export function acercar(dt, tau) {
  'worklet';
  return 1 - Math.exp(-dt / tau);
}

/**
 * Ruido periódico. Solo armónicos ENTEROS de θ, para que el valor en θ=0 y en
 * θ=2π coincida y la onda cierre sin costura visible.
 */
export function ruido(ang, t) {
  'worklet';
  return (
    Math.sin(ang * 3 + t * 1.70) * 0.45 +
    Math.sin(ang * 5 - t * 2.30) * 0.30 +
    Math.sin(ang * 8 + t * 3.40) * 0.25
  );
}

/**
 * Altura de la onda en el punto `i` de 128.
 *
 * @param i       índice del punto, 0..127 (0 = arriba, avanza en sentido horario)
 * @param t       tiempo en segundos
 * @param nivel   amplitud del micrófono ya suavizada, 0..1
 * @param voz     envolvente de la voz de Rachel, 0..1
 * @param mezcla  `ruidoOnda` del estado: 0 = solo audio, 1 = solo procedural
 * @param fuente  FUENTE.ninguna | .nivel | .envolvente
 */
export function alturaOnda(i, t, nivel, voz, mezcla, fuente) {
  'worklet';
  const ang = (i / PUNTOS) * TAU;
  let v = 0;

  if (fuente === FUENTE.nivel) {
    /* Espejo sobre el eje vertical y peso hacia la mitad de arriba, que es lo
       que hacía la web al mapear las bandas graves a los primeros puntos.
       `j` es la distancia al punto más alto, 0..64. */
    const j = Math.min(i, PUNTOS - 1 - i);
    const peso = Math.pow(1 - j / (PUNTOS / 2), 0.9);
    v = nivel * peso * (0.45 + 0.55 * (0.5 + 0.5 * ruido(ang, t * 1.6)));
  } else if (fuente === FUENTE.envolvente) {
    /* Rachel hablando. expo-speech tampoco expone su audio, así que la onda la
       mueven los eventos `onBoundary` (uno por palabra) vía `pulsoVoz`. */
    v = voz * (0.45 + 0.55 * (0.5 + 0.5 * ruido(ang, t * 1.6)));
  }

  if (mezcla > 0) {
    const r = (ruido(ang, t) + 1) * 0.5;
    v = v * (1 - mezcla) + r * mezcla;
  }
  return v;
}

/* ═══════════════ Geometría, generada una sola vez ═══════════════ */

/** Congruencial lineal. Determinista y de sobra para colocar adornos. */
function crearPrng(semilla) {
  let s = semilla >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Los tres anillos: radio (×R), grosor, velocidad angular y sus arcos
 * discontinuos.
 */
export function generarAnillos() {
  const rnd = crearPrng(SEMILLA);
  const defs = [
    { radio: 1.24, grosor: 1.3, vel:  0.55, cantidad: 5, cobertura: 0.34 },
    { radio: 1.46, grosor: 1.0, vel: -0.34, cantidad: 9, cobertura: 0.18 },
    { radio: 1.72, grosor: 0.8, vel:  0.21, cantidad: 3, cobertura: 0.46 },
  ];
  return defs.map((d) => {
    const segmentos = [];
    for (let i = 0; i < d.cantidad; i++) {
      segmentos.push({
        inicio: (i / d.cantidad) * TAU + rnd() * 0.35,
        largo: TAU * d.cobertura * (0.55 + rnd() * 0.75),
      });
    }
    return { ...d, segmentos };
  });
}

/**
 * 96 partículas orbitando. `umbral` decide cuáles se ven: el estado fija una
 * `densidadParticulas` y solo se dibujan las que quedan por debajo.
 *
 * Consume el PRNG a continuación de los anillos, en el mismo orden que la web,
 * para que la nube de puntos salga idéntica.
 */
export function generarParticulas() {
  const rnd = crearPrng(SEMILLA);
  for (let i = 0; i < 5 + 9 + 3; i++) { rnd(); rnd(); }

  const lista = [];
  for (let i = 0; i < 96; i++) {
    lista.push({
      ang: rnd() * TAU,
      radio: 1.05 + rnd() * 0.95,
      vel: (rnd() - 0.5) * 0.9,
      tam: 0.6 + rnd() * 1.5,
      fase: 0.4 + rnd() * 2.2,
      umbral: rnd(),
    });
  }
  return lista;
}
