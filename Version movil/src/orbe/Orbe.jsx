/**
 * Rachel Móvil · el orbe
 *
 * Cinco capas de Skia, dibujadas en este orden: halo, anillos, partículas,
 * onda y esfera. Quién las mueve y con qué:
 *
 *   animación   │  useFrameCallback, en el hilo de UI
 *   estado      │  shared values, todos numéricos
 *   trayectos   │  useDerivedValue → SkPath
 *   aditivo     │  blendMode="plus"
 *   degradados  │  <RadialGradient>
 *
 * El glow NO usa sombras: se consigue trazando dos veces (una pasada gruesa y
 * translúcida, otra fina y opaca) en modo aditivo. Las sombras de Skia serían
 * más caras y se verían peor.
 */

import React, { useMemo, useImperativeHandle, forwardRef } from 'react';
import {
  Canvas, Group, Path, Circle, RadialGradient, Skia, vec,
} from '@shopify/react-native-skia';
import { useSharedValue, useFrameCallback, useDerivedValue } from 'react-native-reanimated';

import { ESTADOS, NOMBRES_ESTADO, NUMERICOS } from './estados';
import {
  TAU, PUNTOS, FUENTE, acercar, alturaOnda, generarAnillos, generarParticulas,
} from './fisica';
import { hexARgb, mezclar } from '../tema';

/* ═══════════════ Datos constantes ═══════════════
   Se calculan una vez al cargar el módulo. Los worklets pueden LEERLOS sin
   problema: Reanimated congela lo capturado, y aquí nunca se escribe. */

const ANILLOS = generarAnillos();
const PARTICULAS = generarParticulas();
const BLANCO = { r: 255, g: 255, b: 255 };

/** La tabla de estados con los colores ya convertidos a {r,g,b}. */
const TABLA = NOMBRES_ESTADO.map((nombre) => {
  const d = ESTADOS[nombre];
  const fila = { fuente: FUENTE[d.fuenteAudio] };
  for (const n of NUMERICOS) fila[n] = d[n];
  fila.nucleo = hexARgb(d.colorNucleo);
  fila.anillo = hexARgb(d.colorAnillo);
  fila.onda = hexARgb(d.colorOnda);
  return fila;
});

/**
 * Las partículas se reparten en tres grupos de brillo. Así se dibujan con tres
 * llamadas en vez de 96, sin perder el centelleo: cada grupo lleva su propia
 * opacidad. Un solo grupo sería más barato pero el orbe quedaría plano.
 */
const GRUPOS_BRILLO = [0.35, 0.62, 0.9];

const rgbaW = (c, a) => {
  'worklet';
  return `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${a})`;
};

/* ═══════════════ Componente ═══════════════ */

function OrbeBase({ estado = 'idle', ancho, alto, nivel }, ref) {
  const R = Math.min(ancho, alto) * 0.21;
  const cx = ancho / 2;
  const cy = alto / 2;

  /* ── Estado animado. Todo son números: los shared values de Reanimated no
        admiten mutar objetos en sitio, y con primitivas no hay ese problema. ── */
  const t = useSharedValue(0);
  const destinoIdx = useSharedValue(NOMBRES_ESTADO.indexOf(estado));
  const energia = useSharedValue(0);
  const energiaVoz = useSharedValue(0);
  const fuente = useSharedValue(TABLA[0].fuente);

  const radioNucleo = useSharedValue(TABLA[0].radioNucleo);
  const amplitudOnda = useSharedValue(TABLA[0].amplitudOnda);
  const ruidoOnda = useSharedValue(TABLA[0].ruidoOnda);
  const velAnillos = useSharedValue(TABLA[0].velocidadAnillos);
  const expAnillos = useSharedValue(TABLA[0].expansionAnillos);
  const densidad = useSharedValue(TABLA[0].densidadParticulas);
  const halo = useSharedValue(TABLA[0].intensidadHalo);
  const pulsoHz = useSharedValue(TABLA[0].pulsoHz);
  const pulsoAmp = useSharedValue(TABLA[0].pulsoAmplitud);

  // Canales de color, interpolados uno a uno.
  const nR = useSharedValue(TABLA[0].nucleo.r);
  const nG = useSharedValue(TABLA[0].nucleo.g);
  const nB = useSharedValue(TABLA[0].nucleo.b);
  const aR = useSharedValue(TABLA[0].anillo.r);
  const aG = useSharedValue(TABLA[0].anillo.g);
  const aB = useSharedValue(TABLA[0].anillo.b);
  const oR = useSharedValue(TABLA[0].onda.r);
  const oG = useSharedValue(TABLA[0].onda.g);
  const oB = useSharedValue(TABLA[0].onda.b);

  // El nivel del micrófono puede venir de fuera; si no, se queda en cero.
  const nivelInterno = useSharedValue(0);
  const nivelSV = nivel ?? nivelInterno;

  React.useEffect(() => {
    const i = NOMBRES_ESTADO.indexOf(estado);
    if (i >= 0) destinoIdx.value = i;
  }, [estado]);

  useImperativeHandle(ref, () => ({
    /** Un golpe de energía: una palabra pronunciada. Saturado a 1. */
    pulsoVoz(fuerza = 1) {
      energiaVoz.value = Math.min(1, energiaVoz.value + 0.55 * fuerza);
    },
    /**
     * ¿Cae este punto sobre el orbe? Geométrico contra el centro, no contra el
     * layout: el blanco llega hasta el primer anillo (R*1.4), bastante más
     * generoso que el núcleo visible y mucho más fácil de acertar con el pulgar.
     */
    puntoEnOrbe(x, y) {
      const dx = x - cx;
      const dy = y - cy;
      const alcance = R * 1.4;
      return dx * dx + dy * dy <= alcance * alcance;
    },
  }), [cx, cy, R]);

  /* ── El bucle. Corre en el hilo de UI, así que el orbe sigue vivo aunque la
        app esté esperando a Gemini o pintando una lista. ── */
  useFrameCallback((info) => {
    'worklet';
    // Tope de 50 ms: tras un parón, un dt enorme daría un salto feo.
    const dt = Math.min((info.timeSincePreviousFrame ?? 16) / 1000, 0.05);
    t.value += dt;

    const d = TABLA[destinoIdx.value];
    const k = acercar(dt, 0.11);    // numéricos: ~300 ms hasta asentarse
    const kc = acercar(dt, 0.14);   // colores, un pelo más lentos

    radioNucleo.value += (d.radioNucleo - radioNucleo.value) * k;
    amplitudOnda.value += (d.amplitudOnda - amplitudOnda.value) * k;
    ruidoOnda.value += (d.ruidoOnda - ruidoOnda.value) * k;
    velAnillos.value += (d.velocidadAnillos - velAnillos.value) * k;
    expAnillos.value += (d.expansionAnillos - expAnillos.value) * k;
    densidad.value += (d.densidadParticulas - densidad.value) * k;
    halo.value += (d.intensidadHalo - halo.value) * k;
    pulsoHz.value += (d.pulsoHz - pulsoHz.value) * k;
    pulsoAmp.value += (d.pulsoAmplitud - pulsoAmp.value) * k;

    nR.value += (d.nucleo.r - nR.value) * kc;
    nG.value += (d.nucleo.g - nG.value) * kc;
    nB.value += (d.nucleo.b - nB.value) * kc;
    aR.value += (d.anillo.r - aR.value) * kc;
    aG.value += (d.anillo.g - aG.value) * kc;
    aB.value += (d.anillo.b - aB.value) * kc;
    oR.value += (d.onda.r - oR.value) * kc;
    oG.value += (d.onda.g - oG.value) * kc;
    oB.value += (d.onda.b - oB.value) * kc;

    fuente.value = d.fuente;

    // La envolvente de voz decae sola; `pulsoVoz` la vuelve a subir.
    energiaVoz.value *= Math.exp(-dt * 3.2);

    /* Energía global: hincha el núcleo con el volumen. Se sigue suavizando de
       forma asimétrica (ataque rápido, caída lenta) porque es lo que hace que
       el orbe salte con la voz pero se desinfle con calma. */
    const objetivo =
      fuente.value === FUENTE.nivel ? nivelSV.value
      : fuente.value === FUENTE.envolvente ? energiaVoz.value
      : 0;
    const ke = acercar(dt, objetivo > energia.value ? 0.035 : 0.11);
    energia.value += (objetivo - energia.value) * ke;
  }, true);

  /* ── Radio del núcleo, con el pulso de respiración ── */
  const radioVivo = useDerivedValue(() => {
    const pulso = 1 + Math.sin(t.value * TAU * pulsoHz.value) * pulsoAmp.value;
    return R * radioNucleo.value * pulso * (1 + energia.value * 0.12);
  });

  /* ── Colores derivados ── */
  const colNucleo = useDerivedValue(() => rgbaW({ r: nR.value, g: nG.value, b: nB.value }, 1));
  const colAnillo = useDerivedValue(() => rgbaW({ r: aR.value, g: aG.value, b: aB.value }, 1));
  const colOnda = useDerivedValue(() => rgbaW({ r: oR.value, g: oG.value, b: oB.value }, 1));

  const centro = useMemo(() => vec(cx, cy), [cx, cy]);

  return (
    <Canvas style={{ width: ancho, height: alto }}>
      {/* Todo el orbe salvo la esfera final va en modo aditivo: donde dos
          capas se solapan, la luz se suma en vez de taparse. */}
      <Group blendMode="plus">
        <Halo {...{ centro, R, radioVivo, halo, nR, nG, nB, aR, aG, aB }} />
        <Anillos {...{ cx, cy, R, t, velAnillos, expAnillos, halo, colAnillo, aR, aG, aB }} />
        <Particulas {...{ cx, cy, R, t, velAnillos, expAnillos, densidad, halo, oR, oG, oB }} />
        <Onda {...{ cx, cy, R, t, radioVivo, amplitudOnda, ruidoOnda, fuente, nivelSV, energiaVoz, colOnda, oR, oG, oB }} />
        <NucleoBloom {...{ centro, radioVivo, nR, nG, nB, aR, aG, aB }} />
      </Group>

      {/* La esfera, en modo normal: es sólida, no una luz. */}
      <Esfera {...{ cx, cy, radioVivo, nR, nG, nB, aR, aG, aB, colOnda }} />
    </Canvas>
  );
}

/**
 * `memo` no es un adorno: la pantalla que contiene el orbe se re-renderiza
 * unas 16 veces por segundo mientras se graba, porque el nivel del micrófono
 * se sondea con un hook. Todas las props del orbe son estables (una cadena,
 * dos números y un shared value), así que memo lo deja completamente al
 * margen de esos renders. Su animación vive en el hilo de UI de todas formas.
 */
export default React.memo(forwardRef(OrbeBase));

/* ═══════════════ Capa 1 · Halo ═══════════════ */

function Halo({ centro, R, radioVivo, halo, nR, nG, nB, aR, aG, aB }) {
  const radio = useDerivedValue(() => radioVivo.value * 3.8);
  const colores = useDerivedValue(() => {
    const a = halo.value;
    const n = { r: nR.value, g: nG.value, b: nB.value };
    const an = { r: aR.value, g: aG.value, b: aB.value };
    return [rgbaW(n, 0.26 * a), rgbaW(an, 0.13 * a), rgbaW(an, 0)];
  });
  return (
    <Circle c={centro} r={radio}>
      <RadialGradient c={centro} r={radio} colors={colores} positions={[0, 0.26, 1]} />
    </Circle>
  );
}

/* ═══════════════ Capa 2 · Anillos ═══════════════ */

function Anillos(props) {
  return ANILLOS.map((def, i) => <Anillo key={i} def={def} {...props} />);
}

function Anillo({ def, cx, cy, R, t, velAnillos, expAnillos, halo, aR, aG, aB }) {
  const camino = useDerivedValue(() => {
    const p = Skia.Path.Make();
    const r = R * def.radio * expAnillos.value;
    const giro = t.value * def.vel * velAnillos.value;
    const caja = Skia.XYWHRect(cx - r, cy - r, r * 2, r * 2);
    // addArc abre un contorno nuevo por segmento; si no, Skia los uniría con
    // una línea recta cruzando el orbe.
    for (let s = 0; s < def.segmentos.length; s++) {
      const seg = def.segmentos[s];
      const desde = ((giro + seg.inicio) * 180) / Math.PI;
      const barrido = (seg.largo * 180) / Math.PI;
      p.addArc(caja, desde, barrido);
    }
    return p;
  });

  // Pasada difusa (gruesa y tenue) + pasada nítida. Esto es el glow.
  const difuso = useDerivedValue(() =>
    rgbaW({ r: aR.value, g: aG.value, b: aB.value }, 0.09 * halo.value));
  const nitido = useDerivedValue(() =>
    rgbaW({ r: aR.value, g: aG.value, b: aB.value }, 0.62 * halo.value));

  return (
    <>
      <Path path={camino} style="stroke" strokeWidth={def.grosor * 4.5} strokeCap="round" color={difuso} />
      <Path path={camino} style="stroke" strokeWidth={def.grosor} strokeCap="round" color={nitido} />
    </>
  );
}

/* ═══════════════ Capa 3 · Partículas ═══════════════ */

function Particulas(props) {
  return GRUPOS_BRILLO.map((_, i) => <GrupoParticulas key={i} grupo={i} {...props} />);
}

function GrupoParticulas({ grupo, cx, cy, R, t, velAnillos, expAnillos, densidad, halo, oR, oG, oB }) {
  const camino = useDerivedValue(() => {
    const p = Skia.Path.Make();
    for (let i = 0; i < PARTICULAS.length; i++) {
      const pt = PARTICULAS[i];
      if (pt.umbral > densidad.value) continue;

      const brillo = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t.value * pt.fase + pt.ang * 4));
      // Cada partícula cae en el grupo cuyo brillo se le parece más.
      const suyo = brillo < 0.45 ? 0 : brillo < 0.75 ? 1 : 2;
      if (suyo !== grupo) continue;

      const ang = pt.ang + t.value * pt.vel * velAnillos.value;
      const r = R * pt.radio * expAnillos.value;
      p.addCircle(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, pt.tam);
    }
    return p;
  });

  const color = useDerivedValue(() =>
    rgbaW({ r: oR.value, g: oG.value, b: oB.value }, GRUPOS_BRILLO[grupo] * 0.85 * halo.value));

  return <Path path={camino} color={color} />;
}

/* ═══════════════ Capa 4 · Onda ═══════════════ */

/**
 * Traza la polilínea circular como curvas cuadráticas entre puntos medios.
 * Pasar la curva POR los puntos daría esquinas; pasarla por los puntos medios
 * usando cada punto como control da una curva continua y cerrada.
 */
function trazarOnda(cx, cy, radio, amplitud, t, nivel, voz, mezcla, fuente, desfase) {
  'worklet';
  const px = [];
  const py = [];
  for (let i = 0; i < PUNTOS; i++) {
    const ang = (i / PUNTOS) * TAU - Math.PI / 2;   // arranca arriba
    const h = alturaOnda((i + desfase) % PUNTOS, t, nivel, voz, mezcla, fuente);
    const r = radio + h * amplitud;
    px.push(cx + Math.cos(ang) * r);
    py.push(cy + Math.sin(ang) * r);
  }

  const p = Skia.Path.Make();
  p.moveTo((px[PUNTOS - 1] + px[0]) / 2, (py[PUNTOS - 1] + py[0]) / 2);
  for (let i = 0; i < PUNTOS; i++) {
    const j = (i + 1) % PUNTOS;
    p.quadTo(px[i], py[i], (px[i] + px[j]) / 2, (py[i] + py[j]) / 2);
  }
  p.close();
  return p;
}

function Onda({ cx, cy, R, t, radioVivo, amplitudOnda, ruidoOnda, fuente, nivelSV, energiaVoz, oR, oG, oB }) {
  const amp = useDerivedValue(() => R * amplitudOnda.value);

  const principal = useDerivedValue(() => trazarOnda(
    cx, cy, radioVivo.value * 1.05, amp.value,
    t.value, nivelSV.value, energiaVoz.value, ruidoOnda.value, fuente.value, 0,
  ));

  // Una segunda onda desfasada media vuelta y a mitad de amplitud: da sensación
  // de profundidad sin que se lea como una segunda línea.
  const secundaria = useDerivedValue(() => trazarOnda(
    cx, cy, radioVivo.value * 1.16, amp.value * 0.55,
    t.value, nivelSV.value, energiaVoz.value, ruidoOnda.value, fuente.value, 32,
  ));

  const tenue = useDerivedValue(() => rgbaW({ r: oR.value, g: oG.value, b: oB.value }, 0.22));
  const glow = useDerivedValue(() => rgbaW({ r: oR.value, g: oG.value, b: oB.value }, 0.12));
  const fuerte = useDerivedValue(() => rgbaW({ r: oR.value, g: oG.value, b: oB.value }, 0.92));

  return (
    <>
      <Path path={secundaria} style="stroke" strokeWidth={1} color={tenue} />
      <Path path={principal} style="stroke" strokeWidth={6} color={glow} />
      <Path path={principal} style="stroke" strokeWidth={1.7} color={fuerte} />
    </>
  );
}

/* ═══════════════ Capa 5 · Núcleo ═══════════════ */

/** Bloom en tres capas concéntricas, de fuera a dentro. */
const CAPAS_BLOOM = [
  { escala: 2.6, alfa: 0.09 },
  { escala: 1.7, alfa: 0.13 },
  { escala: 1.15, alfa: 0.20 },
];

function NucleoBloom(props) {
  return CAPAS_BLOOM.map((capa, i) => <CapaBloom key={i} capa={capa} {...props} />);
}

function CapaBloom({ capa, centro, radioVivo, nR, nG, nB, aR, aG, aB }) {
  const radio = useDerivedValue(() => radioVivo.value * capa.escala);
  const colores = useDerivedValue(() => {
    const n = { r: nR.value, g: nG.value, b: nB.value };
    const a = { r: aR.value, g: aG.value, b: aB.value };
    return [rgbaW(n, capa.alfa), rgbaW(a, capa.alfa * 0.55), rgbaW(n, 0)];
  });
  return (
    <Circle c={centro} r={radio}>
      <RadialGradient c={centro} r={radio} colors={colores} positions={[0, 0.5, 1]} />
    </Circle>
  );
}

/** La esfera sólida, con la luz descentrada arriba-izquierda. */
function Esfera({ cx, cy, radioVivo, nR, nG, nB, aR, aG, aB, colOnda }) {
  const centro = useMemo(() => vec(cx, cy), [cx, cy]);
  const luz = useDerivedValue(() => vec(cx - radioVivo.value * 0.28, cy - radioVivo.value * 0.32));

  const colores = useDerivedValue(() => {
    const n = { r: nR.value, g: nG.value, b: nB.value };
    const a = { r: aR.value, g: aG.value, b: aB.value };
    return [
      rgbaW(mezclar(n, BLANCO, 0.6), 0.97),
      rgbaW(n, 0.88),
      rgbaW(a, 0.5),
      rgbaW(a, 0),
    ];
  });

  return (
    <>
      <Circle c={centro} r={radioVivo}>
        <RadialGradient c={luz} r={radioVivo} colors={colores} positions={[0, 0.4, 0.82, 1]} />
      </Circle>
      <Circle c={centro} r={radioVivo} style="stroke" strokeWidth={1} color={colOnda} opacity={0.4} />
    </>
  );
}
