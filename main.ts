// Rubik's Cube 3x3 solver — Kociemba two-phase search, written from scratch in this session.
//
// Method (public algorithm, original implementation):
//  * cubie model (corner/edge permutation + orientation) with coordinates
//    twist (3^7), flip (2^11), slice (C(12,4)) for phase 1, and corner / edge
//    permutation (8!) + slice permutation (4!) for phase 2;
//  * pruning tables built once by breadth-first search (flip+slice, twist+slice,
//    twist+flip, corner-perm+slice-perm, edge-perm+slice-perm);
//  * phase 1: depth-first search into the subgroup G1, enumerating phase-1
//    solutions of increasing length; phase 2: IDA* inside G1. The best total
//    length found within a fixed NODE budget wins. The budget counts nodes,
//    never wall-clock time, so two runs are byte-identical.
//  * input: $MAKEFUN_INPUT_DIR/<id>/cube.txt (54 facelets, Kociemba order);
//    output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt, moves in the half-turn metric.
//
// The six quarter-turns and the facelet layout are the competition's own
// definitions (kit program/scorer/checker/cube.mjs header): they fix what a
// move means, so this solver agrees with the checker by construction. All
// search code below is original work written for this entry.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- puzzle definition
const FACES = 'URFDLB';
// The six face turns as cubie permutations (U R F D L B), see the header note.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Facelet indices of each corner / edge in the Kociemba net (faces U,R,F,D,L,B of 9).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1, 0, 0, 0, 0]);
  for (let k = 1; k <= 4; k++) CNK[n][k] = (n > 0 ? CNK[n - 1][k - 1] : 0) + (n > 0 ? CNK[n - 1][k] : 0);
}

// Combination index of the 4 positions holding the UD-slice edges, reversed so
// the solved cube (slice edges at positions 8,9,10,11) has index 0.
function sliceEncode(isSlice) {
  let idx = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (isSlice[i]) {
      idx += CNK[i][k + 1];
      k++;
    }
  }
  return 494 - idx;
}
function sliceDecode(idx, out) {
  let rest = 494 - idx;
  let k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) {
    if (CNK[i][k] <= rest) {
      rest -= CNK[i][k];
      out[i] = true;
      k--;
    }
  }
}

// Factorial number system (Lehmer code) for a permutation of 0..n-1.
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, out) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = avail.splice(c, 1)[0];
  }
}

// ---------------------------------------------------------------- the 18 moves
// Move number m = face * 3 + power (power 0 quarter, 1 half, 2 counter-quarter).
const CP18 = new Int8Array(18 * 8);
const CO18 = new Int8Array(18 * 8);
const EP18 = new Int8Array(18 * 12);
const EO18 = new Int8Array(18 * 12);
function buildMove18() {
  for (let f = 0; f < 6; f++) {
    let cp = [0, 1, 2, 3, 4, 5, 6, 7];
    let co = [0, 0, 0, 0, 0, 0, 0, 0];
    let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const b = BASIC[f];
    for (let p = 0; p < 3; p++) {
      const ncp = new Array(8);
      const nco = new Array(8);
      const nep = new Array(12);
      const neo = new Array(12);
      for (let i = 0; i < 8; i++) {
        ncp[i] = cp[b.cp[i]];
        nco[i] = (co[b.cp[i]] + b.co[i]) % 3;
      }
      for (let i = 0; i < 12; i++) {
        nep[i] = ep[b.ep[i]];
        neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2;
      }
      cp = ncp;
      co = nco;
      ep = nep;
      eo = neo;
      const m = f * 3 + p;
      for (let i = 0; i < 8; i++) {
        CP18[m * 8 + i] = cp[i];
        CO18[m * 8 + i] = co[i];
      }
      for (let i = 0; i < 12; i++) {
        EP18[m * 12 + i] = ep[i];
        EO18[m * 12 + i] = eo[i];
      }
    }
  }
}

// ---------------------------------------------------------------- coordinate move tables
const TWIST_MOVE = new Int16Array(2187 * 18);
const FLIP_MOVE = new Int16Array(2048 * 18);
const SLICE_MOVE = new Int16Array(495 * 18);
// The 10 moves of G1 (U, U2, U', D, D2, D', R2, L2, F2, B2) as move numbers.
const G1_MOVE = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const G1_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const CP_MOVE2 = new Int32Array(40320 * 10);
const EP_MOVE2 = new Int32Array(40320 * 10);
const SP_MOVE2 = new Int8Array(24 * 10);

function buildCoordMoves() {
  {
    const co = new Array(8);
    for (let t = 0; t < 2187; t++) {
      let x = t;
      let s = 0;
      for (let i = 0; i < 7; i++) {
        co[i] = x % 3;
        s += co[i];
        x = (x / 3) | 0;
      }
      co[7] = (3 - (s % 3)) % 3;
      for (let m = 0; m < 18; m++) {
        let nt = 0;
        let mul = 1;
        for (let i = 0; i < 7; i++) {
          nt += ((co[CP18[m * 8 + i]] + CO18[m * 8 + i]) % 3) * mul;
          mul *= 3;
        }
        TWIST_MOVE[t * 18 + m] = nt;
      }
    }
  }
  {
    const eo = new Array(12);
    for (let f = 0; f < 2048; f++) {
      let s = 0;
      for (let i = 0; i < 11; i++) {
        eo[i] = (f >> i) & 1;
        s += eo[i];
      }
      eo[11] = s % 2;
      for (let m = 0; m < 18; m++) {
        let nf = 0;
        for (let i = 0; i < 11; i++) {
          if ((eo[EP18[m * 12 + i]] + EO18[m * 12 + i]) % 2 === 1) nf |= 1 << i;
        }
        FLIP_MOVE[f * 18 + m] = nf;
      }
    }
  }
  {
    const is = new Array(12);
    const nis = new Array(12);
    for (let s = 0; s < 495; s++) {
      for (let i = 0; i < 12; i++) is[i] = false;
      sliceDecode(s, is);
      for (let m = 0; m < 18; m++) {
        const o = m * 12;
        for (let i = 0; i < 12; i++) nis[i] = is[EP18[o + i]];
        SLICE_MOVE[s * 18 + m] = sliceEncode(nis);
      }
    }
  }
  {
    const cp = new Array(8);
    const ncp = new Array(8);
    for (let c = 0; c < 40320; c++) {
      permFromIndex(c, 8, cp);
      for (let k = 0; k < 10; k++) {
        const o = G1_MOVE[k] * 8;
        for (let i = 0; i < 8; i++) ncp[i] = cp[CP18[o + i]];
        CP_MOVE2[c * 10 + k] = permIndex(ncp, 8);
      }
    }
  }
  {
    const ep = new Array(8);
    const nep = new Array(8);
    for (let e = 0; e < 40320; e++) {
      permFromIndex(e, 8, ep);
      for (let k = 0; k < 10; k++) {
        const o = G1_MOVE[k] * 12;
        for (let i = 0; i < 8; i++) nep[i] = ep[EP18[o + i]];
        EP_MOVE2[e * 10 + k] = permIndex(nep, 8);
      }
    }
  }
  {
    const sp = new Array(4);
    const nsp = new Array(4);
    for (let s = 0; s < 24; s++) {
      permFromIndex(s, 4, sp);
      for (let k = 0; k < 10; k++) {
        const o = G1_MOVE[k] * 12;
        for (let i = 0; i < 4; i++) nsp[i] = sp[EP18[o + 8 + i] - 8];
        SP_MOVE2[s * 10 + k] = permIndex(nsp, 4);
      }
    }
  }
}

// ---------------------------------------------------------------- pruning tables (BFS)
const QUEUE = new Int32Array(2187 * 2048);
let FLIP_SLICE_PRUN;
let TWIST_SLICE_PRUN;
let TWIST_FLIP_PRUN;
let CP_SLICE_PRUN;
let EP_SLICE_PRUN;

function buildPrune(moveA, moveB, sizeA, sizeB, nMoves) {
  const total = sizeA * sizeB;
  const prun = new Int8Array(total);
  prun.fill(-1);
  prun[0] = 0;
  QUEUE[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = QUEUE[head++];
    const a = (s / sizeB) | 0;
    const b = s - a * sizeB;
    const d = prun[s];
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (prun[ns] === -1) {
        prun[ns] = d + 1;
        QUEUE[tail++] = ns;
      }
    }
  }
  return prun;
}

function buildTables() {
  buildMove18();
  buildCoordMoves();
  FLIP_SLICE_PRUN = buildPrune(FLIP_MOVE, SLICE_MOVE, 2048, 495, 18);
  TWIST_SLICE_PRUN = buildPrune(TWIST_MOVE, SLICE_MOVE, 2187, 495, 18);
  TWIST_FLIP_PRUN = buildPrune(TWIST_MOVE, FLIP_MOVE, 2187, 2048, 18);
  CP_SLICE_PRUN = buildPrune(CP_MOVE2, SP_MOVE2, 40320, 24, 10);
  EP_SLICE_PRUN = buildPrune(EP_MOVE2, SP_MOVE2, 40320, 24, 10);
}

// ---------------------------------------------------------------- facelet parsing
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Array(8).fill(false);
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2) {
        j = k;
        break;
      }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) {
        j = k;
        o = 0;
        break;
      }
      if (ec[0] === b && ec[1] === a) {
        j = k;
        o = 1;
        break;
      }
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    ep[i] = j;
    eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (toFacelets(c) !== s) return null;
  return c;
}

function isSolvedCube(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function twistOf(co) {
  let t = 0;
  let mul = 1;
  for (let i = 0; i < 7; i++) {
    t += co[i] * mul;
    mul *= 3;
  }
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) if (eo[i] === 1) f |= 1 << i;
  return f;
}
function sliceOf(ep) {
  const is = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) is[i] = true;
  return sliceEncode(is);
}

// ---------------------------------------------------------------- search state
const OPP = [3, 4, 5, 0, 1, 2];
const TOTAL_NODES = 28000000;
const RESERVE_NODES = 1000000;
const CALL_LIMIT = 100000;

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let callNodes = 0;
let callAborted = false;
let fallbackMode = false;
let bestLen = 99;
let bestMoves = null;
let curD1 = 0;
let initCp = null;
let initEp = null;
const path1 = new Int8Array(16);
const path2 = new Int8Array(24);
// Per-depth child lists for heuristic move ordering (phase 1 depth <= 13).
const P1_M = new Int8Array(14 * 18);
const P1_T = new Int16Array(14 * 18);
const P1_F = new Int16Array(14 * 18);
const P1_S = new Int16Array(14 * 18);
const P1_H = new Int8Array(14 * 18);
// Per-depth child lists for phase 2 (depth <= 18).
const P2_K = new Int8Array(19 * 10);
const P2_CP = new Int32Array(19 * 10);
const P2_EP = new Int32Array(19 * 10);
const P2_SP = new Int8Array(19 * 10);
const P2_H = new Int8Array(19 * 10);
const SCP = new Int8Array(8);
const SEP = new Int8Array(12);
const TMP8 = new Int8Array(8);
const TMP12 = new Int8Array(12);

function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// Phase 2: IDA* inside G1 from (cp, ep, sp), depth limit `limit` (half-turn metric).
function dfs2(depth, lim, prevFace, cp, ep, sp) {
  if (aborted || callAborted) return false;
  nodes++;
  if (nodes >= nodeLimit) {
    aborted = true;
    return false;
  }
  callNodes++;
  if (callNodes >= CALL_LIMIT) {
    callAborted = true;
    return false;
  }
  if (cp === 0 && ep === 0 && sp === 0) {
    const total = curD1 + depth;
    if (total < bestLen) {
      bestLen = total;
      const mv = new Array(total);
      for (let i = 0; i < curD1; i++) mv[i] = path1[i];
      for (let i = 0; i < depth; i++) mv[curD1 + i] = path2[i];
      bestMoves = mv;
    }
    return true;
  }
  if (depth === lim) return false;
  const h = Math.max(CP_SLICE_PRUN[cp * 24 + sp], EP_SLICE_PRUN[ep * 24 + sp]);
  if (depth + h > lim) return false;
  // Children that can still reach the goal, most promising (lowest h) first.
  const base = depth * 10;
  let nc = 0;
  for (let k = 0; k < 10; k++) {
    const face = G1_FACE[k];
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
    const ncp = CP_MOVE2[cp * 10 + k];
    const nep = EP_MOVE2[ep * 10 + k];
    const nsp = SP_MOVE2[sp * 10 + k];
    const nh = Math.max(CP_SLICE_PRUN[ncp * 24 + nsp], EP_SLICE_PRUN[nep * 24 + nsp]);
    if (depth + 1 + nh > lim) continue;
    let j = nc;
    while (j > 0 && P2_H[base + j - 1] > nh) {
      P2_K[base + j] = P2_K[base + j - 1];
      P2_CP[base + j] = P2_CP[base + j - 1];
      P2_EP[base + j] = P2_EP[base + j - 1];
      P2_SP[base + j] = P2_SP[base + j - 1];
      P2_H[base + j] = P2_H[base + j - 1];
      j--;
    }
    P2_K[base + j] = k;
    P2_CP[base + j] = ncp;
    P2_EP[base + j] = nep;
    P2_SP[base + j] = nsp;
    P2_H[base + j] = nh;
    nc++;
  }
  for (let i = 0; i < nc; i++) {
    path2[depth] = G1_MOVE[P2_K[base + i]];
    if (dfs2(depth + 1, lim, G1_FACE[P2_K[base + i]], P2_CP[base + i], P2_EP[base + i], P2_SP[base + i])) return true;
    if (aborted || callAborted) return false;
  }
  return false;
}

// Try to complete a phase-1 path of length d1 (in path1) with a phase-2 solution.
function tryPhase2(d1) {
  for (let i = 0; i < 8; i++) SCP[i] = initCp[i];
  for (let i = 0; i < 12; i++) SEP[i] = initEp[i];
  for (let d = 0; d < d1; d++) {
    const m = path1[d];
    const o = m * 8;
    for (let i = 0; i < 8; i++) TMP8[i] = SCP[CP18[o + i]];
    for (let i = 0; i < 8; i++) SCP[i] = TMP8[i];
    const q = m * 12;
    for (let i = 0; i < 12; i++) TMP12[i] = SEP[EP18[q + i]];
    for (let i = 0; i < 12; i++) SEP[i] = TMP12[i];
  }
  const cp = permIndex(SCP, 8);
  const ep = permIndex(SEP, 8);
  const sp = permIndex4(SEP);
  const h = Math.max(CP_SLICE_PRUN[cp * 24 + sp], EP_SLICE_PRUN[ep * 24 + sp]);
  const limit = fallbackMode ? 18 : bestLen === 99 ? Math.min(22 - d1, 18) : bestLen - d1 - 1;
  if (h > limit) return;
  curD1 = d1;
  callNodes = 0;
  callAborted = false;
  for (let lim = h; lim <= limit; lim++) {
    if (dfs2(0, lim, -1, cp, ep, sp)) return;
    if (callAborted || aborted) return;
  }
}

// Slice permutation index (values SEP[8..11] less 8) of the current scratch cube.
function permIndex4(sep) {
  const v0 = sep[8] - 8;
  const v1 = sep[9] - 8;
  const v2 = sep[10] - 8;
  const v3 = sep[11] - 8;
  let idx = 0;
  const vs = [v0, v1, v2, v3];
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (vs[j] < vs[i]) c++;
    idx += c * FACT[3 - i];
  }
  return idx;
}

// Phase 1: depth-first search for G1 states at exactly `targetD` moves.
function phase1(depth, maxD, targetD, prevFace, twist, flip, slice) {
  if (aborted) return;
  nodes++;
  if (nodes >= nodeLimit) {
    aborted = true;
    return;
  }
  if (twist === 0 && flip === 0 && slice === 0) {
    if (depth === targetD) tryPhase2(depth);
    if (depth >= maxD) return;
  } else if (depth >= maxD) {
    return;
  }
  if (depth + 1 >= bestLen) return;
  // Children that can still reach G1 in time, most promising (lowest h) first.
  const base = depth * 18;
  let nc = 0;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
    const nt = TWIST_MOVE[twist * 18 + m];
    const nf = FLIP_MOVE[flip * 18 + m];
    const ns = SLICE_MOVE[slice * 18 + m];
    const h = Math.max(FLIP_SLICE_PRUN[nf * 495 + ns], TWIST_SLICE_PRUN[nt * 495 + ns], TWIST_FLIP_PRUN[nt * 2048 + nf]);
    if (depth + 1 + h > maxD) continue;
    let j = nc;
    while (j > 0 && P1_H[base + j - 1] > h) {
      P1_M[base + j] = P1_M[base + j - 1];
      P1_T[base + j] = P1_T[base + j - 1];
      P1_F[base + j] = P1_F[base + j - 1];
      P1_S[base + j] = P1_S[base + j - 1];
      P1_H[base + j] = P1_H[base + j - 1];
      j--;
    }
    P1_M[base + j] = m;
    P1_T[base + j] = nt;
    P1_F[base + j] = nf;
    P1_S[base + j] = ns;
    P1_H[base + j] = h;
    nc++;
  }
  for (let i = 0; i < nc; i++) {
    const m = P1_M[base + i];
    path1[depth] = m;
    phase1(depth + 1, maxD, targetD, (m / 3) | 0, P1_T[base + i], P1_F[base + i], P1_S[base + i]);
    if (aborted) return;
  }
}

function solveCube(c) {
  if (isSolvedCube(c)) return [];
  initCp = c.cp;
  initEp = c.ep;
  bestLen = 99;
  bestMoves = null;
  const twist = twistOf(c.co);
  const flip = flipOf(c.eo);
  const slice = sliceOf(c.ep);
  const h1 = Math.max(FLIP_SLICE_PRUN[flip * 495 + slice], TWIST_SLICE_PRUN[twist * 495 + slice], TWIST_FLIP_PRUN[twist * 2048 + flip]);
  for (let D = h1; D <= 12; D++) {
    phase1(0, D, D, -1, twist, flip, slice);
    if (aborted) break;
    if (bestLen <= 17) break;
  }
  return bestMoves;
}

// Improve a cube found by the main pass with a phase-1 depth-13 search.
// Keeps the incumbent best (bestLen/bestMoves are restored, not reset).
function improve13(rec) {
  const c = rec.c;
  initCp = c.cp;
  initEp = c.ep;
  bestLen = rec.len;
  bestMoves = rec.moves;
  const twist = twistOf(c.co);
  const flip = flipOf(c.eo);
  const slice = sliceOf(c.ep);
  phase1(0, 13, 13, -1, twist, flip, slice);
  return { moves: bestMoves, len: bestLen };
}

// ---------------------------------------------------------------- driver
function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I)
    .filter((x) => /^i[0-9]{3}$/.test(x))
    .sort();
  let remaining = TOTAL_NODES - RESERVE_NODES;
  let reserveLeft = RESERVE_NODES;
  const results = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const startNodes = nodes;
    const alloc = Math.floor(remaining / (ids.length - i));
    nodeLimit = nodes + alloc;
    aborted = false;
    fallbackMode = false;
    const c = parseCube(facelets);
    let moves = c === null ? null : solveCube(c);
    if (moves === null && reserveLeft > 0 && c !== null) {
      const fb = Math.min(reserveLeft, 500000);
      const fbStart = nodes;
      nodeLimit = nodes + fb;
      aborted = false;
      fallbackMode = true;
      moves = solveCube(c);
      reserveLeft -= nodes - fbStart;
      fallbackMode = false;
    }
    remaining -= nodes - startNodes;
    results.push({ id, c, moves, len: moves === null ? 99 : moves.length });
  }
  // Second pass: phase-1 depth 13 for the worst cubes, with the leftover budget.
  // Worst first (longest solution, then lowest id); slices share what is left.
  const worst = results
    .filter((r) => r.moves !== null && r.len >= 19)
    .sort((a, b) => b.len - a.len || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let remaining2 = TOTAL_NODES - RESERVE_NODES - nodes;
  for (let i = 0; i < worst.length; i++) {
    if (remaining2 <= 0) break;
    const before = nodes;
    const slice = Math.floor(remaining2 / (worst.length - i));
    nodeLimit = nodes + slice;
    aborted = false;
    fallbackMode = false;
    const r = improve13(worst[i]);
    worst[i].moves = r.moves;
    worst[i].len = r.len;
    remaining2 -= nodes - before;
  }
  for (const r of results) {
    mkdirSync(join(O, r.id), { recursive: true });
    writeFileSync(join(O, r.id, 'solution.txt'), r.moves !== null && r.moves.length > 0 ? r.moves.map(moveName).join(' ') + '\n' : '\n');
  }
}

main();
