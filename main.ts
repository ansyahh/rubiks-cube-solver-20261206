// CubeForge — a two-phase solver for the 3x3x3 cube, written for
// make.fun's rubiks-cube-solver-01-run-20261206.
//
// One number in, one number out per cube is not the game here: each cube
// gets a move string, and shorter is worth more (200 + 800*(par/moves)^2
// points per cube, par two under the scramble length). So the solver hunts
// for short solutions, not just any solution.
//
// Method: Kociemba's two-phase idea, built from the competition's own cube
// definition (facelet order, the 18 face turns). Phase 1 drives the cube
// into the subgroup where corners and edges are oriented and the middle
// slice edges sit in their slice; phase 2 finishes inside that subgroup
// with only U/D quarter turns and R/L/F/B half turns. Both phases search
// by iterative deepening over integer coordinates, guided by breadth-first
// pruning tables built once at start-up. Every limit is a counted number
// of search nodes — never the wall clock — so two runs write identical
// bytes.
//
// Run: node main.ts (reads $MAKEFUN_INPUT_DIR/<id>/cube.txt, writes
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt; defaults /input and /output).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U, R, F, D, L, B. Move m = face*3 + power (0 quarter, 1 half,
// 2 counter-quarter clockwise as seen looking at the face). Corners URF,
// UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL,
// DB, FR, FL, BL, BR. The six basic turns below are the competition's
// own definition: applying turn f sends the cubie at slot i to the slot
// the table names, twisting it by the table's orientation delta.
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet positions (Kociemba order: faces U,R,F,D,L,B, nine facelets each,
// read row by row as the face is seen from outside).
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie arrays, or null if it names
// no reachable cube. A corner is read by finding its U/D facelet (that
// sets the twist); an edge by matching its two colours in either order.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// One basic face turn applied to cubie arrays, in place. A scratch pair of
// arrays is reused by the table builders so building tables allocates
// nothing per move.
const _ncp = new Array(8);
const _nco = new Array(8);
const _nep = new Array(12);
const _neo = new Array(12);
function applyBasic(cp, co, ep, eo, face) {
  const b = BASIC[face];
  for (let i = 0; i < 8; i++) { _ncp[i] = cp[b.cp[i]]; _nco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _nep[i] = ep[b.ep[i]]; _neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = _ncp[i]; co[i] = _nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _nep[i]; eo[i] = _neo[i]; }
}
function applyMove(cp, co, ep, eo, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(cp, co, ep, eo, face);
}

// ------------------------------------------------------------- coordinates
// twist: corner orientations as a base-3 number over corners 0..6 (the
// 8th follows from the twist sum). flip: edge orientations as a base-2
// number over edges 0..10. slice: which 4 of the 12 edge slots hold the
// middle-slice edges (FR, FL, BL, BR), ranked as a combination. Perms are
// Lehmer codes.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C = [];
for (let n = 0; n <= 12; n++) {
  C[n] = new Array(n + 1).fill(0);
  for (let k = 0; k <= n; k++) C[n][k] = (k === 0 || k === n) ? 1 : C[n - 1][k - 1] + C[n - 1][k];
}
function binom(n, k) { return (k < 0 || k > n) ? 0 : C[n][k]; }
function twistOf(co) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let x = 0; for (let i = 10; i >= 0; i--) x = x * 2 + eo[i]; return x; }
function sliceOf(ep) {
  const p = [];
  for (let s = 0; s < 12; s++) if (ep[s] >= 8) p.push(s);
  return binom(p[0], 1) + binom(p[1], 2) + binom(p[2], 3) + binom(p[3], 4);
}
const SLICE_SOLVED = 494; // slots 8, 9, 10, 11
function permCode(arr, n) {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}
function cornerPermOf(cp) { return permCode(cp, 8); }
function edgePerm8Of(ep) { return permCode(ep.slice(0, 8), 8); }
function slicePermOf(ep) { return permCode(ep.slice(8, 12).map((v) => v - 8), 4); }

// Decoders: coordinate value back to cubie arrays, for the table builders.
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipToEo(x) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = x % 2; s += eo[i]; x = (x / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
function sliceToEp(s) {
  // Unrank the combination p0 < p1 < p2 < p3 from C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4).
  const p = [0, 0, 0, 0];
  let rem = s;
  let max = 12;
  for (let i = 3; i >= 0; i--) {
    let v = i;
    while (v + 1 < max && binom(v + 1, i + 1) <= rem) v++;
    p[i] = v;
    rem -= binom(v, i + 1);
    max = v;
  }
  const ep = new Array(12);
  let e = 0;
  let k = 0;
  for (let slot = 0; slot < 12; slot++) {
    if (k < 4 && slot === p[k]) { ep[slot] = 8 + k; k++; }
    else { ep[slot] = e++; }
  }
  return ep;
}
function permToArray(code, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const arr = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (code / f) | 0;
    arr[i] = avail.splice(idx, 1)[0];
    code %= f;
  }
  return arr;
}
const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ZERO8 = [0, 0, 0, 0, 0, 0, 0, 0];
const ZERO12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2. Inside the phase-1
// subgroup these keep corners/edges oriented and the slice edges in place.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------------------- tables (built once)
// Move tables: for every coordinate value and every move, the coordinate
// after that move. Pruning tables: breadth-first distances from solved
// over coordinate pairs, so a search can stop as soon as depth + distance
// passes the depth it is allowed.
let TWIST_MOVE;
let FLIP_MOVE;
let SLICE_MOVE; // [coord*18 + move]
let CP_MOVE;
let EP_MOVE;
let SP_MOVE; // [coord*10 + k] over P2_MOVES
let TF_PRUN;
let FS_PRUN; // phase-1 pruning
let CS_PRUN;
let ES_PRUN; // phase-2 pruning

function buildMoveTables() {
  TWIST_MOVE = new Int32Array(2187 * 18);
  FLIP_MOVE = new Int32Array(2048 * 18);
  SLICE_MOVE = new Int32Array(495 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const cp = ID_CP.slice();
      const co2 = co.slice();
      const ep = ID_EP.slice();
      const eo = ZERO12.slice();
      applyMove(cp, co2, ep, eo, m);
      TWIST_MOVE[t * 18 + m] = twistOf(co2);
    }
  }
  for (let x = 0; x < 2048; x++) {
    const eo = flipToEo(x);
    for (let m = 0; m < 18; m++) {
      const cp = ID_CP.slice();
      const co = ZERO8.slice();
      const ep = ID_EP.slice();
      const eo2 = eo.slice();
      applyMove(cp, co, ep, eo2, m);
      FLIP_MOVE[x * 18 + m] = flipOf(eo2);
    }
  }
  for (let s = 0; s < 495; s++) {
    const ep0 = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const cp = ID_CP.slice();
      const co = ZERO8.slice();
      const ep = ep0.slice();
      const eo = ZERO12.slice();
      applyMove(cp, co, ep, eo, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(ep);
    }
  }
  CP_MOVE = new Int32Array(40320 * 10);
  EP_MOVE = new Int32Array(40320 * 10);
  SP_MOVE = new Int32Array(24 * 10);
  for (let p = 0; p < 40320; p++) {
    const cp0 = permToArray(p, 8);
    for (let k = 0; k < 10; k++) {
      const cp = cp0.slice();
      const co = ZERO8.slice();
      const ep = ID_EP.slice();
      const eo = ZERO12.slice();
      applyMove(cp, co, ep, eo, P2_MOVES[k]);
      CP_MOVE[p * 10 + k] = cornerPermOf(cp);
    }
  }
  for (let p = 0; p < 40320; p++) {
    const ep0 = permToArray(p, 8).concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const cp = ID_CP.slice();
      const co = ZERO8.slice();
      const ep = ep0.slice();
      const eo = ZERO12.slice();
      applyMove(cp, co, ep, eo, P2_MOVES[k]);
      EP_MOVE[p * 10 + k] = edgePerm8Of(ep);
    }
  }
  for (let p = 0; p < 24; p++) {
    const ep0 = [0, 1, 2, 3, 4, 5, 6, 7].concat(permToArray(p, 4).map((v) => v + 8));
    for (let k = 0; k < 10; k++) {
      const cp = ID_CP.slice();
      const co = ZERO8.slice();
      const ep = ep0.slice();
      const eo = ZERO12.slice();
      applyMove(cp, co, ep, eo, P2_MOVES[k]);
      SP_MOVE[p * 10 + k] = slicePermOf(ep);
    }
  }
}

// Breadth-first distances from the solved coordinate pair. The queue holds
// packed pairs a*sizeB + b; depth fits in a signed byte (no phase-1 or
// phase-2 distance here passes 20).
function bfsPrun(sizeA, sizeB, moveA, moveB, nMoves, solvedA, solvedB) {
  const depth = new Int8Array(sizeA * sizeB).fill(-1);
  const queue = new Int32Array(sizeA * sizeB);
  const start = solvedA * sizeB + solvedB;
  depth[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (depth[nxt] < 0) { depth[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return depth;
}

function buildPrunTables() {
  TF_PRUN = bfsPrun(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18, 0, 0);
  FS_PRUN = bfsPrun(2048, 495, FLIP_MOVE, SLICE_MOVE, 18, 0, SLICE_SOLVED);
  CS_PRUN = bfsPrun(40320, 24, CP_MOVE, SP_MOVE, 10, 0, 0);
  ES_PRUN = bfsPrun(40320, 24, EP_MOVE, SP_MOVE, 10, 0, 0);
}

// Phase-2 lookup table: for every subgroup state within 6 moves of solved,
// the shortest solving path, packed into one number: the length in the low
// 3 bits, then the moves as base-32 digits (5 bits a move — a move number
// runs to 17, so 4 bits would silently truncate B2/B'). Built once by
// breadth-first search from solved over the phase-2 moves. A phase-2
// search can then stop six moves early and read the finish off the table,
// which makes short phase-2 solutions far cheaper to find than a blind
// deepening search would.
let P2_TABLE;
function buildP2Table() {
  P2_TABLE = new Map();
  const qCp = [0];
  const qEp = [0];
  const qSp = [0];
  const qPacked = [0];
  const qFace = [-1];
  P2_TABLE.set(0, 0);
  let head = 0;
  while (head < qCp.length) {
    const cp = qCp[head];
    const ep = qEp[head];
    const sp = qSp[head];
    const packed = qPacked[head];
    const face = qFace[head];
    head++;
    const len = packed % 8;
    if (len >= 6) continue;
    const code = (packed - len) / 8;
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      if (!moveAllowed(m, face)) continue;
      const ncp = CP_MOVE[cp * 10 + k];
      const nep = EP_MOVE[ep * 10 + k];
      const nsp = SP_MOVE[sp * 10 + k];
      const key = (ncp * 40320 + nep) * 24 + nsp;
      if (P2_TABLE.has(key)) continue;
      // Solving the child means undoing m, then solving the parent.
      const inv = (m % 3 === 0) ? m + 2 : (m % 3 === 2) ? m - 2 : m;
      const childPacked = (len + 1) + 8 * (inv + 32 * code);
      P2_TABLE.set(key, childPacked);
      qCp.push(ncp);
      qEp.push(nep);
      qSp.push(nsp);
      qPacked.push(childPacked);
      qFace.push((m / 3) | 0);
    }
  }
}

// Unpack a table path into move numbers.
function unpackPath(packed) {
  const len = packed % 8;
  let code = (packed - len) / 8;
  const out = new Array(len);
  for (let i = 0; i < len; i++) { out[i] = code % 32; code = (code - out[i]) / 32; }
  return out;
}

// ------------------------------------------------------------------- search
// Node budget: the only limiter (work, not wall clock) so output is
// stable across runs and machines. A whole-set cap keeps the 60 s wall
// safe even on a slower grader; each cube also gets its own cap so one
// hard cube cannot eat the set.
const budget = { nodes: 0, limit: 12000000, total: 0, totalLimit: 120000000, exhausted: false, enumLimit: Infinity };
function tick() {
  budget.total++;
  if (++budget.nodes > budget.limit || budget.total > budget.totalLimit) budget.exhausted = true;
  return !budget.exhausted;
}

// Same-face runs are pointless; opposite faces commute, so only one order
// of each opposite pair (U before D, R before L, F before B) is tried.
function moveAllowed(m, prevFace) {
  const face = (m / 3) | 0;
  if (face === prevFace) return false;
  if (prevFace === 3 && face === 0) return false;
  if (prevFace === 4 && face === 1) return false;
  if (prevFace === 5 && face === 2) return false;
  return true;
}

// Phase 1: depth-first enumeration of exact-depth solutions into `out`
// (at most `cap` of them). Pruned by the two phase-1 tables: a state whose
// distance already overshoots the depth left is cut.
function dfs1(tw, fl, sl, depth, maxDepth, prevFace, path, out, cap) {
  if (budget.exhausted || budget.nodes > budget.enumLimit) return;
  tick();
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) out.push(path.slice());
    return;
  }
  const h = TF_PRUN[tw * 2048 + fl] > FS_PRUN[fl * 495 + sl] ? TF_PRUN[tw * 2048 + fl] : FS_PRUN[fl * 495 + sl];
  if (depth + h > maxDepth) return;
  for (let m = 0; m < 18; m++) {
    if (!moveAllowed(m, prevFace)) continue;
    path.push(m);
    dfs1(TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m],
      depth + 1, maxDepth, (m / 3) | 0, path, out, cap);
    path.pop();
    if (out.length >= cap || budget.exhausted) return;
  }
}

// Phase 2: iterative deepening over the subgroup moves. Returns the move
// list, or null when the depth cap is passed or this call's node cap runs
// out (a null here means "not found in the time given", not "no solution").
// Six moves from the end the lookup table answers exactly: a state in it
// is that many moves from solved, a state outside it is further away.
function dfs2(cp, ep, sp, depth, maxDepth, prevFace, path, cap) {
  if (budget.exhausted || budget.nodes - cap.start > cap.nodes) return false;
  tick();
  if (cp === 0 && ep === 0 && sp === 0) return true;
  const rem = maxDepth - depth;
  if (rem <= 0) return false;
  if (rem <= 6) {
    const packed = P2_TABLE.get((cp * 40320 + ep) * 24 + sp);
    if (packed === undefined) return false;
    const len = packed % 8;
    if (len > rem) return false;
    const moves = unpackPath(packed);
    if (moveAllowed(moves[0], prevFace)) {
      for (const m of moves) path.push(m);
      return true;
    }
    // The table's shortest finish starts with a move this path cannot
    // use (same face as the last move); fall through and search on, where
    // a longer finish may still fit.
  }
  const h1 = CS_PRUN[cp * 24 + sp];
  const h2 = ES_PRUN[ep * 24 + sp];
  if (depth + (h1 > h2 ? h1 : h2) > maxDepth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    if (!moveAllowed(m, prevFace)) continue;
    path.push(m);
    if (dfs2(CP_MOVE[cp * 10 + k], EP_MOVE[ep * 10 + k], SP_MOVE[sp * 10 + k],
      depth + 1, maxDepth, (m / 3) | 0, path, cap)) return true;
    path.pop();
    if (budget.exhausted || budget.nodes - cap.start > cap.nodes) return false;
  }
  return false;
}

function solvePhase2(cp, ep, sp, maxLen, nodeCap) {
  const h1 = CS_PRUN[cp * 24 + sp];
  const h2 = ES_PRUN[ep * 24 + sp];
  const h0 = h1 > h2 ? h1 : h2;
  const cap = { start: budget.nodes, nodes: nodeCap };
  for (let d = h0; d <= maxLen; d++) {
    const path = [];
    if (dfs2(cp, ep, sp, 0, d, -1, path, cap)) return path;
    if (budget.exhausted || budget.nodes - cap.start > cap.nodes) return null;
  }
  return null;
}

// The phase-2 coordinates of a cube after phase-1 moves `p1` are applied.
function phase2CoordsOf(state, p1) {
  const cp = state.cp.slice();
  const co = state.co.slice();
  const ep = state.ep.slice();
  const eo = state.eo.slice();
  for (const m of p1) applyMove(cp, co, ep, eo, m);
  return { cp: cornerPermOf(cp), ep: edgePerm8Of(ep), sp: slicePermOf(ep) };
}

// Solve one cube. Collects phase-1 candidates from every depth up to 13,
// ranks them by their total lower bound (phase-1 length + phase-2
// distance), then tries phase 2 on the most promising first. A solution
// of 15 moves or fewer ends the search for this cube: at 15 the cube is
// already worth 897–1000 of its 1000 points, and the nodes are worth more
// on the cubes still unsolved.
function solveCube(state) {
  const tw0 = twistOf(state.co);
  const fl0 = flipOf(state.eo);
  const sl0 = sliceOf(state.ep);
  let best = null;
  let bestLen = Infinity;
  const cands = [];
  const P1_CAP = 1500;
  // Enumeration gets its own sub-budget: a hard cube must not spend the
  // whole per-cube allowance collecting phase-1 states and leave nothing
  // for phase 2 (an unanswered cube forfeits any reward for the entry).
  const enumStart = budget.nodes;
  budget.enumLimit = enumStart + 4000000;
  for (let d1 = 0; d1 <= 13; d1++) {
    if (budget.exhausted || budget.nodes > budget.enumLimit) break;
    const sols = [];
    dfs1(tw0, fl0, sl0, 0, d1, -1, [], sols, P1_CAP);
    for (const p1 of sols) {
      const c = phase2CoordsOf(state, p1);
      const h1 = CS_PRUN[c.cp * 24 + c.sp];
      const h2 = ES_PRUN[c.ep * 24 + c.sp];
      cands.push({ p1, d1, h2: h1 > h2 ? h1 : h2, c });
    }
    if (bestLen <= 15) break;
  }
  budget.enumLimit = Infinity;
  cands.sort((a, b) => (a.d1 + a.h2) - (b.d1 + b.h2) || a.h2 - b.h2);
  for (const cand of cands) {
    if (budget.exhausted) break;
    if (cand.d1 + cand.h2 >= bestLen) break;
    if (bestLen <= 15) break;
    const cap = Math.min(18, bestLen - 1 - cand.d1);
    if (cap < cand.h2) continue;
    const p2 = solvePhase2(cand.c.cp, cand.c.ep, cand.c.sp, cap, 500000);
    if (p2 !== null) {
      const total = cand.d1 + p2.length;
      if (total < bestLen) { bestLen = total; best = cand.p1.concat(p2); }
    }
  }
  if (best !== null) return best;
  // No short solution found in budget: fall back to the first phase-1
  // solution at increasing depth with a plain phase-2 run, on a fresh
  // allowance, so the cube is still answered rather than left blank.
  budget.nodes = 0;
  budget.limit = Math.min(8000000, Math.max(1000000, budget.totalLimit - budget.total));
  budget.exhausted = false;
  for (let d1 = 0; d1 <= 13; d1++) {
    if (budget.exhausted) break;
    const sols = [];
    dfs1(tw0, fl0, sl0, 0, d1, -1, [], sols, 1);
    if (sols.length === 0) continue;
    const c = phase2CoordsOf(state, sols[0]);
    const p2 = solvePhase2(c.cp, c.ep, c.sp, 18, 1000000);
    if (p2 !== null) return sols[0].concat(p2);
  }
  return [];
}

// ---------------------------------------------------------------------- main
function main() {
  buildMoveTables();
  buildPrunTables();
  buildP2Table();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const state = fromFacelets(text);
    if (state === null) throw new Error(`${id}/cube.txt names no cube`);
    budget.nodes = 0;
    budget.limit = Math.min(12000000, Math.max(1000000, budget.totalLimit - budget.total));
    budget.exhausted = false;
    const moves = solveCube(state);
    if (process.env.MAKEFUN_DEBUG) console.error(`${id}: len=${moves.length} nodes=${budget.nodes} total=${budget.total}`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
