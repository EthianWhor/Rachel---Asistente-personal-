/**
 * Rachel Móvil · estados del orbe
 *
 * Cada estado son dos textos, tres colores y nueve parámetros numéricos. Los
 * valores están fijados a mano: el orbe debe verse igual en cada arranque y en
 * cada dispositivo.
 *
 * Dos detalles deliberados:
 *
 *  1. Las pistas asumen pantalla táctil. No hace falta detectar el modo de
 *     entrada: esto siempre es un teléfono.
 *
 *  2. `fuenteAudio: 'nivel'` significa que la onda se alimenta de UN número
 *     —el nivel en dBFS que entrega `expo-audio`— y no de un espectro de
 *     frecuencias. La forma se reconstruye a partir de esa amplitud con
 *     armónicos procedurales pesados hacia los graves: se ve como una onda de
 *     voz, pero no lo es, y el nombre del campo lo deja dicho.
 */

export const ESTADOS = {
  idle: {
    etiqueta: 'En espera',
    pista: 'Toca el orbe para hablar',
    colorNucleo: '#2B6CFF',   // azul
    colorAnillo: '#2A0E4F',   // morado hondo
    colorOnda:   '#2B6CFF',
    radioNucleo: 0.80,
    amplitudOnda: 0.09,
    ruidoOnda: 1.00,
    velocidadAnillos: 0.35,
    expansionAnillos: 1.00,
    densidadParticulas: 0.35,
    intensidadHalo: 0.55,
    pulsoHz: 0.22,
    pulsoAmplitud: 0.045,
    fuenteAudio: 'ninguna',
  },

  listening: {
    etiqueta: 'Escuchando',
    pista: 'Habla… se corta solo al terminar',
    colorNucleo: '#22D3EE',   // cian
    colorAnillo: '#2B6CFF',
    colorOnda:   '#22D3EE',
    radioNucleo: 0.74,
    amplitudOnda: 0.58,
    ruidoOnda: 0.14,
    velocidadAnillos: 0.75,
    expansionAnillos: 1.16,
    densidadParticulas: 0.60,
    intensidadHalo: 0.95,
    pulsoHz: 0.5,
    pulsoAmplitud: 0.02,
    fuenteAudio: 'nivel',
  },

  thinking: {
    etiqueta: 'Procesando',
    pista: 'Rachel está pensando',
    colorNucleo: '#7B2FF7',   // morado
    colorAnillo: '#C026D3',
    colorOnda:   '#7B2FF7',
    radioNucleo: 0.68,
    amplitudOnda: 0.24,
    ruidoOnda: 1.00,
    velocidadAnillos: 2.60,
    expansionAnillos: 0.92,
    densidadParticulas: 1.00,
    intensidadHalo: 0.85,
    pulsoHz: 1.45,
    pulsoAmplitud: 0.075,
    fuenteAudio: 'ninguna',
  },

  speaking: {
    etiqueta: 'Rachel',
    pista: '',
    colorNucleo: '#C026D3',   // magenta
    colorAnillo: '#7B2FF7',
    colorOnda:   '#C026D3',
    radioNucleo: 0.86,
    amplitudOnda: 0.44,
    ruidoOnda: 0.55,
    velocidadAnillos: 1.10,
    expansionAnillos: 1.06,
    densidadParticulas: 0.70,
    intensidadHalo: 1.00,
    pulsoHz: 0.7,
    pulsoAmplitud: 0.03,
    fuenteAudio: 'envolvente',
  },

  alert: {
    etiqueta: 'Atención',
    pista: 'El tiempo no alcanza · toca para preguntarme',
    colorNucleo: '#F59E0B',   // ámbar
    colorAnillo: '#EF4444',   // rojo
    colorOnda:   '#F59E0B',
    radioNucleo: 0.78,
    amplitudOnda: 0.32,
    ruidoOnda: 0.85,
    velocidadAnillos: 1.70,
    expansionAnillos: 1.10,
    densidadParticulas: 0.45,
    intensidadHalo: 1.00,
    pulsoHz: 2.20,
    pulsoAmplitud: 0.09,
    fuenteAudio: 'ninguna',
  },
};

export const NOMBRES_ESTADO = Object.keys(ESTADOS);

/**
 * Los parámetros que se interpolan como números. Los colores van aparte
 * porque necesitan lerp por canal.
 */
export const NUMERICOS = [
  'radioNucleo',
  'amplitudOnda',
  'ruidoOnda',
  'velocidadAnillos',
  'expansionAnillos',
  'densidadParticulas',
  'intensidadHalo',
  'pulsoHz',
  'pulsoAmplitud',
];
