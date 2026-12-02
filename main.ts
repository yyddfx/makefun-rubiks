// Rubik's cube solver for make.fun's "Build the best Rubik's Cube solver" bounty.
// A two-phase (Kociemba) solver written from the algorithm's published mathematics,
// strengthened three ways for this contest's shallow scrambles (16-18 moves):
//   1. it enumerates phase-1 solutions by increasing length and minimises the total,
//      instead of returning the first solution found (the house baseline does that);
//   2. it solves six views of every cube (three two-phase axes x normal/inverse)
//      and keeps the shortest answer.
// Phase-2 sub-searches run under a per-call node cap so the phase-1 enumeration
// keeps flowing; children are visited in ascending heuristic order.
// All budgets are node counts, never the clock: two executions write the same bytes.
// Tables are generated at start-up from the cubie definitions; nothing is read
// from disk but /input, and nothing is installed.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7; edges UR UF UL UB DR DF DL DB
// FR FL BL BR = 0..11. Faces U R F D L B = 0..5. A move is face*3 + power with
// power 0 = quarter clockwise, 1 = half, 2 = quarter counter-clockwise.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const FACE_NAME = 'URFDLB';
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAME.push(FACE_NAME[f] + ['', '2', "'"][p]);

function multiply(a, b) { // group product a.b (apply a, then b) on cubie arrays
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const j = b.cp[i]; cp[i] = a.cp[j]; co[i] = (a.co[j] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const j = b.ep[i]; ep[i] = a.ep[j]; eo[i] = (a.eo[j] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
const MOVE_CUBE = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f];
  const h = multiply(q, q);
  const c = multiply(h, q);
  MOVE_CUBE.push(q, h, c);
}
function inverseCube(a) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const j = a.cp[i]; cp[j] = i; co[j] = (3 - a.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const j = a.ep[i]; ep[j] = i; eo[j] = a.eo[i]; }
  return { cp, co, ep, eo };
}
function applyMoves(a, moves) {
  let r = a;
  for (const m of moves) r = multiply(r, MOVE_CUBE[m]);
  return r;
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], p = m % 3;
    out.push(m - p + (p === 1 ? 1 : 2 - p));
  }
  return out;
}

// ------------------------------------------------------- facelets -> cubies
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CORNER_COLOR[k][0] === s[CORNER_FACELET[i][ori]] && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) { j = k; break; }
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    if (j < 0) { o = 1; for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; break; } }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------- coordinates
const Cnk = []; // binomials, Cnk[n][k], 0 when k > n
for (let n = 0; n <= 12; n++) { Cnk.push([]); for (let k = 0; k <= 12; k++) Cnk[n].push(k === 0 ? 1 : k > n ? 0 : Cnk[n - 1][k - 1] + Cnk[n - 1][k]); }
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function getTwist(co) { let t = 0; for (let i = 0; i < 7; i++) t = 3 * t + co[i]; return t; }
function setTwist(t) { const co = new Array(8); let sum = 0; for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; } co[7] = (3 - (sum % 3)) % 3; return co; }
function getFlip(eo) { let f = 0; for (let i = 0; i < 11; i++) f = 2 * f + eo[i]; return f; }
function setFlip(f) { const eo = new Array(12); let sum = 0; for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; } eo[11] = sum % 2; return eo; }
function slicePositions(ep) { const p = []; for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i); return p; }
function getSlice(ep) { const p = slicePositions(ep); let r = 0; for (let j = 0; j < 4; j++) r += Cnk[p[j]][j + 1]; return r; }
function setSlice(r) { // returns occupied[12] booleans
  const occ = new Array(12).fill(false); const p = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) { let n = 11; while (Cnk[n][j + 1] > r) n--; p[j] = n; r -= Cnk[n][j + 1]; }
  for (const x of p) occ[x] = true; return occ;
}
function permRank(a, n) { let r = 0; for (let i = 0; i < n - 1; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++; r += c * FACT[n - 1 - i]; } return r; }
function permUnrank(r, n, base) { const a = new Array(n); const used = new Array(n).fill(false); for (let i = 0; i < n; i++) { let c = (r / FACT[n - 1 - i]) | 0; r -= c * FACT[n - 1 - i]; let k = -1; for (let v = 0; v < n; v++) { if (used[v]) continue; k++; if (k === c) { a[i] = base + v; used[v] = true; break; } } } return a; }
function getCornerPerm(cp) { return permRank(cp, 8); }
function getUDEdgePerm(ep) { return permRank(ep.slice(0, 8), 8); }
function getSlicePerm(ep) { const p = slicePositions(ep); return permRank(p.map((x) => ep[x] - 8), 4); }

// representative cubie states for coordinate decoding
function repForSlice(slice) { // ep with slice edges in order at occupied positions
  const occ = setSlice(slice); const ep = new Array(12); let a = 0, b = 8;
  for (let i = 0; i < 12; i++) ep[i] = occ[i] ? b++ : a++;
  return ep;
}
function repForSlicePerm(sp) { // slice edges permuted at positions 8..11
  const seq = permUnrank(sp, 4, 8); const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let j = 0; j < 4; j++) ep[8 + j] = seq[j];
  return ep;
}

// ------------------------------------------------------------ move tables
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cornerPermMove = new Uint16Array(40320 * 18);
const udEdgePermMove = new Uint16Array(40320 * 18);
const slicePermMove = new Uint16Array(24 * 18);
function buildMoveTables() {
  for (let t = 0; t < 2187; t++) { const co = setTwist(t); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const nco = new Array(8); for (let i = 0; i < 8; i++) nco[i] = (co[mc.cp[i]] + mc.co[i]) % 3; twistMove[t * 18 + m] = getTwist(nco); } }
  for (let f = 0; f < 2048; f++) { const eo = setFlip(f); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const neo = new Array(12); for (let i = 0; i < 12; i++) neo[i] = (eo[mc.ep[i]] + mc.eo[i]) % 2; flipMove[f * 18 + m] = getFlip(neo); } }
  for (let s = 0; s < 495; s++) { const ep = repForSlice(s); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const nep = new Array(12); for (let i = 0; i < 12; i++) nep[i] = ep[mc.ep[i]]; sliceMove[s * 18 + m] = getSlice(nep); } }
  for (let p = 0; p < 40320; p++) { const cp = permUnrank(p, 8, 0); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const ncp = new Array(8); for (let i = 0; i < 8; i++) ncp[i] = cp[mc.cp[i]]; cornerPermMove[p * 18 + m] = getCornerPerm(ncp); } }
  for (let p = 0; p < 40320; p++) { const head = permUnrank(p, 8, 0); const ep = head.concat([8, 9, 10, 11]); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const nep = new Array(12); for (let i = 0; i < 12; i++) nep[i] = ep[mc.ep[i]]; let ok = true; for (let i = 0; i < 8; i++) if (nep[i] > 7) { ok = false; break; } udEdgePermMove[p * 18 + m] = ok ? getUDEdgePerm(nep) : 0; } }
  for (let sp = 0; sp < 24; sp++) { const ep = repForSlicePerm(sp); for (let m = 0; m < 18; m++) { const mc = MOVE_CUBE[m]; const nep = new Array(12); for (let i = 0; i < 12; i++) nep[i] = ep[mc.ep[i]]; let ok = true; for (let i = 8; i < 12; i++) if (nep[i] < 8) { ok = false; break; } slicePermMove[sp * 18 + m] = ok ? getSlicePerm(nep) : 0; } }
}

// --------------------------------------------------------- pruning tables
const pruneTS = new Int8Array(2187 * 495); // (twist, slice)
const pruneFS = new Int8Array(2048 * 495); // (flip, slice)
const pruneCS = new Int8Array(40320 * 24); // (cornerPerm, slicePerm)
const pruneES = new Int8Array(40320 * 24); // (udEdgePerm, slicePerm)
function bfsPrune(table, sizeA, sizeB, moveA, moveB, moves, root) {
  table.fill(-1); table[root] = 0;
  const queue = new Int32Array(sizeA * sizeB); let qh = 0, qt = 0; queue[qt++] = root;
  while (qh < qt) {
    const cur = queue[qh++]; const a = (cur / sizeB) | 0, b = cur % sizeB; const d = table[cur] + 1;
    for (const m of moves) { const idx = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m]; if (table[idx] === -1) { table[idx] = d; queue[qt++] = idx; } }
  }
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U,U2,U',D,D2,D',R2,F2,L2,B2
const SLICE_HOME = 494; // getSlice of the identity cube: slice edges at positions 8..11
function buildPruning() {
  bfsPrune(pruneTS, 2187, 495, twistMove, sliceMove, ALL_MOVES, SLICE_HOME);
  bfsPrune(pruneFS, 2048, 495, flipMove, sliceMove, ALL_MOVES, SLICE_HOME);
  bfsPrune(pruneCS, 40320, 24, cornerPermMove, slicePermMove, PHASE2_MOVES, 0);
  bfsPrune(pruneES, 40320, 24, udEdgePermMove, slicePermMove, PHASE2_MOVES, 0);
}
function hPhase1(twist, flip, slice) { const a = pruneTS[twist * 495 + slice], b = pruneFS[flip * 495 + slice]; return a > b ? a : b; }
function hPhase2(cp, ep, sp) { const a = pruneCS[cp * 24 + sp], b = pruneES[ep * 24 + sp]; return a > b ? a : b; }

// ------------------------------------------------- rotations / conjugation
// Face normals in the order U R F D L B. A rotation is a permutation of the six
// normals; the rotation's cubie form is derived from the facelet geometry.
const NORMAL_PERMS = {
  id: [0, 1, 2, 3, 4, 5],
  rxPlus: [2, 1, 3, 5, 4, 0],  // +90 deg about the R-L axis: U->F->D->B->U
  rxMinus: [5, 1, 0, 2, 4, 3], // -90 deg about the R-L axis: U->B->D->F->U
  rzPlus: [4, 0, 2, 1, 3, 5],  // +90 deg about the F-B axis: U->L->D->R->U
  rzMinus: [1, 3, 2, 4, 0, 5], // -90 deg about the F-B axis: U->R->D->L->U
};
function rotationCube(rho) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const cSlots = CORNER_FACELET.map((fl) => fl.map((x) => (x / 9) | 0));
  const eSlots = EDGE_FACELET.map((fl) => fl.map((x) => (x / 9) | 0));
  const cMap = new Map(), eMap = new Map();
  cSlots.forEach((s, i) => cMap.set(s.slice().sort().join(','), i));
  eSlots.forEach((s, i) => eMap.set(s.slice().sort().join(','), i));
  for (let i = 0; i < 8; i++) {
    const image = cSlots[i].map((n) => rho[n]);
    const j = cMap.get(image.slice().sort().join(','));
    cp[j] = i; co[j] = cSlots[j].indexOf(rho[cSlots[i][0]]);
  }
  for (let i = 0; i < 12; i++) {
    const image = eSlots[i].map((n) => rho[n]);
    const j = eMap.get(image.slice().sort().join(','));
    ep[j] = i; eo[j] = eSlots[j].indexOf(rho[eSlots[i][0]]);
  }
  return { cp, co, ep, eo };
}
function sameCube(a, b) {
  for (let i = 0; i < 8; i++) if (a.cp[i] !== b.cp[i] || a.co[i] !== b.co[i]) return false;
  for (let i = 0; i < 12; i++) if (a.ep[i] !== b.ep[i] || a.eo[i] !== b.eo[i]) return false;
  return true;
}
// For a rotation pair (R, Rinv): the state Rinv.S.R is the cube seen with a
// different axis as the U-D axis; a solution's moves map back one by one
// through m -> R.m.Rinv, again a single face turn.
function conjugationTools(R, Rinv) {
  const moveMap = new Array(18);
  for (let m = 0; m < 18; m++) {
    const c = multiply(multiply(R, MOVE_CUBE[m]), Rinv);
    for (let k = 0; k < 18; k++) if (sameCube(c, MOVE_CUBE[k])) { moveMap[m] = k; break; }
  }
  return {
    apply: (s) => multiply(multiply(Rinv, s), R),
    moveMap,
  };
}

// ---------------------------------------------------------------- searches
const PHASE2_SET = new Set(PHASE2_MOVES);
function oppSkip(face, prevFace) { // canonical order for commuting opposite faces
  return prevFace >= 0 && face === (prevFace + 3) % 6 && face < prevFace;
}
// Children are visited in ascending heuristic order (static scratch arrays,
// one row per depth level), which finds short completions early and so
// tightens every bound sooner.
const SC_M = new Int32Array(40 * 18), SC_H = new Int32Array(40 * 18);
const SC_A = new Int32Array(40 * 18), SC_B = new Int32Array(40 * 18), SC_C = new Int32Array(40 * 18);
function orderKids(cnt, base) { // insertion sort of the row by SC_H
  for (let i = 1; i < cnt; i++) {
    const m = SC_M[base + i], h = SC_H[base + i], a = SC_A[base + i], b = SC_B[base + i], c = SC_C[base + i];
    let j = i - 1;
    while (j >= 0 && SC_H[base + j] > h) { SC_M[base + j + 1] = SC_M[base + j]; SC_H[base + j + 1] = SC_H[base + j]; SC_A[base + j + 1] = SC_A[base + j]; SC_B[base + j + 1] = SC_B[base + j]; SC_C[base + j + 1] = SC_C[base + j]; j--; }
    SC_M[base + j + 1] = m; SC_H[base + j + 1] = h; SC_A[base + j + 1] = a; SC_B[base + j + 1] = b; SC_C[base + j + 1] = c;
  }
}
function enumPhase1(twist, flip, slice, depth, prevFace, path, budget, cb, level) {
  if (budget.out) return;
  if (depth === 0) { if (twist === 0 && flip === 0 && slice === SLICE_HOME) cb(path); return; }
  const h = hPhase1(twist, flip, slice);
  if (h === 0 || h > depth) return;
  const base = level * 18; let cnt = 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace || oppSkip(f, prevFace)) continue;
    const ntw = twistMove[twist * 18 + m], nfl = flipMove[flip * 18 + m], nsl = sliceMove[slice * 18 + m];
    const hh = hPhase1(ntw, nfl, nsl);
    if (hh > depth - 1 || (hh === 0 && depth > 1)) continue;
    SC_M[base + cnt] = m; SC_H[base + cnt] = hh; SC_A[base + cnt] = ntw; SC_B[base + cnt] = nfl; SC_C[base + cnt] = nsl; cnt++;
  }
  orderKids(cnt, base);
  for (let i = 0; i < cnt; i++) {
    if (--budget.n < 0) { budget.out = true; return; }
    path.push(SC_M[base + i]);
    enumPhase1(SC_A[base + i], SC_B[base + i], SC_C[base + i], depth - 1, (SC_M[base + i] / 3) | 0, path, budget, cb, level + 1);
    path.pop();
    if (budget.out) return;
  }
}
const S2_M = new Int32Array(40 * 18), S2_H = new Int32Array(40 * 18);
const S2_A = new Int32Array(40 * 18), S2_B = new Int32Array(40 * 18), S2_C = new Int32Array(40 * 18);
function orderKids2(cnt, base) {
  for (let i = 1; i < cnt; i++) {
    const m = S2_M[base + i], h = S2_H[base + i], a = S2_A[base + i], b = S2_B[base + i], c = S2_C[base + i];
    let j = i - 1;
    while (j >= 0 && S2_H[base + j] > h) { S2_M[base + j + 1] = S2_M[base + j]; S2_H[base + j + 1] = S2_H[base + j]; S2_A[base + j + 1] = S2_A[base + j]; S2_B[base + j + 1] = S2_B[base + j]; S2_C[base + j + 1] = S2_C[base + j]; j--; }
    S2_M[base + j + 1] = m; S2_H[base + j + 1] = h; S2_A[base + j + 1] = a; S2_B[base + j + 1] = b; S2_C[base + j + 1] = c;
  }
}
function dfsPhase2(cp, ep, sp, depth, prevFace, path, budget, sub, level) {
  if (budget.out || sub.out) return false;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  const h = hPhase2(cp, ep, sp);
  if (h === 0 || h > depth) return false;
  const base = level * 18; let cnt = 0;
  for (const m of PHASE2_MOVES) {
    const f = (m / 3) | 0;
    if (f === prevFace || oppSkip(f, prevFace)) continue;
    const ncp = cornerPermMove[cp * 18 + m], nep = udEdgePermMove[ep * 18 + m], nsp = slicePermMove[sp * 18 + m];
    const hh = hPhase2(ncp, nep, nsp);
    if (hh > depth - 1 || (hh === 0 && depth > 1)) continue;
    S2_M[base + cnt] = m; S2_H[base + cnt] = hh; S2_A[base + cnt] = ncp; S2_B[base + cnt] = nep; S2_C[base + cnt] = nsp; cnt++;
  }
  orderKids2(cnt, base);
  for (let i = 0; i < cnt; i++) {
    if (--budget.n < 0) { budget.out = true; return false; }
    if (--sub.n < 0) { sub.out = true; return false; }
    path.push(S2_M[base + i]);
    if (dfsPhase2(S2_A[base + i], S2_B[base + i], S2_C[base + i], depth - 1, (S2_M[base + i] / 3) | 0, path, budget, sub, level + 1)) return true;
    path.pop();
    if (budget.out || sub.out) return false;
  }
  return false;
}
function solvePhase2(cp, ep, sp, limit, budget, cap2) {
  const path = [];
  for (let d = hPhase2(cp, ep, sp); d <= limit; d++) {
    path.length = 0;
    const sub = { n: cap2, out: false };
    if (dfsPhase2(cp, ep, sp, d, -1, path, budget, sub, 0)) return path.slice();
    if (budget.out) return null;
  }
  return null;
}
function solveTwoPhase(cubie, budget, cap2) {
  const twist = getTwist(cubie.co), flip = getFlip(cubie.eo), slice = getSlice(cubie.ep);
  let best = null, bestLen = 23;
  const path = [];
  for (let d1 = hPhase1(twist, flip, slice); d1 <= 12 && d1 < bestLen; d1++) {
    path.length = 0;
    enumPhase1(twist, flip, slice, d1, -1, path, budget, (p1) => {
      if (p1.length > 0 && PHASE2_SET.has(p1[p1.length - 1])) return; // that move belongs to phase 2; the shorter prefix covers it
      const st2 = applyMoves(cubie, p1);
      const cp = getCornerPerm(st2.cp), ep = getUDEdgePerm(st2.ep), sp = getSlicePerm(st2.ep);
      if (p1.length + hPhase2(cp, ep, sp) >= bestLen) return;
      const sol2 = solvePhase2(cp, ep, sp, bestLen - p1.length - 1, budget, cap2);
      if (sol2) { best = p1.concat(sol2); bestLen = best.length; }
    }, 0);
    if (budget.out) break;
  }
  return best;
}

// ------------------------------------------------------------- per-cube top
const ROT_UD = conjugationTools(IDENTITY, IDENTITY);
const ROT_FB = conjugationTools(rotationCube(NORMAL_PERMS.rxMinus), rotationCube(NORMAL_PERMS.rxPlus));
const ROT_RL = conjugationTools(rotationCube(NORMAL_PERMS.rzPlus), rotationCube(NORMAL_PERMS.rzMinus));
function solveCube(cubie, cfg) {
  let best = null;
  const views = [
    { rot: ROT_UD, inv: false, n: cfg.nUD },
    { rot: ROT_UD, inv: true, n: cfg.nUDi },
    { rot: ROT_FB, inv: false, n: cfg.nFB },
    { rot: ROT_RL, inv: false, n: cfg.nRL },
    { rot: ROT_FB, inv: true, n: cfg.nFBi },
    { rot: ROT_RL, inv: true, n: cfg.nRLi },
  ];
  for (const v of views) {
    if (best && best.length <= cfg.stopAt) break;
    let state = v.rot.apply(cubie);
    if (v.inv) state = inverseCube(state);
    const budget = { n: v.n, out: false };
    let sol = solveTwoPhase(state, budget, cfg.cap2);
    if (sol) {
      if (v.inv) sol = invertMoves(sol);
      sol = sol.map((m) => v.rot.moveMap[m]);
      if (!best || sol.length < best.length) best = sol;
    }
  }
  return best;
}

// --------------------------------------------------------------------- main
const CFG = { nUD: 1400000, nUDi: 1000000, nFB: 1000000, nRL: 1000000, nFBi: 700000, nRLi: 700000, cap2: 150000, stopAt: 15 };
buildMoveTables();
buildPruning();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  if (!/^i\d{3}$/.test(id)) continue;
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cubie = fromFacelets(s);
  const sol = solveCube(cubie, CFG) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
