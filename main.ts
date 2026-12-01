// A Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// The idea is Herbert Kociemba's two-phase algorithm: first drive the cube into the
// subgroup where every edge and corner is oriented and the four middle-slice edges sit
// in the middle slice (phase 1), then finish it with only half turns of the side faces
// plus quarter turns of U and D (phase 2). Both phases are iterative-deepening searches
// guided by exact pruning tables built here at start-up, so the search never over- or
// under-estimates a distance. Three whole-cube orientations are tried (each of the three
// face pairs in turn playing the role of U/D) and the shortest solution wins.
//
// Everything is budgeted by work, never by the clock: each search counts the nodes it
// visits and stops at a fixed budget, so two runs on the same set write byte-identical
// answers. Node 22 standard library only, no network, no files read besides the cubes.
//
//   node main.ts            (reads /input, writes /output; MAKEFUN_INPUT_DIR and
//                            MAKEFUN_OUTPUT_DIR stand in for those paths locally)

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ notation

export const FACE = 'URFDLB';
const POW = ['', '2', "'"];
/** Move numbers are face * 3 + power: 0 a quarter turn, 1 a half, 2 a counter-quarter. */
export const moveName = (m) => FACE[(m / 3) | 0] + POW[m % 3];

// ------------------------------------------------------------------ budgets

/** The longest solution the search will return. */
const MAX_LEN = 22;
/** The deepest phase-1 leg: twelve moves always reach the subgroup. */
const MAX_D1 = 12;
/** First-solution pass on the home orientation: guarantees every cube an answer. */
const QUICK_NODES = 3000000;
/** Improvement pass, per orientation. */
const AXIS_NODES = 30000000;
/** Stop improving a cube once a solution this short is in hand. */
const EARLY_EXIT = 15;

// ------------------------------------------------------------------ the cube

/**
 * The six face turns as cubie data. For a turn t, cp[to] is the corner position the
 * cubie now sitting at `to` came from, co[to] the twist it picked up on the way, and
 * ep/eo the same for the edges. Corners are numbered URF UFL ULB UBR DFR DLF DBL DRB,
 * edges UR UF UL UB DR DF DL DB FR FL BL BR — Kociemba's numbering, which is also the
 * order the kit's facelet string implies.
 */
const TURNS = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

/** The three facelets of each corner position, in the 54-letter string. */
const CORNER_AT = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
/** The two facelets of each edge position. */
const EDGE_AT = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
/** The colours of each corner piece, U/D colour first. */
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
/** The colours of each edge piece, U/D colour first where it has one. */
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** A fresh solved cubie state. */
export function freshState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

const _tcp = new Array(8);
const _tco = new Array(8);
const _tep = new Array(12);
const _teo = new Array(12);

/** Applies one quarter turn of face f to the state, in place. */
export function applyTurn(st, f) {
  const t = TURNS[f];
  const { cp, co, ep, eo } = st;
  for (let i = 0; i < 8; i++) {
    const s = t.cp[i];
    _tcp[i] = cp[s];
    _tco[i] = (co[s] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const s = t.ep[i];
    _tep[i] = ep[s];
    _teo[i] = (eo[s] + t.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = _tcp[i]; co[i] = _tco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _tep[i]; eo[i] = _teo[i]; }
  return st;
}

/** Applies move number m (face x 3 + power) to the state. */
function applyMove(st, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyTurn(st, f);
  return st;
}

/** The 54-letter facelet string of a state. */
export function toFacelets(st) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[9 * f + 4] = FACE[f];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_AT[i][(n + st.co[i]) % 3]] = CORNER_COL[st.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_AT[i][(n + st.eo[i]) % 2]] = EDGE_COL[st.ep[i]][n];
  }
  return out.join('');
}

/** The cubie state a 54-letter facelet string names, or null when it names no cube. */
export function fromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACE.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACE[f]) return null;
  const st = freshState();
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_AT[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[fl[(ori + 1) % 3]];
    const c2 = s[fl[(ori + 2) % 3]];
    let piece = -1;
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_COL[j];
      if (cc[0] === s[fl[ori]] && cc[1] === c1 && cc[2] === c2) { piece = j; break; }
    }
    if (piece < 0 || seenC[piece]) return null;
    seenC[piece] = true;
    st.cp[i] = piece;
    st.co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_AT[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let piece = -1;
    let ori = 0;
    for (let j = 0; j < 12; j++) {
      const ec = EDGE_COL[j];
      if (ec[0] === a && ec[1] === b) { piece = j; ori = 0; break; }
      if (ec[0] === b && ec[1] === a) { piece = j; ori = 1; break; }
    }
    if (piece < 0 || seenE[piece]) return null;
    seenE[piece] = true;
    st.ep[i] = piece;
    st.eo[i] = ori;
  }
  if (toFacelets(st) !== s) return null;
  return st;
}

function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ coordinates

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) { r *= n - i; r /= i + 1; }
  return r;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

/** Lehmer code of seq, a permutation of 0..k-1. */
function lehmerEncode(seq) {
  const k = seq.length;
  let code = 0;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let v = 0; v < seq[i]; v++) {
      let used = false;
      for (let j = 0; j < i; j++) if (seq[j] === v) { used = true; break; }
      if (!used) smaller++;
    }
    code += smaller * FACT[k - 1 - i];
  }
  return code;
}

/** The permutation of 0..k-1 whose Lehmer code is `code`. */
function lehmerDecode(code, k) {
  const seq = new Array(k);
  const avail = [];
  for (let v = 0; v < k; v++) avail.push(v);
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (code / f) | 0;
    code %= f;
    seq[i] = avail.splice(idx, 1)[0];
  }
  return seq;
}

/**
 * Rank of a k-subset of {0..n-1}, given its positions in ascending order.
 * With mirror=true the rank counts combinations in colex order on the mirrored
 * positions n-1-p, so the home middle-slice set {8,9,10,11} ranks 0 — that is what
 * lets phase 2 read the slice permutation straight off the combined coordinate.
 * With mirror=false it is plain colex on the positions themselves.
 */
function combRank(pos, n, mirror) {
  const k = pos.length;
  let rank = 0;
  for (let i = 0; i < k; i++) {
    rank += mirror ? cnk(n - 1 - pos[k - 1 - i], i + 1) : cnk(pos[i], i + 1);
  }
  return rank;
}

/** The k-subset of {0..n-1} of the given rank, positions ascending. */
function combUnrank(rank, k, n, mirror) {
  const b = new Array(k);
  let r = rank;
  for (let i = k; i >= 1; i--) {
    let v = i - 1;
    while (cnk(v + 1, i) <= r) v++;
    b[i - 1] = v;
    r -= cnk(v, i);
  }
  const pos = new Array(k);
  if (mirror) {
    for (let i = 0; i < k; i++) pos[i] = n - 1 - b[k - 1 - i];
  } else {
    for (let i = 0; i < k; i++) pos[i] = b[i];
  }
  return pos;
}

/**
 * The coordinate of the sub-permutation of pieces lo..hi inside a full permutation
 * array P (length nPos, -1 where a piece is not tracked): combination rank of the
 * positions they occupy, times k!, plus the Lehmer code of their order.
 */
export function permGet(P, lo, hi, nPos, mirror) {
  const k = hi - lo + 1;
  const pos = [];
  const seq = [];
  for (let j = 0; j < nPos; j++) {
    const p = P[j];
    if (p >= lo && p <= hi) { pos.push(j); seq.push(p - lo); }
  }
  return combRank(pos, nPos, mirror) * FACT[k] + lehmerEncode(seq);
}

/** The inverse: writes the sub-permutation of coordinate `idx` into P, -1 elsewhere. */
export function permSet(idx, lo, hi, nPos, mirror, P) {
  const k = hi - lo + 1;
  const comb = (idx / FACT[k]) | 0;
  const code = idx % FACT[k];
  const pos = combUnrank(comb, k, nPos, mirror);
  const seq = lehmerDecode(code, k);
  for (let j = 0; j < nPos; j++) P[j] = -1;
  for (let i = 0; i < k; i++) P[pos[i]] = lo + seq[i];
  return P;
}

/** Corner orientation as a base-3 number over the first seven corners. */
export function twistGet(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
export function twistSet(v, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
/** Edge orientation as a base-2 number over the first eleven edges. */
export function flipGet(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
export function flipSet(v, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; s += eo[i]; v = (v / 2) | 0; }
  eo[11] = (2 - (s % 2)) % 2;
  return eo;
}

/** Parity (0 even, 1 odd) of the corner permutation. */
export function cornerParity(cp) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s & 1;
}

// ------------------------------------------------------------------ tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FR = 11880; // 495 slice sets x 24 orders of the slice edges
const N_URF = 20160; // 28 corner sets x 720 orders
const N_URD = 20160; // 28 edge sets x 720 orders — valid only inside the subgroup,
// where the six UR..DF edges are confined to the eight non-slice positions
const N_SLICE = 495;
const N_S24 = 24;

const T = { ready: false };

/** A move table for one coordinate: table[v * 18 + m] is the coordinate after move m. */
function buildMoveTable(size, set, get) {
  const table = new Int32Array(size * 18);
  const st = freshState();
  for (let v = 0; v < size; v++) {
    set(st, v);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        applyTurn(st, f);
        table[v * 18 + f * 3 + p] = get(st);
      }
      applyTurn(st, f); // fourth quarter turn: back where this face started
    }
  }
  return table;
}

/** Breadth-first distances from 0 over `size` states, following `step(state, move)`. */
function bfsPrune(size, step, moves) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    for (let k = 0; k < moves.length; k++) {
      const nxt = step(cur, moves[k]);
      if (dist[nxt] === 255) {
        dist[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return dist;
}

/** Phase 2's moves: quarter turns of U and D, half turns of the side faces. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN2 = new Uint8Array(18);
for (const m of MOVES2) IN2[m] = 1;
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);

/**
 * The moves allowed after a move of face `last` (6 means none yet): never the same
 * face twice running, and of an opposite pair only the order U-then-D, R-then-L,
 * F-then-B — the reverse order reaches the same cubes and is searched once.
 */
function nextLists(moves) {
  const lists = [];
  for (let last = 0; last <= 6; last++) {
    const out = [];
    for (const m of moves) {
      const f = (m / 3) | 0;
      if (last !== 6 && (f === last || f === last - 3)) continue;
      out.push(m);
    }
    lists.push(out);
  }
  return lists;
}
const NEXT1 = nextLists(ALL_MOVES);
const NEXT2 = nextLists(MOVES2);

/** Builds every move and pruning table once. */
export function buildTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, (st, v) => twistSet(v, st.co), (st) => twistGet(st.co));
  T.flip = buildMoveTable(N_FLIP, (st, v) => flipSet(v, st.eo), (st) => flipGet(st.eo));
  // The slice coordinate uses the mirrored ranking (home slice set ranks 0); the
  // corner and edge coordinates use plain colex on the positions themselves.
  T.frtobr = buildMoveTable(N_FR, (st, v) => permSet(v, 8, 11, 12, true, st.ep), (st) => permGet(st.ep, 8, 11, 12, true));
  T.urf = buildMoveTable(N_URF, (st, v) => permSet(v, 0, 5, 8, false, st.cp), (st) => permGet(st.cp, 0, 5, 8, false));
  T.urd = buildMoveTable(N_URD, (st, v) => permSet(v, 0, 5, 12, false, st.ep), (st) => permGet(st.ep, 0, 5, 12, false));
  // The slice set after a move depends only on the set before it, not on the order
  // of the slice edges, so the slice transition is read off the combined table with
  // the order part set to zero.
  T.sliceMove = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < 18; m++) T.sliceMove[s * 18 + m] = (T.frtobr[s * 24 * 18 + m] / 24) | 0;
  }
  // Phase 1: exact distance to the subgroup, as the worse of the flip and twist views.
  T.p1f = bfsPrune(N_FLIP * N_SLICE, (i, m) => {
    const flip = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return T.flip[flip * 18 + m] * N_SLICE + T.sliceMove[slice * 18 + m];
  }, ALL_MOVES);
  T.p1t = bfsPrune(N_TWIST * N_SLICE, (i, m) => {
    const twist = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return T.twist[twist * 18 + m] * N_SLICE + T.sliceMove[slice * 18 + m];
  }, ALL_MOVES);
  // Phase 2: exact distance home inside the subgroup, as the worse of the corner and
  // edge views. The state packs (corner or edge coordinate, slice-edge order, parity);
  // the slice set stays home through phase 2, so the combined coordinate is just the
  // order part, 0..23. A quarter turn flips corner parity, a half turn does not.
  const step2 = (table) => (i, m) => {
    const par = i & 1;
    const rest = i >> 1;
    const s24 = rest % N_S24;
    const c = (rest / N_S24) | 0;
    return (table[c * 18 + m] * N_S24 + (T.frtobr[s24 * 18 + m] % N_S24)) * 2 + (par ^ (m % 3 === 1 ? 0 : 1));
  };
  T.p2a = bfsPrune(N_URF * N_S24 * 2, step2(T.urf), MOVES2);
  T.p2b = bfsPrune(N_URD * N_S24 * 2, step2(T.urd), MOVES2);
  T.ready = true;
}

/** The built tables, exported for local testing. */
export { T };

// ------------------------------------------------------------------ orientations

/**
 * Whole-cube rotations, as facelet permutations plus a renaming of the face letters.
 * Rotating a cube and renaming its colours by the same rotation leaves a valid cube
 * with the centres fixed — the same cube seen from another side. Axis 1 tips the cube
 * so F becomes U, axis 2 so R becomes U; axis 0 is the cube as given.
 */
const ROT_A_TO = [53, 52, 51, 50, 49, 48, 47, 46, 45, 11, 14, 17, 10, 13, 16, 9, 12, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 18, 19, 20, 21, 22, 23, 24, 25, 26, 42, 39, 36, 43, 40, 37, 44, 41, 38, 35, 34, 33, 32, 31, 30, 29, 28, 27];
const ROT_B_TO = [42, 39, 36, 43, 40, 37, 44, 41, 38, 6, 3, 0, 7, 4, 1, 8, 5, 2, 24, 21, 18, 25, 22, 19, 26, 23, 20, 15, 12, 9, 16, 13, 10, 17, 14, 11, 33, 30, 27, 34, 31, 28, 35, 32, 29, 47, 50, 53, 46, 49, 52, 45, 48, 51];
const AXES = [
  { to: null, rename: null, unmap: null },
  { to: ROT_A_TO, rename: [5, 1, 0, 2, 4, 3], unmap: [2, 1, 3, 5, 4, 0] },
  { to: ROT_B_TO, rename: [4, 0, 2, 1, 3, 5], unmap: [1, 3, 2, 4, 0, 5] },
];

/** The facelet string of the cube tipped onto orientation `ax`. */
export function rotateFacelets(s, ax) {
  const { to, rename } = AXES[ax];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[to[i]] = FACE[rename[FACE.indexOf(s[i])]];
  return out.join('');
}

/** Maps moves found on orientation `ax` back to moves on the cube as given. */
export function unmapMoves(moves, ax) {
  const unmap = AXES[ax].unmap;
  return moves.map((m) => unmap[(m / 3) | 0] * 3 + (m % 3));
}

// ------------------------------------------------------------------ the search

/** Scratch search state, reused across cubes so the hot loops allocate nothing. */
const S = {
  path: new Int8Array(32),
  best: new Int8Array(32),
  bestLen: MAX_LEN + 1,
  spent: 0,
  budget: 0,
  stop: false,
  first: false,
  flip0: 0, twist0: 0, slice0: 0,
  axis: null,
};

/** Phase-1 distance to the subgroup: the worse of the flip and twist views. */
function h1(flip, twist, slice) {
  const a = T.p1f[flip * N_SLICE + slice];
  const b = T.p1t[twist * N_SLICE + slice];
  return a > b ? a : b;
}

/** Phase-2 distance home: the worse of the corner and edge views. */
function h2(urf, urd, s24, par) {
  const a = T.p2a[(urf * N_S24 + s24) * 2 + par];
  const b = T.p2b[(urd * N_S24 + s24) * 2 + par];
  return a > b ? a : b;
}

/**
 * Phase 2: depth-first, exact depth `togo`, inside the subgroup. Returns true on
 * finding a finish; the path is left in S.path. `depth` counts from the phase-1 leg.
 */
function phase2(depth, togo, urf, urd, s24, par, last) {
  if (++S.spent > S.budget) { S.stop = true; return false; }
  if (togo === 0) return h2(urf, urd, s24, par) === 0;
  if (h2(urf, urd, s24, par) > togo) return false;
  const next = NEXT2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path[depth] = m;
    if (phase2(depth + 1, togo - 1,
      T.urf[urf * 18 + m], T.urd[urd * 18 + m], T.frtobr[s24 * 18 + m] % N_S24,
      par ^ (m % 3 === 1 ? 0 : 1), (m / 3) | 0)) return true;
    if (S.stop) return false;
  }
  return false;
}

/** Runs phase 2 for a phase-1 leg of length d1, keeping the shortest finish found.
 * The phase-2 start is found by replaying the leg on the cube itself: the UR..DF
 * edge coordinate is only meaningful inside the subgroup, so it is read off the
 * replayed cube rather than tracked through phase 1. At most `maxD2` phase-2 moves
 * are spent, and never enough to reach the best length already in hand. */
function tryPhase2(d1, maxD2) {
  const w = {
    cp: S.axis.cp.slice(), co: S.axis.co.slice(),
    ep: S.axis.ep.slice(), eo: S.axis.eo.slice(),
  };
  for (let i = 0; i < d1; i++) applyMove(w, S.path[i]);
  const urf = permGet(w.cp, 0, 5, 8, false);
  const urd = permGet(w.ep, 0, 5, 12, false);
  const s24 = permGet(w.ep, 8, 11, 12, true) % N_S24;
  const par = cornerParity(w.cp);
  const last = d1 === 0 ? 6 : (S.path[d1 - 1] / 3) | 0;
  const d2min = h2(urf, urd, s24, par);
  for (let d2 = d2min; d2 <= maxD2 && d1 + d2 < S.bestLen; d2++) {
    if (phase2(d1, d2, urf, urd, s24, par, last)) {
      S.best.set(S.path.subarray(0, d1 + d2));
      S.bestLen = d1 + d2;
      if (S.first) S.stop = true;
      return;
    }
    if (S.stop) return;
  }
}

/**
 * Phase 1, exact depth: depth-first to exactly `togo` more moves. The quick pass
 * uses it — it wants any solution fast, and the first leg that lands in the
 * subgroup hands over to phase 2. A leg that ends on a phase-2 move is skipped:
 * the shorter leg already covers it, with that move in phase 2.
 */
function phase1Exact(depth, togo, flip, twist, slice, last) {
  if (++S.spent > S.budget) { S.stop = true; return; }
  if (togo === 0) {
    if (h1(flip, twist, slice) === 0 && (depth === 0 || !IN2[S.path[depth - 1]])) tryPhase2(depth, MAX_LEN);
    return;
  }
  if (h1(flip, twist, slice) > togo) return;
  const next = NEXT1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    S.path[depth] = m;
    phase1Exact(depth + 1, togo - 1,
      T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.sliceMove[slice * 18 + m],
      (m / 3) | 0);
    if (S.stop) return;
  }
}

/** Sets up one orientation of a cube for a search. */
function setupAxis(st) {
  S.flip0 = flipGet(st.eo);
  S.twist0 = twistGet(st.co);
  S.slice0 = (permGet(st.ep, 8, 11, 12, true) / N_S24) | 0;
  S.axis = st;
}

/**
 * Two-phase search on one orientation, quick pass: legs of increasing exact depth,
 * stopping at the first solution. Returns the best moves found in that orientation
 * (null when the budget ran out first), its length, and nodes spent. `bound` is a
 * length to beat; the search never returns anything that long or longer.
 */
function solveAxisQuick(st, budget, bound) {
  setupAxis(st);
  S.budget = budget;
  S.spent = 0;
  S.stop = false;
  S.first = true;
  S.bestLen = bound;
  for (let d1 = 0; d1 < S.bestLen && d1 <= MAX_D1 && !S.stop; d1++) {
    phase1Exact(0, d1, S.flip0, S.twist0, S.slice0, 6);
  }
  if (S.bestLen > MAX_LEN) return { moves: null, len: S.bestLen, spent: S.spent };
  return { moves: Array.from(S.best.subarray(0, S.bestLen)), len: S.bestLen, spent: S.spent };
}

/**
 * Two-phase search on one orientation, improvement pass: legs of increasing exact
 * depth, keeping every shorter solution the budget reaches. Same return shape as
 * the quick pass.
 */
function solveAxisImprove(st, budget, bound) {
  setupAxis(st);
  S.budget = budget;
  S.spent = 0;
  S.stop = false;
  S.first = false;
  S.bestLen = bound;
  for (let d1 = 0; d1 < S.bestLen && d1 <= MAX_D1 && !S.stop; d1++) {
    phase1Exact(0, d1, S.flip0, S.twist0, S.slice0, 6);
  }
  if (S.bestLen > MAX_LEN) return { moves: null, len: S.bestLen, spent: S.spent };
  return { moves: Array.from(S.best.subarray(0, S.bestLen)), len: S.bestLen, spent: S.spent };
}

/**
 * Solves one cube: a quick first-solution pass guarantees an answer, then each of
 * the three orientations is searched for something shorter, within its own fixed
 * node budget. Returns {moves, len, nodes}.
 */
export function solveCube(st) {
  let best = null;
  let bestLen = MAX_LEN + 1;
  let nodes = 0;
  const quick = solveAxisQuick(st, QUICK_NODES, bestLen);
  nodes += quick.spent;
  if (quick.moves !== null) { best = quick.moves; bestLen = quick.len; }
  if (bestLen > EARLY_EXIT) {
    for (let ax = 0; ax < 3 && bestLen > EARLY_EXIT; ax++) {
      const ast = ax === 0 ? st : fromFacelets(rotateFacelets(toFacelets(st), ax));
      const r = solveAxisImprove(ast, AXIS_NODES, bestLen);
      nodes += r.spent;
      if (r.moves !== null && r.len < bestLen) {
        bestLen = r.len;
        best = ax === 0 ? r.moves : unmapMoves(r.moves, ax);
      }
    }
  }
  return { moves: best, len: bestLen, nodes };
}

// ------------------------------------------------------------------ driver

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(IN_DIR).sort()) {
  let moves = null;
  try {
    const text = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
    const st = fromFacelets(text);
    if (st === null) throw new Error(id + '/cube.txt names no cube');
    moves = solveCube(st).moves;
  } catch {
    moves = null; // an unanswered instance still gets its file, worth 0, not a crash
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
