// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver" bounty.
//
// Method: Kociemba's two-phase algorithm with an improvement loop. Phase 1 brings the cube into the
// subgroup <U,D,R2,L2,F2,B2> (corner/edge orientation zero, slice edges in the slice); phase 2 solves
// inside that subgroup. Instead of stopping at the first solution, the search enumerates phase-1
// solutions of increasing length and solves phase 2 optimally for each distinct endpoint, keeping the
// shortest total. All tables (move tables and BFS pruning tables) are generated at startup from the
// cube geometry, so the repository ships no lookup data. The search budget is counted in nodes, never
// in wall-clock time, so two runs on the same input produce byte-identical output.
//
// The cube model (facelet order U,R,F,D,L,B, corner/edge numbering, move notation) follows the
// competition kit's cube.mjs, itself ported from cubejs 1.3.2 (MIT). The face turns below are derived
// from 3D rotations of the facelets rather than copied tables.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// ---------- facelet geometry (3D) ----------
// Axes: +x = R, +y = U, +z = F. Facelet index = face*9 + i, i row-major as the face is seen from
// outside (U up for the side faces, F at the bottom of U's picture and at the top of D's).
function faceletGeom(face, i) {
  const r = (i / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return { p: [c - 1, 1, r - 1], n: [0, 1, 0] };        // U
    case 1: return { p: [1, 1 - r, 1 - c], n: [1, 0, 0] };        // R
    case 2: return { p: [c - 1, 1 - r, 1], n: [0, 0, 1] };        // F
    case 3: return { p: [c - 1, -1, 1 - r], n: [0, -1, 0] };      // D
    case 4: return { p: [-1, 1 - r, c - 1], n: [-1, 0, 0] };      // L
    default: return { p: [1 - c, 1 - r, -1], n: [0, 0, -1] };     // B
  }
}
// Clockwise quarter turn of a face, seen looking at that face: rotate the layer's positions and normals.
const ROT = [
  (v) => [-v[2], v[1], v[0]],   // U: about +y by -90 deg
  (v) => [v[0], v[2], -v[1]],   // R: about +x by -90 deg
  (v) => [v[1], -v[0], v[2]],   // F: about +z by -90 deg
  (v) => [v[2], v[1], -v[0]],   // D: about +y by +90 deg
  (v) => [v[0], -v[2], v[1]],   // L: about +x by +90 deg
  (v) => [-v[1], v[0], v[2]],   // B: about +z by +90 deg
];
const LAYER = [ // axis index and layer value for each face
  [1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1],
];

function buildFaceletPerms() {
  const geoms = [];
  const indexOf = new Map();
  for (let f = 0; f < 6; f++) for (let i = 0; i < 9; i++) {
    const g = faceletGeom(f, i);
    geoms.push(g);
    indexOf.set(g.p.join(',') + '|' + g.n.join(','), f * 9 + i);
  }
  const perms = [];
  for (let f = 0; f < 6; f++) {
    const [axis, val] = LAYER[f];
    const perm = new Array(54);
    for (let j = 0; j < 54; j++) {
      const g = geoms[j];
      if (g.p[axis] === val) {
        const p2 = ROT[f](g.p), n2 = ROT[f](g.n);
        perm[j] = indexOf.get(p2.join(',') + '|' + n2.join(','));
      } else perm[j] = j;
    }
    perms.push(perm);
  }
  return perms;
}

// ---------- cubie model ----------
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function identityCubie() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubie(c) { return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() }; }
// result = state * move (apply move to state)
function multiply(state, move) {
  const r = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) { const s = move.cp[i]; r.cp[i] = state.cp[s]; r.co[i] = (state.co[s] + move.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = move.ep[i]; r.ep[i] = state.ep[s]; r.eo[i] = (state.eo[s] + move.eo[i]) % 2; }
  return r;
}
function cubieFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]], b = s[CORNER_FACELET[i][(ori + 1) % 3]], d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The 18 moves as cubies: index = face*3 + power (power 0 = quarter, 1 = half, 2 = counter-quarter).
function buildMoves() {
  const perms = buildFaceletPerms();
  const basic = [];
  for (let f = 0; f < 6; f++) {
    const out = new Array(54);
    for (let j = 0; j < 54; j++) out[perms[f][j]] = SOLVED_FACELETS[j];
    basic.push(cubieFromFacelets(out.join('')));
  }
  const moves = [];
  for (let f = 0; f < 6; f++) {
    let cur = identityCubie();
    for (let p = 0; p < 3; p++) { cur = multiply(cur, basic[f]); moves.push(cur); }
  }
  return moves;
}
const MOVES = buildMoves();
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const Cnk = (n, k) => (k < 0 || k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k]));

function twistCoord(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipCoord(eo) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; }
function sliceCoord(ep) {
  const q = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) q.push(11 - i);
  q.sort((a, b) => a - b);
  return Cnk(q[0], 1) + Cnk(q[1], 2) + Cnk(q[2], 3) + Cnk(q[3], 4);
}
function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) { let c = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++; idx = idx * (p.length - i) + c; }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) { const k = (idx / FACT[n - 1 - i]) | 0; idx -= k * FACT[n - 1 - i]; p[i] = avail.splice(k, 1)[0]; }
  return p;
}
// representatives for coordinate move tables
function twistRep(t) {
  const c = identityCubie(); let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function flipRep(t) {
  const c = identityCubie(); let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = t % 2; sum += c.eo[i]; t = (t / 2) | 0; }
  c.eo[11] = sum % 2;
  return c;
}
function sliceRep(idx) {
  // unrank q1<q2<q3<q4 with idx = C(q1,1)+C(q2,2)+C(q3,3)+C(q4,4); slice positions p = 11-q
  const q = [0, 0, 0, 0];
  let rem = idx;
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (Cnk(v + 1, k) <= rem) v++;
    q[k - 1] = v; rem -= Cnk(v, k);
  }
  const pos = q.map((v) => 11 - v).sort((a, b) => a - b);
  const c = identityCubie();
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0, si = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = pos.includes(i) ? 8 + si++ : rest[ri++];
  return c;
}

// ---------- tables ----------
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2 as 18-move indices

function buildTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) { const rep = twistRep(t); for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(multiply(rep, MOVES[m]).co); }
  for (let t = 0; t < 2048; t++) { const rep = flipRep(t); for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipCoord(multiply(rep, MOVES[m]).eo); }
  for (let t = 0; t < 495; t++) { const rep = sliceRep(t); for (let m = 0; m < 18; m++) sliceMove[t * 18 + m] = sliceCoord(multiply(rep, MOVES[m]).ep); }

  const cornerPermMove = new Uint16Array(40320 * 10);
  const udEdgePermMove = new Uint16Array(40320 * 10);
  const slicePermMove = new Uint16Array(24 * 10);
  for (let idx = 0; idx < 40320; idx++) {
    const perm = indexToPerm(idx, 8);
    const repC = identityCubie(); repC.cp = perm.slice();
    const repE = identityCubie(); repE.ep = perm.concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      cornerPermMove[idx * 10 + k] = permToIndex(multiply(repC, mv).cp);
      udEdgePermMove[idx * 10 + k] = permToIndex(multiply(repE, mv).ep.slice(0, 8));
    }
  }
  for (let idx = 0; idx < 24; idx++) {
    const perm = indexToPerm(idx, 4);
    const rep = identityCubie(); rep.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm.map((v) => v + 8));
    for (let k = 0; k < 10; k++) slicePermMove[idx * 10 + k] = permToIndex(multiply(rep, MOVES[P2_MOVES[k]]).ep.slice(8).map((v) => v - 8));
  }

  // BFS pruning tables
  function bfs(sizeA, sizeB, moveA, moveB, nMoves) {
    const dist = new Uint8Array(sizeA * sizeB).fill(255);
    const queue = new Int32Array(sizeA * sizeB);
    let head = 0, tail = 0;
    dist[0] = 0; queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const a = (cur / sizeB) | 0, b = cur % sizeB;
      const d = dist[cur] + 1;
      for (let m = 0; m < nMoves; m++) {
        const nxt = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
        if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
      }
    }
    return dist;
  }
  const prunTwistSlice = bfs(2187, 495, twistMove, sliceMove, 18);
  const prunFlipSlice = bfs(2048, 495, flipMove, sliceMove, 18);
  const prunTwistFlip = bfs(2187, 2048, twistMove, flipMove, 18);
  const prunCornerSlice = bfs(40320, 24, cornerPermMove, slicePermMove, 10);
  const prunUdSlice = bfs(40320, 24, udEdgePermMove, slicePermMove, 10);
  return { twistMove, flipMove, sliceMove, cornerPermMove, udEdgePermMove, slicePermMove, prunTwistSlice, prunFlipSlice, prunTwistFlip, prunCornerSlice, prunUdSlice };
}
const T = buildTables();

// ---------- search ----------
// Work budgets (nodes), fixed so the output is deterministic.
const PHASE1_NODE_CAP = 12000000;
const PHASE2_NODE_CAP_TOTAL = 3500000;
const LEVEL_NODE_BUDGET = 12000000;  // phase-1 nodes enumerating one depth (d1 <= 12)
const STREAM_NODE_BUDGET = 3000000;  // phase-1 nodes streaming one depth (d1 >= 13)
const MEMO_CAP = 2000000;

const path1 = new Array(32);
const path2 = new Array(32);
let nodes1 = 0, nodes2 = 0, capHit = false, levelDone = false, levelNodeLimit = Infinity, phase1Exhausted = false;
let phase2Memo = new Map();

// Phase 2: IDA* from (cp, udep, sp), searching depths up to `limit` (optimal within the limit),
// with a memo of proven lower bounds shared across endpoints. Returns the move list (18-move
// indices), or null when the node cap is hit (capHit set) or no solution exists within the limit.
function solvePhase2(cp, udep, sp, cap, limit) {
  if (cp === 0 && udep === 0 && sp === 0) return [];
  const lb = Math.max(T.prunCornerSlice[cp * 24 + sp], T.prunUdSlice[udep * 24 + sp], phase2Memo.get((cp * 40320 + udep) * 24 + sp) || 0);
  capHit = false;
  for (let maxDepth = lb; maxDepth <= limit; maxDepth++) {
    if (dfs2(cp, udep, sp, 0, maxDepth, -1, cap)) return path2.slice(0, maxDepth).map((k) => P2_MOVES[k]);
    if (capHit) return null;
  }
  return null;
}
function dfs2(cp, udep, sp, depth, maxDepth, lastFace, cap) {
  if (++nodes2 > cap) { capHit = true; return false; }
  if (depth === maxDepth) return cp === 0 && udep === 0 && sp === 0;
  const rem = maxDepth - depth;
  let h = Math.max(T.prunCornerSlice[cp * 24 + sp], T.prunUdSlice[udep * 24 + sp]);
  const key = (cp * 40320 + udep) * 24 + sp;
  const mlb = phase2Memo.get(key);
  if (mlb !== undefined && mlb > h) h = mlb;
  if (h > rem) return false;
  for (let k = 0; k < 10; k++) {
    const face = (P2_MOVES[k] / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face % 3 === lastFace % 3 && face < lastFace) continue;
    path2[depth] = k;
    if (dfs2(T.cornerPermMove[cp * 10 + k], T.udEdgePermMove[udep * 10 + k], T.slicePermMove[sp * 10 + k], depth + 1, maxDepth, face, cap)) return true;
    if (capHit) return false;
  }
  if (!capHit && phase2Memo.size < MEMO_CAP) {
    const prev = phase2Memo.get(key);
    if (prev === undefined || rem + 1 > prev) phase2Memo.set(key, rem + 1);
  }
  return false;
}

// Merge adjacent same-face moves (and drop cancellations).
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0, turns = (m % 3) + 1;
    if (out.length && ((out[out.length - 1] / 3) | 0) === face) {
      const prev = out.pop();
      const total = ((prev % 3) + 1 + turns) % 4;
      if (total !== 0) out.push(face * 3 + total - 1);
    } else out.push(m);
  }
  return out;
}

function phase1H(twist, flip, slice) {
  return Math.max(T.prunTwistSlice[twist * 495 + slice], T.prunFlipSlice[flip * 495 + slice], T.prunTwistFlip[twist * 2048 + flip]);
}

// Phase-1 DFS over exactly maxDepth moves; onEndpoint() runs at each goal endpoint and
// returns true to stop the search early.
function dfs1(twist, flip, slice, depth, maxDepth, lastFace, onEndpoint) {
  if (++nodes1 > PHASE1_NODE_CAP) { phase1Exhausted = true; levelDone = true; return true; }
  if (nodes1 > levelNodeLimit) { levelDone = true; return true; }
  if (depth === maxDepth) {
    if (twist === 0 && flip === 0 && slice === 0) return onEndpoint();
    return false;
  }
  if (phase1H(twist, flip, slice) > maxDepth - depth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face % 3 === lastFace % 3 && face < lastFace) continue;
    path1[depth] = m;
    if (dfs1(T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m], depth + 1, maxDepth, face, onEndpoint)) return true;
    if (levelDone) return true;
  }
  return false;
}

function endpointOf(cubie, d1) {
  let c = cloneCubie(cubie);
  for (let i = 0; i < d1; i++) c = multiply(c, MOVES[path1[i]]);
  const cp = permToIndex(c.cp);
  const udep = permToIndex(c.ep.slice(0, 8));
  const sp = permToIndex(c.ep.slice(8).map((v) => v - 8));
  const lb2 = Math.max(T.prunCornerSlice[cp * 24 + sp], T.prunUdSlice[udep * 24 + sp]);
  return { cp, udep, sp, lb2, path: path1.slice(0, d1) };
}

function solveCube(cubie) {
  if (isSolved(cubie)) return [];
  const twist0 = twistCoord(cubie.co), flip0 = flipCoord(cubie.eo), slice0 = sliceCoord(cubie.ep);
  const lb1 = phase1H(twist0, flip0, slice0);
  nodes1 = 0; nodes2 = 0; phase1Exhausted = false;
  phase2Memo = new Map();
  const solCache = new Map();
  const capHitLimit = new Map();
  const levels = new Map();
  let best = Infinity, bestSol = null;

  function enumerateLevel(d1) {
    if (levels.has(d1)) return levels.get(d1);
    if (phase1Exhausted) { levels.set(d1, []); return []; }
    const eps = [];
    levelDone = false;
    levelNodeLimit = nodes1 + LEVEL_NODE_BUDGET;
    dfs1(twist0, flip0, slice0, 0, d1, -1, () => { eps.push(endpointOf(cubie, d1)); return false; });
    levelNodeLimit = Infinity;
    eps.sort((a, b) => a.lb2 - b.lb2);
    levels.set(d1, eps);
    return eps;
  }

  // Solve phase 2 for one endpoint within `limit`; return the simplified total or null.
  function tryEndpoint(ep, d1, limit, perEndpointCap) {
    const key = (ep.cp * 40320 + ep.udep) * 24 + ep.sp;
    let sol2 = solCache.get(key);
    if (sol2 === undefined) {
      if ((phase2Memo.get(key) || 0) > limit) return null;
      const chLimit = capHitLimit.get(key);
      if (chLimit !== undefined && limit <= chLimit + 1) return null;
      sol2 = solvePhase2(ep.cp, ep.udep, ep.sp, Math.min(nodes2 + perEndpointCap, PHASE2_NODE_CAP_TOTAL), limit);
      if (sol2) solCache.set(key, sol2);
      else { if (capHit) capHitLimit.set(key, limit); return null; }
    }
    return simplify(ep.path.concat(sol2));
  }

  // Total-length search: for increasing total T, try every phase-1 endpoint (d1 <= 12) with a
  // tight phase-2 limit. The first T that yields a solution is the two-phase optimum over the
  // enumerated depths. (limit allows +2 for boundary merging; acceptance checks the total.)
  outer:
  for (let total = lb1; total <= 30 && bestSol === null; total++) {
    for (let d1 = lb1; d1 <= Math.min(total, 12); d1++) {
      const eps = enumerateLevel(d1);
      const limit = total - d1 + 2;
      for (const ep of eps) {
        if (ep.lb2 > limit) break;
        const sol = tryEndpoint(ep, d1, limit, 250000);
        if (sol && sol.length <= total) { best = sol.length; bestSol = sol; break outer; }
        if (nodes2 >= PHASE2_NODE_CAP_TOTAL) break outer;
      }
    }
  }

  // Improvement: stream the next phase-1 depth (13) within the remaining budgets, then try
  // its endpoints in phase-2-bound order.
  if (bestSol && best > 13 && !phase1Exhausted && nodes2 < PHASE2_NODE_CAP_TOTAL) {
    const d1 = 13;
    const eps = [];
    levelDone = false;
    levelNodeLimit = nodes1 + STREAM_NODE_BUDGET;
    dfs1(twist0, flip0, slice0, 0, d1, -1, () => {
      const ep = endpointOf(cubie, d1);
      if (d1 + ep.lb2 - 2 < best) eps.push(ep);
      return eps.length >= 30000;
    });
    levelNodeLimit = Infinity;
    eps.sort((a, b) => a.lb2 - b.lb2);
    for (const ep of eps) {
      if (nodes2 >= PHASE2_NODE_CAP_TOTAL) break;
      if (d1 + ep.lb2 - 2 >= best) break;
      const sol = tryEndpoint(ep, d1, best - d1 + 1, 150000);
      if (sol && sol.length < best) { best = sol.length; bestSol = sol; }
    }
  }

  if (!bestSol) bestSol = fallbackSolve(cubie, twist0, flip0, slice0, lb1);
  return bestSol;
}

// Last resort (should not normally run): shortest phase 1, then optimal phase 2, with its own
// generous node caps, trying a few endpoints. Guarantees a solution exists to return.
function fallbackSolve(cubie, twist0, flip0, slice0, lb1) {
  const savedNodes1 = nodes1, savedNodes2 = nodes2;
  nodes1 = 0; nodes2 = 0; phase1Exhausted = false;
  phase2Memo = new Map(); levelDone = false; levelNodeLimit = Infinity;
  let result = null, tried = 0;
  for (let d1 = lb1; d1 <= 12 && !result; d1++) {
    dfs1(twist0, flip0, slice0, 0, d1, -1, () => {
      tried++;
      const ep = endpointOf(cubie, d1);
      const sol2 = solvePhase2(ep.cp, ep.udep, ep.sp, nodes2 + 1500000, 18);
      if (sol2) { result = simplify(ep.path.concat(sol2)); return true; }
      return tried >= 4;
    });
  }
  nodes1 = savedNodes1; nodes2 = savedNodes2;
  return result;
}

// ---------- main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let answer = '\n';
  try {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cubie = cubieFromFacelets(text);
    if (cubie) {
      const sol = solveCube(cubie);
      if (sol) {
        // self-check: replay the solution on our own cubie model
        let c = cloneCubie(cubie);
        for (const m of sol) c = multiply(c, MOVES[m]);
        if (isSolved(c)) answer = sol.map(moveName).join(' ') + '\n';
      }
    }
  } catch { /* leave the empty answer */ }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), answer);
}
