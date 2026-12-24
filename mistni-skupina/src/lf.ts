/**
 * Stellar luminosity functions, V band.
 *
 * log10 of stars per pc^3 per magnitude, bins centred on integer M_V from -9 to +16.
 * OLD: evolved population (giants + main sequence below the turn-off).
 * YOUNG: ongoing star formation, dominated in light by OB stars and supergiants.
 * Only the shape matters: both are normalised to one solar V luminosity, so
 * (stars per pc^3) = phi * (luminosity density in Lsun/pc^3).
 */
export const M_FIRST = -9;
export const LEVELS = 26;
export const M_SUN = 4.83;
/** Stars fade in over this many magnitudes above the detection limit. */
export const FADE = 0.75;

const NONE = -99;
const LOG_OLD = [
  NONE, NONE, NONE, NONE, NONE, NONE, -6.6, -5.6, -4.9, -4.2, -3.65, -3.75, -3.25,
  -2.75, -2.5, -2.46, -2.5, -2.4, -2.3, -2.15, -2.0, -1.9, -1.9, -2.0, -2.1, -2.3,
];
const LOG_YOUNG = [
  -8.9, -7.6, -6.75, -6.1, -5.6, -5.2, -4.8, -4.4, -4.1, -3.8, -3.55, -3.35, -3.2,
  -3.05, -2.9, -2.85, -2.8, -2.75, -2.6, -2.5, -2.4, -2.3, -2.3, -2.4, -2.55, -2.7,
];

export const lum = (M: number) => 10 ** (-0.4 * (M - M_SUN));

const SUB = 20; // sub-steps per magnitude bin; stars are uniform in M within a bin
const eachStep = (f: (bin: number, M: number) => void) => {
  for (let b = 0; b < LEVELS; b++)
    for (let i = 0; i < SUB; i++) f(b, M_FIRST + b - 0.5 + (i + 0.5) / SUB);
};

function normalise(log: number[]): Float64Array {
  let light = 0;
  eachStep((b, M) => (light += (10 ** log[b] / SUB) * lum(M)));
  return Float64Array.from(log, (v) => (v === NONE ? 0 : 10 ** v / light));
}

/** Stars per solar luminosity in each magnitude bin, [old, young]. */
export const PHI = [normalise(LOG_OLD), normalise(LOG_YOUNG)];

export const U_FIRST = -12;
export const U_STEP = 0.25;
export const U_SIZE = 124;

/**
 * Fraction of the light still unresolved when stars brighter than absolute
 * magnitude Mlim are drawn individually. The diffuse component is multiplied by
 * this, so resolving stars never changes the total brightness.
 */
export function unresolved(pop: number, Mlim: number): number {
  let drawn = 0;
  eachStep((b, M) => {
    const w = Math.min(1, Math.max(0, (Mlim - M) / FADE));
    drawn += (PHI[pop][b] / SUB) * lum(M) * w;
  });
  return Math.max(0, 1 - drawn);
}

/** Interleaved (old, young) table for the GPU. */
export function unresolvedTable(): Float32Array<ArrayBuffer> {
  const t = new Float32Array(U_SIZE * 2);
  for (let i = 0; i < U_SIZE; i++)
    for (let p = 0; p < 2; p++) t[i * 2 + p] = unresolved(p, U_FIRST + i * U_STEP);
  return t;
}
