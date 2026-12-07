// Rubik's Cube solver — an original implementation of Kociemba's two-phase
// algorithm, written from scratch for make.fun's rubiks-cube-solver-01-run-20261206.
// One run answers a whole set of 10 cubes in /input/<id>/cube.txt, writing
// /output/<id>/solution.txt for each. Deterministic: every budget is a node
// count, never the wall clock, so two executions write the same bytes.
//
// Method: phase 1 drives the cube into the subgroup G1 (all corners and edges
// oriented, middle-slice edges in the middle slice) with an IDA* search over
// the twist / flip / slice coordinates; phase 2 then solves inside G1 with an
// optimal IDA* over corner permutation / UD-edge permutation / slice
// permutation. Phase-1 solutions are enumerated (not just the first one) and
// phase 2 is run for each, keeping the shortest total. The whole search is
// repeated for the three choices of the UD axis and for the inverse cube,
// which often finds a shorter total. Pruning tables are built at start-up by
// breadth-first search, so the repository stays small.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Cube model: cubie form. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11). Faces U R F D L B.
// A move is face*3 + power, power 0 = quarter turn, 1 = half, 2 = counter.
// ---------------------------------------------------------------------------
const FACE = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++)
  MOVE_NAMES.push(FACE[f] + (p === 0 ? '' : p === 1 ? '2' : "'"));
const INV_MOVE = new Int8Array(18);
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++)
  INV_MOVE[f * 3 + p] = f * 3 + (2 - p); // quarter<->inverse-quarter, half stays half

// The six clockwise face turns, as cubie permutations and orientation deltas.
// Convention: newCubie[to] = oldCubie[table[to]], orientation adds table's
// delta at the destination. This is the cube's geometry (Kociemba's model).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

// The 18 moves as full cubie transforms, composed from the six face turns.
const MCP = []; const MCO = []; const MEP = []; const MEO = [];
for (let m = 0; m < 18; m++) {
  const f = (m / 3) | 0, p = m % 3;
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k <= p; k++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[BASIC_CP[f][i]]; nco[i] = (co[BASIC_CP[f][i]] + BASIC_CO[f][i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[BASIC_EP[f][i]]; neo[i] = (eo[BASIC_EP[f][i]] + BASIC_EO[f][i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  MCP.push(cp); MCO.push(co); MEP.push(ep); MEO.push(eo);
}

function newCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
// A cube state, mutated in place by applyMove / unapplied by the inverse.
// applyMove writes through scratch buffers so the hot search loop allocates
// nothing.
const TCP = new Array(8), TCO = new Array(8), TEP = new Array(12), TEO = new Array(12);
function applyMove(c, m) {
  const cp = MCP[m], co = MCO[m], ep = MEP[m], eo = MEO[m];
  const ocp = c.cp, oco = c.co, oep = c.ep, oeo = c.eo;
  for (let i = 0; i < 8; i++) { TCP[i] = ocp[cp[i]]; TCO[i] = (oco[cp[i]] + co[i]) % 3; }
  for (let i = 0; i < 12; i++) { TEP[i] = oep[ep[i]]; TEO[i] = (oeo[ep[i]] + eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { ocp[i] = TCP[i]; oco[i] = TCO[i]; }
  for (let i = 0; i < 12; i++) { oep[i] = TEP[i]; oeo[i] = TEO[i]; }
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet parsing. Facelet order U,R,F,D,L,B, nine each, row by row.
// Corner facelet positions (U9 R1 F3 etc.) and edge positions, per Kociemba.
function faceletIndex(face, n) { return 9 * FACE.indexOf(face) + n - 1; }
const CORNER_FACELET = [
  [faceletIndex('U', 9), faceletIndex('R', 1), faceletIndex('F', 3)],
  [faceletIndex('U', 7), faceletIndex('F', 1), faceletIndex('L', 3)],
  [faceletIndex('U', 1), faceletIndex('L', 1), faceletIndex('B', 3)],
  [faceletIndex('U', 3), faceletIndex('B', 1), faceletIndex('R', 3)],
  [faceletIndex('D', 3), faceletIndex('F', 9), faceletIndex('R', 7)],
  [faceletIndex('D', 1), faceletIndex('L', 9), faceletIndex('F', 7)],
  [faceletIndex('D', 7), faceletIndex('B', 9), faceletIndex('L', 7)],
  [faceletIndex('D', 9), faceletIndex('R', 9), faceletIndex('B', 7)],
];
const EDGE_FACELET = [
  [faceletIndex('U', 6), faceletIndex('R', 2)],
  [faceletIndex('U', 8), faceletIndex('F', 2)],
  [faceletIndex('U', 4), faceletIndex('L', 2)],
  [faceletIndex('U', 2), faceletIndex('B', 2)],
  [faceletIndex('D', 6), faceletIndex('R', 8)],
  [faceletIndex('D', 2), faceletIndex('F', 8)],
  [faceletIndex('D', 4), faceletIndex('L', 8)],
  [faceletIndex('D', 8), faceletIndex('B', 8)],
  [faceletIndex('F', 6), faceletIndex('R', 4)],
  [faceletIndex('F', 4), faceletIndex('L', 6)],
  [faceletIndex('B', 6), faceletIndex('L', 4)],
  [faceletIndex('B', 4), faceletIndex('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function parseFacelets(s) {
  const c = newCube();
  for (let i = 0; i < 8; i++) {
    const cols = [s[CORNER_FACELET[i][0]], s[CORNER_FACELET[i][1]], s[CORNER_FACELET[i][2]]];
    const piece = CORNER_COLOR.findIndex((cc) => cols.every((col) => cc.includes(col)));
    if (piece < 0) return null;
    c.cp[i] = piece;
    // Slot 0 of every corner position is its U/D facelet, and slot 0 of
    // every corner colour string is its U/D colour: the twist is read off
    // which home colour sits at slot 0 (inverse of toFacelets).
    c.co[i] = (3 - CORNER_COLOR[piece].indexOf(cols[0])) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const cols = [s[EDGE_FACELET[i][0]], s[EDGE_FACELET[i][1]]];
    const piece = EDGE_COLOR.findIndex((ec) => cols.every((col) => ec.includes(col)));
    if (piece < 0) return null;
    c.ep[i] = piece;
    c.eo[i] = (2 - EDGE_COLOR[piece].indexOf(cols[0])) % 2;
  }
  return c;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates and pruning tables (all built at start-up by breadth-first
// search, so the repository ships no lookup tables).
//   twist  corner orientation, 0..2186 (base-3 of co[0..6])
//   flip   edge orientation,   0..2047 (base-2 of eo[0..10])
//   slice  positions of the 4 middle-slice edges among 12, 0..494
//   cperm  corner permutation, 0..40319 (factorial number system)
//   eperm  permutation of the 8 UD edges, 0..40319
//   sperm  permutation of the 4 middle-slice edges, 0..23
// Phase 1 prunes on twist/flip/slice; phase 2 on cperm/eperm/sperm.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};
function twistOf(c) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function sliceOf(c) {
  // Combination index (colex) of the 4 middle-slice edges (8..11) among 12.
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  let idx = 0;
  for (let j = 0; j < 4; j++) idx += Cnk(pos[j], j + 1);
  return idx;
}
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function cpermOf(c) { return permIndex(c.cp, 8); }
function epermOf(c) { return permIndex(c.ep.slice(0, 8), 8); }
function spermOf(c) { return permIndex(c.ep.slice(8, 12).map((e) => e - 8), 4); }

// Decoders (inverse of the encoders above), used to build move tables.
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function sliceToEp(s) {
  // Unrank the colex combination: positions of the 4 middle edges.
  const pos = [];
  let rest = s, k = 4;
  for (let n = 11; n >= 0 && k > 0; n--) {
    if (rest >= Cnk(n, k)) { pos.push(n); rest -= Cnk(n, k); k--; }
  }
  pos.reverse();
  const ep = new Array(12).fill(-1);
  let u = 0;
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) ep[i] = u++;
  for (let j = 0; j < 4; j++) ep[pos[j]] = 8 + j;
  return ep;
}
function permToArray(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    p[i] = avail.splice(q, 1)[0];
    idx -= q * f;
  }
  return p;
}

// Move tables: coord' = table[coord * 18 + move]. Built by decoding the
// coordinate into a representative cubie, applying the move, re-encoding.
// Phase-2 coordinates (corner / UD-edge / slice permutations) are only
// defined under phase-2 moves, so their tables are built from those moves
// alone; the other entries are never queried.
function buildCoordMove(size, decode, encode, moves) {
  const tab = new Int32Array(size * 18);
  const c = newCube();
  for (let i = 0; i < size; i++) {
    decode(c, i);
    for (const m of moves) {
      const saved = { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
      applyMove(c, m);
      tab[i * 18 + m] = encode(c);
      c.cp = saved.cp; c.co = saved.co; c.ep = saved.ep; c.eo = saved.eo;
    }
  }
  return tab;
}
const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

const TWIST_MOVE = buildCoordMove(2187, (c, i) => { c.co = twistToCo(i); }, twistOf, ALL_MOVES);
const FLIP_MOVE = buildCoordMove(2048, (c, i) => { c.eo = flipToEo(i); }, flipOf, ALL_MOVES);
const SLICE_MOVE = buildCoordMove(495, (c, i) => { c.ep = sliceToEp(i); }, sliceOf, ALL_MOVES);
const CPERM_MOVE = buildCoordMove(40320, (c, i) => { c.cp = permToArray(i, 8); }, cpermOf, P2_MOVES);
const EPERM_MOVE = buildCoordMove(40320, (c, i) => {
  const p = permToArray(i, 8);
  c.ep = [...p, 8, 9, 10, 11];
}, epermOf, P2_MOVES);
const SPERM_MOVE = buildCoordMove(24, (c, i) => {
  const p = permToArray(i, 4);
  c.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...p.map((e) => e + 8)];
}, spermOf, P2_MOVES);

// Breadth-first pruning table: distance from `start` under the given moves.
function buildPruning(size, moveTab, moves, start) {
  const prun = new Int8Array(size).fill(-1);
  prun[start] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 1;
  queue[0] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s];
    for (const m of moves) {
      const t = moveTab[s * 18 + m];
      if (prun[t] < 0) { prun[t] = d + 1; queue[tail++] = t; }
    }
  }
  return prun;
}
// The solved cube's slice index: the four middle-slice edges sit at
// positions 8..11, which this encoding numbers 494 (not 0).
const SLICE_HOME = sliceOf(newCube());
const TWIST_PRUN = buildPruning(2187, TWIST_MOVE, ALL_MOVES, 0);
const FLIP_PRUN = buildPruning(2048, FLIP_MOVE, ALL_MOVES, 0);
const SLICE_PRUN = buildPruning(495, SLICE_MOVE, ALL_MOVES, SLICE_HOME);
const CPERM_PRUN = buildPruning(40320, CPERM_MOVE, P2_MOVES, 0);
const EPERM_PRUN = buildPruning(40320, EPERM_MOVE, P2_MOVES, 0);
const SPERM_PRUN = buildPruning(24, SPERM_MOVE, P2_MOVES, 0);

// ---------------------------------------------------------------------------
// Search. The search tracks coordinates only (table lookups, no cube
// arithmetic in the hot loop): phase 1 tracks twist/flip/slice, phase 2
// tracks corner/edge/slice permutations. When a G1 state is reached, its
// phase-2 coordinates are recovered by replaying the phase-1 path from the
// variant's start cube into the replay cube RC. All budgets are node counts.
// ---------------------------------------------------------------------------
const RC = newCube(); // replay cube, used only outside the hot loops
let curVariant = null; // the variant cube currently being solved
const path = new Int8Array(64);
let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let bestLen = 30;
let bestMoves = null;
let phase2Calls = 0;
let p2n = 0; // phase-2 nodes used in the current variant
let p2Budget = 0; // per-variant phase-2 node budget
let p2CallStart = 0; // p2n at the start of the current phase-2 call
let phase2NodeLimit = 1000000; // per-call phase-2 node cap
let phase2Aborted = false;
let foundD2 = 0;
let phase1Target = 0; // current iterative-deepening depth for phase 1
const G1_CAP = 100; // max collected G1 states per variant
const PHASE1_BUDGET = 1000000; // per-variant phase-1 node budget
const PHASE2_BUDGET = 3000000; // per-variant phase-2 node budget
// Allocation-free scratch for move ordering: one 18-slot row per search
// depth, each entry packs (child h1)*32 + move index.
const CAND = new Int32Array(64 * 18);
let g1States = []; // collected {d1, h2, cp, ep, sp, moves}
let g1Keys = new Set();

// Phase 2: optimal IDA* inside G1 — a bounded depth-first search called
// with increasing limits, so the first solution found at a limit is the
// shortest completion for this state. Coordinates only; the move list is
// written into path[d1..d1+depth).
function dfs2(depth, limit, cp, ep, sp, prevFace, d1) {
  p2n++;
  if (p2n - p2CallStart > phase2NodeLimit || p2n > p2Budget) { phase2Aborted = true; return false; }
  const h = Math.max(CPERM_PRUN[cp], EPERM_PRUN[ep], SPERM_PRUN[sp]);
  if (depth + h > limit) return false;
  if (h === 0) { foundD2 = depth; return true; }
  for (const m of P2_MOVES) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    path[d1 + depth] = m;
    if (dfs2(depth + 1, limit, CPERM_MOVE[cp * 18 + m], EPERM_MOVE[ep * 18 + m], SPERM_MOVE[sp * 18 + m], f, d1)) return true;
    if (phase2Aborted) return false;
  }
  return false;
}

// Phase-2 attempt for one collected G1 state. path[0..d1) must hold the
// state's phase-1 moves; cp/ep/sp are its coordinates.
function tryPhase2State(st) {
  const d1 = st.d1;
  if (d1 + st.h2 >= bestLen) return;
  phase2Calls++;
  p2CallStart = p2n;
  phase2Aborted = false;
  const p2n0 = p2n;
  let solved = false;
  for (let l2 = st.h2; l2 < bestLen - d1 && !phase2Aborted; l2++) {
    foundD2 = -1;
    if (dfs2(0, l2, st.cp, st.ep, st.sp, -1, d1)) { solved = true; break; }
  }
  if (process.env.RUBIKS_DEBUG) console.error(`  G1 d1=${d1} h2=${st.h2} solved=${solved} d2=${foundD2} p2nodes=${p2n - p2n0} aborted=${phase2Aborted}`);
  if (solved) {
    const total = d1 + foundD2;
    if (total < bestLen) {
      bestLen = total;
      bestMoves = Array.from(path.slice(0, total));
    }
  }
}

// Phase 1: enumerate G1 states at depths up to phase1Target, collecting them
// (with their phase-2 lower bound and coordinates) instead of solving inline.
// A state reached at any depth <= target is collected; the dedup key keeps
// the shortest path to each state.
function dfs1(depth, maxDepth, prevFace, twist, flip, slice) {
  nodes++;
  if (nodes > nodeLimit || g1States.length >= G1_CAP) { aborted = true; return; }
  if (twist === 0 && flip === 0 && slice === SLICE_HOME && depth <= phase1Target) {
    RC.cp = curVariant.cp.slice(); RC.co = curVariant.co.slice();
    RC.ep = curVariant.ep.slice(); RC.eo = curVariant.eo.slice();
    for (let i = 0; i < depth; i++) applyMove(RC, path[i]);
    const cp = cpermOf(RC), ep = epermOf(RC), sp = spermOf(RC);
    const key = (cp * 40320 + ep) * 24 + sp;
    if (!g1Keys.has(key)) {
      g1Keys.add(key);
      const h2 = Math.max(CPERM_PRUN[cp], EPERM_PRUN[ep], SPERM_PRUN[sp]);
      if (depth + h2 < 30) g1States.push({ d1: depth, h2, cp, ep, sp, moves: Array.from(path.slice(0, depth)) });
    }
  }
  if (depth === maxDepth) return;
  const h1 = Math.max(TWIST_PRUN[twist], FLIP_PRUN[flip], SLICE_PRUN[slice]);
  if (depth + h1 > maxDepth) return;
  // Order the child moves by their phase-1 lower bound (ascending): the
  // search dives toward G1 states instead of wandering the tree in a fixed
  // order. Packed as h*32+m in the per-depth scratch row; insertion sort is
  // stable, so ties keep the fixed move order and the traversal stays
  // deterministic. No allocation in the hot loop.
  const base = depth * 18;
  let n = 0;
  for (const m of ALL_MOVES) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    const ch = Math.max(
      TWIST_PRUN[TWIST_MOVE[twist * 18 + m]],
      FLIP_PRUN[FLIP_MOVE[flip * 18 + m]],
      SLICE_PRUN[SLICE_MOVE[slice * 18 + m]],
    );
    if (depth + 1 + ch > maxDepth) continue;
    CAND[base + n++] = ch * 32 + m;
  }
  for (let i = 1; i < n; i++) {
    const v = CAND[base + i];
    let j = i - 1;
    while (j >= 0 && CAND[base + j] > v) { CAND[base + j + 1] = CAND[base + j]; j--; }
    CAND[base + j + 1] = v;
  }
  for (let i = 0; i < n; i++) {
    const m = CAND[base + i] % 32;
    const f = (m / 3) | 0;
    path[depth] = m;
    dfs1(depth + 1, maxDepth, f, TWIST_MOVE[twist * 18 + m], FLIP_MOVE[flip * 18 + m], SLICE_MOVE[slice * 18 + m]);
    if (aborted) return;
  }
}

// Merge consecutive same-face moves (quarter-turn units add mod 4).
function cleanup(moves) {
  let changed = true;
  let cur = moves.slice();
  while (changed) {
    changed = false;
    const out = [];
    for (const m of cur) {
      const last = out[out.length - 1];
      if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
        const face = (m / 3) | 0;
        const sum = ((last % 3) + 1 + (m % 3) + 1) % 4;
        out.pop();
        if (sum === 1) out.push(face * 3 + 0);
        else if (sum === 2) out.push(face * 3 + 1);
        else if (sum === 3) out.push(face * 3 + 2);
        changed = true;
      } else out.push(m);
    }
    cur = out;
  }
  return cur;
}

function invertCube(c) {
  const r = newCube();
  for (let i = 0; i < 8; i++) { r.cp[c.cp[i]] = i; r.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { r.ep[c.ep[i]] = i; r.eo[c.ep[i]] = c.eo[i]; }
  return r;
}

// Face relabellings that are whole-cube rotations, giving the three choices
// of UD axis. sigma maps an old face letter to the new one.
const ROT_SIGMA = [
  { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' },
  { U: 'R', R: 'D', F: 'F', D: 'L', L: 'U', B: 'B' }, // UD axis = old R/L
  { U: 'F', R: 'R', F: 'D', D: 'B', L: 'L', B: 'U' }, // UD axis = old F/B
];
function invertSigma(sig) {
  const inv = {};
  for (const k of Object.keys(sig)) inv[sig[k]] = k;
  return inv;
}
function relabelFacelets(s, sig) {
  return s.split('').map((ch) => sig[ch]).join('');
}
function mapMovesBack(moves, sigInv) {
  return moves.map((m) => {
    const f = (m / 3) | 0, p = m % 3;
    return FACE.indexOf(sigInv[FACE[f]]) * 3 + p;
  });
}

// Solve one cube (in its own cubie form). Returns the move list.
// Per variant: collect G1 states with a phase-1 node budget, rank them by
// the optimistic total (d1 + h2), then run the optimal phase-2 completion
// on the most promising ones first, within a phase-2 node budget.
function solveOne(start) {
  let globalBest = null;
  let globalLen = 30;
  for (let rot = 0; rot < 3; rot++) {
    for (const inv of [false, true]) {
      let variant = start;
      if (rot !== 0) {
        const relabelled = parseFacelets(relabelFacelets(toFacelets(start), ROT_SIGMA[rot]));
        variant = relabelled;
      }
      if (inv) variant = invertCube(variant);
      curVariant = variant;
      const t0 = twistOf(variant), f0 = flipOf(variant), s0 = sliceOf(variant);
      const h1min = Math.max(TWIST_PRUN[t0], FLIP_PRUN[f0], SLICE_PRUN[s0]);
      g1States = []; g1Keys = new Set();
      nodes = 0; nodeLimit = PHASE1_BUDGET; aborted = false;
      bestLen = 30; bestMoves = null; phase2Calls = 0;
      // Single pass to depth 10 (no iterative deepening: re-enumerating the
      // tree at every depth wastes the node budget on fruitless shallow
      // depths). G1 states at any depth <= 10 are collected.
      phase1Target = 10;
      dfs1(0, 10, -1, t0, f0, s0);
      const p1nodes = nodes;
      g1States.sort((x, y) => (x.d1 + x.h2) - (y.d1 + y.h2) || x.h2 - y.h2);
      bestLen = globalLen; // only a state that beats the global best is worth solving
      p2n = 0; p2Budget = PHASE2_BUDGET;
      for (const st of g1States) {
        if (st.d1 + st.h2 >= bestLen) break;
        if (p2n >= p2Budget) break;
        for (let i = 0; i < st.d1; i++) path[i] = st.moves[i];
        tryPhase2State(st);
      }
      if (process.env.RUBIKS_DEBUG) console.error(`variant rot=${rot} inv=${inv} best=${bestLen} g1=${g1States.length} p1nodes=${p1nodes} p2nodes=${p2n} calls=${phase2Calls}`);
      if (bestMoves !== null) {
        let moves = cleanup(bestMoves);
        if (inv) moves = cleanup(moves.slice().reverse().map((m) => INV_MOVE[m]));
        if (rot !== 0) moves = cleanup(mapMovesBack(moves, invertSigma(ROT_SIGMA[rot])));
        if (moves.length < globalLen) { globalLen = moves.length; globalBest = moves; }
      }
      if (globalLen <= 20) return globalBest; // near-optimal; further variants rarely pay
    }
  }
  return globalBest;
}


// ---------------------------------------------------------------------------
// Main: answer every instance of the set in one run.
// ---------------------------------------------------------------------------
export { parseFacelets, toFacelets, applyMove, newCube, isSolved, invertCube,
  twistOf, flipOf, sliceOf, cpermOf, epermOf, spermOf, solveOne, cleanup,
  TWIST_PRUN, FLIP_PRUN, SLICE_PRUN, CPERM_PRUN, EPERM_PRUN, SPERM_PRUN, SLICE_HOME,
  TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CPERM_MOVE, EPERM_MOVE, SPERM_MOVE,
  MOVE_NAMES, INV_MOVE, MCP, MCO, MEP, MEO, twistToCo, flipToEo, sliceToEp, permToArray };
if (process.argv[1] === fileURLToPath(import.meta.url)) {
for (const id of readdirSync(INPUT).sort()) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = parseFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveOne(cube);
  if (moves === null) throw new Error(`no solution found for ${id}`);
  // Verify by replay before writing.
  const check = parseFacelets(facelets);
  for (const m of moves) applyMove(check, m);
  if (!isSolved(check)) throw new Error(`solution for ${id} does not solve the cube`);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
}
