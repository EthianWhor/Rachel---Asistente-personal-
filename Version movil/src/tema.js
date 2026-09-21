/**
 * Rachel Móvil · tema
 *
 * Un único sitio para la paleta y el espaciado. En React Native no hay CSS que
 * duplique estos valores, así que el canvas del orbe y los componentes leen
 * exactamente los mismos números.
 *
 * Los helpers de color trabajan sobre objetos {r,g,b} mutables: `acercarColor`
 * interpola EN SITIO para no generar basura en cada frame de animación.
 */

export const COLORES = {
  fondo:       '#04040A',
  fondoElev:   '#0B0620',
  moradoHondo: '#2A0E4F',
  morado:      '#7B2FF7',
  azul:        '#2B6CFF',
  azulHondo:   '#123A8C',
  cian:        '#22D3EE',
  magenta:     '#C026D3',
  ambar:       '#F59E0B',
  rojo:        '#EF4444',
  verde:       '#34D399',

  texto:      '#E8EAF6',
  textoTenue: '#8B8FA8',
  textoDebil: '#565B75',

  panelFondo:  'rgba(13, 8, 32, 0.55)',
  panelBorde:  'rgba(123, 47, 247, 0.22)',
  panelBrillo: 'rgba(123, 47, 247, 0.08)',
  linea:       'rgba(139, 143, 168, 0.14)',
};

/** Escala de espaciado, de 1 a 5. */
export const E = { 1: 6, 2: 10, 3: 16, 4: 24, 5: 36 };

/** Radios `--r-xs`..`--r-lg`. */
export const R = { xs: 4, sm: 8, md: 14, lg: 20 };

/**
 * Nombres de las familias tal y como las registra `useFonts`.
 * Orbitron para cifras y etiquetas del HUD; Inter para texto corrido.
 */
export const F = {
  hud:        'Orbitron_500Medium',
  hudFuerte:  'Orbitron_700Bold',
  texto:      'Inter_400Regular',
  textoFino:  'Inter_300Light',
  textoMedio: 'Inter_500Medium',
};

/* ═══════════════ Helpers de color ═══════════════ */

/** '#7B2FF7' → {r:123, g:47, b:247} */
export function hexARgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Mezcla lineal; devuelve un objeto nuevo. Se usa dentro de worklets. */
export function mezclar(a, b, t) {
  'worklet';
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

/**
 * Acerca `actual` a `destino` un factor `t`. Muta `actual` en sitio: se llama
 * una vez por frame y por capa, así que crear objetos aquí sería costoso.
 */
export function acercarColor(actual, destino, t) {
  'worklet';
  actual.r += (destino.r - actual.r) * t;
  actual.g += (destino.g - actual.g) * t;
  actual.b += (destino.b - actual.b) * t;
}

/** {r,g,b} + alfa → 'rgba(123,47,247,0.5)' */
export function rgba(c, alfa) {
  'worklet';
  return `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${alfa})`;
}

export function clonar(c) {
  return { r: c.r, g: c.g, b: c.b };
}

/** El fondo de la app: tres capas apiladas. */
export const FONDO_CAPAS = {
  base: COLORES.fondo,
  alto: '#0D0725',   // radial 120% 80% at 50% 45%
  bajo: '#1A0A38',   // radial  90% 60% at 50% 110%
};
