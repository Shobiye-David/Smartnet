import type { Topology } from '../api'
import { LANE, MED, PER, TOLL_V, VEH_W, lanesOf, plazaLen, stopOff } from './palette'
import type { Layout } from './layout'

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Traffic simulation (no React, no three.js: plain numbers, so it can be tested on its own).
//
// What each vehicle does:
//   1. Leaves the SOURCE BUILDING, drives down its driveway and onto the road (the path starts inside the building).
//   2. Follows its lane along every road of the route, taking each turn on a smooth curve.
//   3. Slows down through the toll plaza in the middle of each road.
//   4. Drives down the driveway of the DESTINATION BUILDING and disappears inside it. Then a new trip begins.
//
// How vehicles avoid each other:
//   • On a road they follow the vehicle in front and keep a gap (car following).
//   • Every junction is a shared space. A vehicle may enter it only if its way through does not cross the way of any
//     vehicle already inside, and nobody who arrived earlier is waiting for a way that crosses its own. So at a
//     crossing one vehicle goes first and the other waits at the stop line (first come, first served).
//   • A vehicle does not enter a junction if the road beyond it is blocked (no "blocking the box"), so queues
//     cannot lock up a junction.
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type V2 = { x: number; z: number }
export type VT = 'bus' | 'van' | 'truck' | 'car' | 'bike'
export const carsForLoad = (load: number) => Math.max(2, Math.min(PER, Math.round(2 + (load - 1) * 3)))

// Footprint (length along the heading, width) and top speed, in world units. Lengths match the models in assets.ts.
export const DIMS: Record<VT, { len: number; w: number; vmax: number }> = {
  car: { len: 0.78, w: VEH_W, vmax: 2.2 },
  van: { len: 0.75, w: VEH_W, vmax: 2.0 },
  truck: { len: 0.82, w: VEH_W, vmax: 1.8 },
  bus: { len: 1.15, w: VEH_W, vmax: 1.7 },
  bike: { len: 0.36, w: 0.12, vmax: 2.3 },
}

const DRIVE = 0.28           // driveway lanes sit this far right of the driveway's centre line (one each way)
const CLEAR = VEH_W + 0.12   // two paths closer than this, on the junction, are "crossing"
const ACCEL = 2.0, BRAKE = 3.0, HARD = 6.5   // units / s²: normal acceleration, planned braking, strongest braking
const STANDOFF = 0.12        // gap kept to the vehicle ahead and to a stop line
const REQUEST = 1.9          // a vehicle asks for the junction when its nose is this close to it
const A_LAT = 1.6            // how hard a vehicle is willing to corner: limits speed to sqrt(A_LAT / curvature)
const GIVE_UP = 90           // seconds stuck in traffic before a vehicle is removed (safety net, should never fire)

export type Net = {
  node: Map<number, V2>
  radius: Map<number, number>
  zoneR: Map<number, number>   // how far from the junction centre vehicles must take turns (covers road stretches that still overlap)
  away: Map<number, V2>
  link: Map<number, { id: number; a: number; b: number; lanes: number; L: number; ra: number; rb: number; pd: number }>
  byName: Map<string, number>
  crossings: Map<number, { vid: number; at: number; x: number; z: number; R: number }[]>   // link id -> where other roads cross it (no junction there)
}

export function makeNet(topo: Topology, lay: Layout): Net {
  const node = new Map([...lay.pos].map(([id, p]) => [id, { x: p.x, z: p.z }] as [number, V2]))
  const away = new Map([...lay.away].map(([id, p]) => [id, { x: p.x, z: p.z }] as [number, V2]))
  const link = new Map(topo.links.map(l => {
    const a = node.get(l.a)!, b = node.get(l.b)!
    return [l.id, { id: l.id, a: l.a, b: l.b, lanes: lanesOf(l.capacity), L: Math.hypot(b.x - a.x, b.z - a.z), ra: lay.radius.get(l.a)!, rb: lay.radius.get(l.b)!, pd: lay.plaza.get(l.id)! }] as const
  }))
  // Roads that leave a junction at a shallow angle still overlap each other beyond the pad. Vehicles take turns until
  // the roads have drawn apart (but never over more than ~45% of the shortest road, so neighbouring junctions stay separate).
  const zoneR = new Map<number, number>()
  for (const n of topo.nodes) {
    const here = topo.links.filter(l => l.a === n.id || l.b === n.id), c = node.get(n.id)!
    const ang = here.map(l => { const o = node.get(l.a === n.id ? l.b : l.a)!; return Math.atan2(o.z - c.z, o.x - c.x) }).sort((p, q) => p - q)
    let gap = Math.PI
    for (let i = 0; i < ang.length; i++) { const d = i + 1 < ang.length ? ang[i + 1] - ang[i] : ang[0] + 2 * Math.PI - ang[i]; if (ang.length > 1) gap = Math.min(gap, d) }
    const off = Math.max(0, ...here.map(l => MED + (lanesOf(l.capacity) - 0.5) * LANE))
    const need = (CLEAR + 2 * off) / (2 * Math.sin(Math.max(gap, 0.15) / 2))
    const cap = 0.6 * Math.min(Infinity, ...here.map(l => link.get(l.id)!.L))
    zoneR.set(n.id, Math.max(lay.radius.get(n.id)! + 0.4, Math.min(need, cap)))
  }
  // Roads that cross without a junction: treat each crossing point as a small junction so vehicles take turns there too.
  const crossings = new Map<number, { vid: number; at: number; x: number; z: number; R: number }[]>(topo.links.map(l => [l.id, []]))
  for (let i = 0; i < topo.links.length; i++) for (let j = i + 1; j < topo.links.length; j++) {
    const p = topo.links[i], q = topo.links[j]
    if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue
    const A = node.get(p.a)!, B = node.get(p.b)!, C = node.get(q.a)!, D = node.get(q.b)!
    const r = { x: B.x - A.x, z: B.z - A.z }, t = { x: D.x - C.x, z: D.z - C.z }, den = r.x * t.z - r.z * t.x
    if (Math.abs(den) < 1e-6) continue
    const u = ((C.x - A.x) * t.z - (C.z - A.z) * t.x) / den, w = ((C.x - A.x) * r.z - (C.z - A.z) * r.x) / den
    if (u < 0 || u > 1 || w < 0 || w > 1) continue
    const x = A.x + r.x * u, z = A.z + r.z * u, vid = 1e6 + p.id * 1000 + q.id
    const half = (id: number) => MED + lanesOf(topo.links.find(l => l.id === id)!.capacity) * LANE
    const sin = Math.max(0.3, Math.abs(den) / (Math.hypot(r.x, r.z) * Math.hypot(t.x, t.z)))
    const R = (half(p.id) + half(q.id)) / sin / 1.4 + 0.5
    crossings.get(p.id)!.push({ vid, at: u * link.get(p.id)!.L, x, z, R })
    crossings.get(q.id)!.push({ vid, at: w * link.get(q.id)!.L, x, z, R })
  }
  return { node, radius: lay.radius, zoneR, away, link, byName: new Map(topo.nodes.map(n => [n.name, n.id])), crossings }
}

// ── paths ────────────────────────────────────────────────────────────────────────────────────────────────────

// How one vehicle passes through one junction. Shared by every path that takes the same way.
export type Movement = { key: string; inKey: string; outKey: string; pts: V2[] }
export type Zone = { node: number; sIn: number; sOut: number; mv: Movement }
export type Path = {
  x: number[]; z: number[]; cum: number[]; len: number
  cap: number[]                                  // speed limit at each point (corners, toll plaza, driveway), already smoothed for braking
  zones: Zone[]                                  // the junctions on the way, in order
  barriers: { link: number; s: number }[]        // where to stop if that road is closed
  src: number
  dst: number
}

type Line = { a: V2; b: V2; off: number; key: string; d: V2; n: V2; len: number; A: V2; B: V2 }

const mkLine = (a: V2, b: V2, off: number, key: string): Line => {
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6
  const d = { x: (b.x - a.x) / len, z: (b.z - a.z) / len }
  const n = { x: -d.z, z: d.x }                  // to the vehicle's right (traffic keeps right)
  return { a, b, off, key, d, n, len, A: { x: a.x + n.x * off, z: a.z + n.z * off }, B: { x: b.x + n.x * off, z: b.z + n.z * off } }
}

export function buildPath(net: Net, movements: Map<string, Movement>, src: number, linkIds: number[], lane: number): Path | null {
  const seq = [src]
  for (const id of linkIds) {
    const l = net.link.get(id); const cur = seq[seq.length - 1]
    if (!l || (l.a !== cur && l.b !== cur)) return null
    seq.push(l.a === cur ? l.b : l.a)
  }
  const dst = seq[seq.length - 1]
  if (seq.length < 2) return null

  const nd = (id: number) => net.node.get(id)!
  const plus = (p: V2, q: V2): V2 => ({ x: p.x + q.x, z: p.z + q.z })
  const lines: Line[] = [mkLine(plus(nd(src), net.away.get(src)!), nd(src), DRIVE, 'out')]
  linkIds.forEach((id, i) => {
    const l = net.link.get(id)!, k = lane % l.lanes
    lines.push(mkLine(nd(seq[i]), nd(seq[i + 1]), MED + (k + 0.5) * LANE, `${id}:${k}`))
  })
  lines.push(mkLine(nd(dst), plus(nd(dst), net.away.get(dst)!), DRIVE, 'in'))

  // Corners: where one lane meets the next, replace the sharp angle with a curve (quadratic Bézier).
  // First find the sharp corner point C of every pair of lanes, then decide how much room each curve may use.
  type Corner = { P0: V2; P2: V2; C: V2 }
  const hits: V2[] = []
  for (let i = 0; i < lines.length - 1; i++) {
    const p = lines[i], q = lines[i + 1], J = nd(seq[i])
    const cross = p.d.x * q.d.z - p.d.z * q.d.x
    let C: V2 = { x: (p.B.x + q.A.x) / 2, z: (p.B.z + q.A.z) / 2 }
    if (Math.abs(cross) > 0.02) {
      const t = ((q.A.x - p.A.x) * q.d.z - (q.A.z - p.A.z) * q.d.x) / cross
      const hit = { x: p.A.x + p.d.x * t, z: p.A.z + p.d.z * t }
      if (Math.hypot(hit.x - J.x, hit.z - J.z) < 3) C = hit
    }
    hits.push(C)
  }
  // Straight room on lane i between its two corner points (a driveway also has its free end).
  const room = (i: number) => {
    const l = lines[i], from = i === 0 ? l.A : hits[i - 1], to = i === lines.length - 1 ? l.B : hits[i]
    return (to.x - from.x) * l.d.x + (to.z - from.z) * l.d.z
  }
  const corners: Corner[] = hits.map((C, i) => {
    const p = lines[i], q = lines[i + 1]
    const before = room(i) * (i === 0 ? 0.9 : 0.5), after = room(i + 1) * (i + 1 === lines.length - 1 ? 0.9 : 0.5)
    const t = Math.max(0.05, Math.min(0.8 * net.radius.get(seq[i])!, before, after))
    return { C, P0: { x: C.x - p.d.x * t, z: C.z - p.d.z * t }, P2: { x: C.x + q.d.x * t, z: C.z + q.d.z * t } }
  })

  // Sample the whole route into one dense polyline. `line` remembers which road a point belongs to (-1 = in a corner).
  const X: number[] = [], Z: number[] = [], LN: number[] = []
  const push = (p: V2, line: number) => {
    const n = X.length
    if (n && Math.hypot(p.x - X[n - 1], p.z - Z[n - 1]) < 1e-6) return
    X.push(p.x); Z.push(p.z); LN.push(line)
  }
  const cornerRange: [number, number][] = []
  for (let i = 0; i < lines.length; i++) {
    const from = i === 0 ? lines[0].A : corners[i - 1].P2
    const to = i === lines.length - 1 ? lines[i].B : corners[i].P0
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.2))
    for (let k = 0; k <= steps; k++) push({ x: from.x + (to.x - from.x) * (k / steps), z: from.z + (to.z - from.z) * (k / steps) }, i)
    if (i < corners.length) {
      const { P0, C, P2 } = corners[i], k0 = X.length
      for (let k = 1; k <= 14; k++) {
        const u = k / 14, w = 1 - u
        push({ x: w * w * P0.x + 2 * w * u * C.x + u * u * P2.x, z: w * w * P0.z + 2 * w * u * C.z + u * u * P2.z }, -1)
      }
      cornerRange.push([k0 - 1, X.length - 1])
    }
  }
  const cum = [0]
  for (let k = 1; k < X.length; k++) cum.push(cum[k - 1] + Math.hypot(X[k] - X[k - 1], Z[k] - Z[k - 1]))
  const len = cum[cum.length - 1]

  // Junction zones: the stretch of the route that lies on each junction pad.
  const zones: Zone[] = []
  const apexOf = corners.map((_, i) => {
    const J = nd(seq[i]), [k0, k1] = cornerRange[i]
    let best = k0
    for (let k = k0; k <= k1; k++) if (Math.hypot(X[k] - J.x, Z[k] - J.z) < Math.hypot(X[best] - J.x, Z[best] - J.z)) best = k
    return best
  })
  corners.forEach((_, i) => {
    const J = nd(seq[i]), Rz = net.zoneR.get(seq[i])!
    const dist = (k: number) => Math.hypot(X[k] - J.x, Z[k] - J.z)
    const apex = apexOf[i]
    const lowest = i === 0 ? 0 : Math.ceil((apexOf[i - 1] + apex) / 2), highest = i === corners.length - 1 ? X.length - 1 : Math.floor((apex + apexOf[i + 1]) / 2)
    let lo = apex, hi = apex
    while (lo > lowest && dist(lo - 1) <= Rz) lo--
    while (hi < highest && dist(hi + 1) <= Rz) hi++
    const key = `${seq[i]}|${lines[i].key}>${lines[i + 1].key}`
    let mv = movements.get(key)
    if (!mv) { mv = { key, inKey: lines[i].key, outKey: lines[i + 1].key, pts: X.slice(lo, hi + 1).map((x, j) => ({ x, z: Z[lo + j] })) }; movements.set(key, mv) }
    zones.push({ node: seq[i], sIn: cum[lo], sOut: cum[hi], mv })
  })

  // Crossings without a junction: one zone per crossing road on the stretch of this lane inside the crossing area.
  linkIds.forEach((id, i) => {
    for (const c of net.crossings.get(id) ?? []) {
      let lo = -1, hi = -1
      for (let k = 0; k < X.length; k++) if (LN[k] === i + 1 && Math.hypot(X[k] - c.x, Z[k] - c.z) <= c.R) { if (lo < 0) lo = k; hi = k }
      if (lo < 0) continue
      const key = `${c.vid}|${lines[i + 1].key}>x`
      let mv = movements.get(key)
      if (!mv) { mv = { key, inKey: lines[i + 1].key, outKey: 'x', pts: X.slice(lo, hi + 1).map((x, j) => ({ x, z: Z[lo + j] })) }; movements.set(key, mv) }
      zones.push({ node: c.vid, sIn: cum[lo], sOut: cum[hi], mv })
    }
  })
  zones.sort((p, q) => p.sIn - q.sIn)

  // Speed limits: corners, toll plaza, arrival.
  const cap = X.map(() => 9)
  for (let k = 0; k < X.length; k++) {
    let a = k, b = k
    while (a > 0 && cum[k] - cum[a] < 0.25) a--
    while (b < X.length - 1 && cum[b] - cum[k] < 0.25) b++
    if (b === a) continue
    const h1 = Math.atan2(Z[k] - Z[a], X[k] - X[a]), h2 = Math.atan2(Z[b] - Z[k], X[b] - X[k])
    let dh = Math.abs(h2 - h1); if (dh > Math.PI) dh = 2 * Math.PI - dh
    const curv = dh / Math.max(0.1, cum[b] - cum[a])
    cap[k] = Math.max(0.7, Math.min(9, Math.sqrt(A_LAT / Math.max(curv, 1e-3))))
  }
  cap[cap.length - 1] = Math.min(cap[cap.length - 1], 0.6)
  const barriers: Path['barriers'] = []
  linkIds.forEach((id, i) => {
    const l = net.link.get(id)!, line = i + 1, from = seq[i]
    const PL = plazaLen(l.L, l.ra, l.rb), dc = from === l.a ? l.pd : l.L - l.pd
    const o = nd(from), d = lines[line].d
    let placed = false
    for (let k = 0; k < X.length; k++) {
      if (LN[k] !== line) continue
      const proj = (X[k] - o.x) * d.x + (Z[k] - o.z) * d.z
      if (Math.abs(proj - dc) < PL / 2 + 0.3) cap[k] = Math.min(cap[k], TOLL_V)
      if (!placed && proj >= dc - stopOff(PL)) { barriers.push({ link: id, s: cum[k] }); placed = true }
    }
  })
  for (let k = cap.length - 2; k >= 0; k--) cap[k] = Math.min(cap[k], Math.sqrt(cap[k + 1] ** 2 + 2 * BRAKE * (cum[k + 1] - cum[k])))

  return { x: X, z: Z, cum, len, cap, zones, barriers, src, dst }
}

function sample(p: Path, s: number, o: V2) {
  const n = p.cum.length - 1
  if (s <= 0) { o.x = p.x[0]; o.z = p.z[0]; return }
  if (s >= p.len) { o.x = p.x[n]; o.z = p.z[n]; return }
  let lo = 0, hi = n
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] <= s) lo = m; else hi = m }
  const u = (s - p.cum[lo]) / (p.cum[hi] - p.cum[lo] || 1)
  o.x = p.x[lo] + (p.x[hi] - p.x[lo]) * u; o.z = p.z[lo] + (p.z[hi] - p.z[lo]) * u
}

function capAt(p: Path, s: number) {
  const n = p.cum.length - 1
  if (s <= 0) return p.cap[0]
  if (s >= p.len) return p.cap[n]
  let lo = 0, hi = n
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] <= s) lo = m; else hi = m }
  return Math.min(p.cap[lo], p.cap[hi])
}

// A vehicle is its body between a front and a rear axle point on the path, so it swings round corners like a real one.
type Pose = { x: number; z: number; th: number }
const tmpF: V2 = { x: 0, z: 0 }, tmpR: V2 = { x: 0, z: 0 }
function poseAt(p: Path, s: number, len: number, o: Pose) {
  const h = 0.28 * len
  sample(p, s + h, tmpF); sample(p, s - h, tmpR)
  o.x = (tmpF.x + tmpR.x) / 2; o.z = (tmpF.z + tmpR.z) / 2
  if (Math.hypot(tmpF.x - tmpR.x, tmpF.z - tmpR.z) > 1e-4) o.th = Math.atan2(tmpF.z - tmpR.z, tmpF.x - tmpR.x)
}

// Do two rotated rectangles overlap? (separating axis test)
export function overlap(a: Pose, ahl: number, ahw: number, b: Pose, bhl: number, bhw: number) {
  const ca = Math.cos(a.th), sa = Math.sin(a.th), cb = Math.cos(b.th), sb = Math.sin(b.th)
  const dx = b.x - a.x, dz = b.z - a.z
  const axes = [[ca, sa], [-sa, ca], [cb, sb], [-sb, cb]]
  for (const [ux, uz] of axes) {
    const ra = ahl * Math.abs(ca * ux + sa * uz) + ahw * Math.abs(-sa * ux + ca * uz)
    const rb = bhl * Math.abs(cb * ux + sb * uz) + bhw * Math.abs(-sb * ux + cb * uz)
    if (Math.abs(dx * ux + dz * uz) > ra + rb) return false
  }
  return true
}

// ── vehicles and the simulation ─────────────────────────────────────────────────────────────────────────────

export type Veh = {
  id: number; slot: Slot; path: Path; len: number; w: number; vmax: number
  s: number; v: number; pose: Pose
  zi: number                    // index of the first junction zone this vehicle has not yet left
  stopped: number               // seconds without moving
  barrier: boolean              // currently waiting at a closed road
  doomed?: boolean; dropAt?: number; dropped?: boolean; fade?: number
}
export type Slot = { key: string; flow: number; b: number; veh: Veh | null; timer: number }
type Flow = { id: number; type: VT; path: Path | null; active: number; load: number; loss: number; wait: number }
// holders: vehicles allowed to be on the junction now. waiting: vehicles at the stop line, with the time they arrived.
type Junction = { holders: Map<Veh, Zone>; waiting: Map<Veh, { zone: Zone; since: number }> }

export class Traffic {
  net: Net
  time = 0
  closed = new Set<number>()
  slots = new Map<string, Slot>()
  vehicles: Veh[] = []
  removed = 0                                    // vehicles removed by the safety net (should stay 0)
  spawned = 0
  doomedSpawned = 0
  droppedCount = 0
  drops: { x: number; z: number; t: number }[] = []
  linkState = new Map<number, { congestion: string; capacity: number; loss: number }>()
  private flows = new Map<number, Flow>()
  private sigs = new Map<number, string>()
  private movements = new Map<string, Movement>()
  private junctions = new Map<number, Junction>()
  private conflicts = new Map<string, number>()
  private nextId = 1
  private seed = 12345

  constructor(net: Net) { this.net = net }

  private rand() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return this.seed / 4294967296 }

  /** Tell the simulation what each flow should look like right now. New trips use this route; trips under way keep theirs. */
  setFlow(id: number, type: VT, src: string, links: number[] | null, lane: number, active: number, load = 1, loss = 0) {
    const sig = `${src}|${(links ?? []).join(',')}|${lane}`
    let f = this.flows.get(id)
    if (!f) { f = { id, type, path: null, active: 0, load: 1, loss: 0, wait: 2 }; this.flows.set(id, f) }
    f.type = type; f.active = active; f.load = load; f.loss = loss; f.wait = 2 / Math.max(1, load)
    if (this.sigs.get(id) !== sig) {
      this.sigs.set(id, sig)
      const s = this.net.byName.get(src)
      f.path = s !== undefined && links && links.length ? buildPath(this.net, this.movements, s, links, lane) : null
    }
  }

  dropFlowsExcept(ids: Set<number>) { for (const f of this.flows.values()) if (!ids.has(f.id)) f.active = 0 }

  slot(flow: number, b: number) {
    const key = `${flow}:${b}`
    let s = this.slots.get(key)
    if (!s) { s = { key, flow, b, veh: null, timer: 0.4 + this.rand() * 5 }; this.slots.set(key, s) }
    return s
  }

  /** Length of a flow's current route, so the scene can decide how many vehicles it deserves. */
  routeLength(flow: number) { return this.flows.get(flow)?.path?.len ?? 0 }

  warm(seconds: number) { for (let t = 0; t < seconds; t += 1 / 30) this.step(1 / 30) }

  private junction(node: number) {
    let j = this.junctions.get(node)
    if (!j) { j = { holders: new Map(), waiting: new Map() }; this.junctions.set(node, j) }
    return j
  }

  // Where do two ways through a junction conflict? They do if they come from different lanes and their paths pass
  // closer than a vehicle's width. Returns how far along `a` (from the pad entrance) the last such point is, or -1 for none.
  private conflictEnd(a: Movement, b: Movement) {
    if (a === b || a.inKey === b.inKey) return -1       // same lane in: they just follow each other
    const key = a.key + '>' + b.key
    let r = this.conflicts.get(key)
    if (r === undefined) {
      r = -1
      let arc = 0
      for (let k = 0; k < a.pts.length; k++) {
        const p = a.pts[k]
        if (k) arc += Math.hypot(p.x - a.pts[k - 1].x, p.z - a.pts[k - 1].z)
        const k2 = Math.min(k + 1, a.pts.length - 1), k1 = Math.max(0, k2 - 1)
        const hx = a.pts[k2].x - a.pts[k1].x, hz = a.pts[k2].z - a.pts[k1].z, hl = Math.hypot(hx, hz) || 1
        for (let i = 0; i < b.pts.length - 1; i++) {
          const ax = b.pts[i].x, az = b.pts[i].z, dx = b.pts[i + 1].x - ax, dz = b.pts[i + 1].z - az
          const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / (dx * dx + dz * dz || 1)))
          if (Math.hypot(p.x - ax - dx * t, p.z - az - dz * t) >= CLEAR) continue
          // paths that run side by side in the same direction are merging: those vehicles just follow each other
          if ((hx * dx + hz * dz) / (hl * (Math.hypot(dx, dz) || 1)) > 2) continue
          r = arc; break
        }
      }
      this.conflicts.set(key, r)
    }
    return r
  }
  private conflict(a: Movement, b: Movement) { return this.conflictEnd(a, b) >= 0 || this.conflictEnd(b, a) >= 0 }

  private release(v: Veh) {
    for (const j of this.junctions.values()) { j.holders.delete(v); j.waiting.delete(v) }
  }

  // May `v` enter junction zone `z` now?
  private canEnter(v: Veh, z: Zone, since: number) {
    const j = this.junction(z.node)
    for (const [h, hz] of j.holders) {
      if (h === v) continue
      const end = Math.max(this.conflictEnd(hz.mv, z.mv), -1)
      // a holder only blocks me until its tail has passed the last point where our paths come close
      if (end >= 0 && h.s - h.len / 2 - hz.sIn < end + 0.15) return false
      if (end < 0 && this.conflictEnd(z.mv, hz.mv) >= 0) return false
    }
    for (const [w, rec] of j.waiting) {
      if (w === v) continue
      const older = rec.since < since || (rec.since === since && w.id < v.id)
      if (older && this.conflict(rec.zone.mv, z.mv)) return false      // first come, first served
    }
    // Don't block the box: the road beyond must have room for the whole vehicle.
    const o: Pose = { x: 0, z: 0, th: 0 }
    poseAt(v.path, z.sOut + v.len / 2 + 0.2, v.len, o)
    for (const u of this.vehicles) {
      if (u === v || u.v > 0.3) continue
      if (overlap(o, v.len / 2 + 0.06, v.w / 2 + 0.04, u.pose, u.len / 2, u.w / 2)) return false
    }
    return true
  }

  step(dt: number) {
    this.time += dt
    for (const slot of this.slots.values()) if (slot.veh?.fade !== undefined) {
      slot.veh.fade += dt
      if (slot.veh.fade >= 0.45) slot.veh = null
    }
    this.spawn(dt)
    const vs = this.vehicles
    const swept: Pose = { x: 0, z: 0, th: 0 }

    // 1. decide every vehicle's speed from the situation at the start of the step
    const target = new Map<Veh, number>()
    const inside = new Set<Veh>()                       // vehicles that already have permission to be on a junction
    const holds = new Map<Veh, Set<number>>(), waits = new Map<Veh, Set<number>>()
    const note = (m: Map<Veh, Set<number>>, v: Veh, node: number) => { let x = m.get(v); if (!x) m.set(v, x = new Set()); x.add(node) }
    for (const [node, j] of this.junctions) {
      for (const h of j.holders.keys()) { inside.add(h); note(holds, h, node) }
      for (const w of j.waiting.keys()) note(waits, w, node)
    }
    // Who goes first when two vehicles' paths cross? One that holds a junction beats one waiting for that same junction;
    // otherwise one already on a junction beats one that is not; otherwise the older.
    const goesFirst = (v: Veh, u: Veh) => {
      const mine = holds.get(v), theirs = waits.get(u), reverse = holds.get(u), mineWait = waits.get(v)
      if (mine && theirs && [...mine].some(n => theirs.has(n))) return true
      if (reverse && mineWait && [...reverse].some(n => mineWait.has(n))) return false
      return inside.has(v) !== inside.has(u) ? inside.has(v) : v.id < u.id
    }
    for (const v of vs) {
      if (v.fade !== undefined) continue
      const front = v.s + v.len / 2
      let vt = Math.min(v.vmax, capAt(v.path, v.s))
      const linkIndex = Math.floor(Math.max(0, Math.min(v.path.barriers.length - 1, v.path.barriers.findIndex(b => v.s < b.s))))
      const currentLink = v.path.barriers[linkIndex]?.link
      const state = currentLink === undefined ? undefined : this.linkState.get(currentLink)
      if (state?.congestion === 'High') vt *= 0.5
      else if (state && state.capacity < 0.9) vt *= 0.72
      const limit = (free: number, lead: number) => { vt = Math.min(vt, Math.sqrt(lead * lead + 2 * BRAKE * Math.max(0, free))) }

      // closed road ahead
      v.barrier = false
      let barrierAt = Infinity
      for (const b of v.path.barriers) if (this.closed.has(b.link) && front < b.s + 0.01) {
        limit(b.s - front - STANDOFF, 0); v.barrier = true; barrierAt = b.s; break
      }
      // A queue at a failed road must not keep short upstream junction reservations forever.
      // The vehicle remains at its stop line, while real vehicle collision checks still protect the space around it.
      if (v.barrier && barrierAt - front <= STANDOFF + 0.1) {
        this.release(v)
        while (v.zi < v.path.zones.length && v.path.zones[v.zi].sIn < barrierAt) v.zi++
      }

      // junctions ahead (there can be two within one vehicle length when roads are short)
      for (let k = v.zi; k < v.path.zones.length; k++) {
        const z = v.path.zones[k], gap = z.sIn - front
        if (gap >= REQUEST) break
        const j = this.junction(z.node)
        if (j.holders.get(v) === z) continue
        if (gap <= 0) { j.holders.set(v, z); j.waiting.delete(v); continue }                    // already in: let it through
        const ready = gap < 0.6 || gap / Math.max(v.v, 0.3) < 1.6                                 // about to arrive, not just queueing far back
        if (ready && !j.waiting.has(v)) j.waiting.set(v, { zone: z, since: this.time })
        if (ready && this.canEnter(v, z, j.waiting.get(v)!.since)) { j.holders.set(v, z); j.waiting.delete(v) }
        else { limit(gap - STANDOFF, 0); break }
      }

      // other vehicles: look ahead along my own path
      const D = (v.v * v.v) / (2 * BRAKE) + 0.6
      for (const u of vs) {
        if (u === v) continue
        const dx = u.pose.x - v.pose.x, dz = u.pose.z - v.pose.z
        if (dx * dx + dz * dz > (D + v.len / 2 + u.len / 2 + 0.4) ** 2) continue
        const hx = Math.cos(v.pose.th), hz = Math.sin(v.pose.th)
        if (dx * hx + dz * hz <= 0) continue                              // beside or behind me
        const cos = hx * Math.cos(u.pose.th) + hz * Math.sin(u.pose.th)
        const follow = cos > 0.5
        // crossing: a vehicle already on the junction outranks one still waiting for it; otherwise the older goes first
        if (!follow && goesFirst(v, u)) continue
        for (let d = 0; d <= D; d += 0.1) {
          poseAt(v.path, v.s + d, v.len, swept)
          if (overlap(swept, v.len / 2 + 0.03, v.w / 2 + 0.03, u.pose, u.len / 2 + 0.03, u.w / 2 + 0.03)) {
            limit(d - STANDOFF, follow ? u.v * cos : 0)
            break
          }
        }
      }
      target.set(v, vt)
    }

    // 2. move
    for (const v of vs) {
      if (v.fade !== undefined) continue
      const vt = target.get(v)!
      v.v = Math.max(0, v.v + Math.max(-HARD * dt, Math.min(ACCEL * dt, vt - v.v)))
      v.s += v.v * dt
      v.stopped = v.v < 0.03 && !v.barrier ? v.stopped + dt : 0
    }
    for (const v of vs) poseAt(v.path, v.s, v.len, v.pose)

    // 3. leave junctions, finish trips
    for (const v of vs) {
      while (v.zi < v.path.zones.length) {
        const z = v.path.zones[v.zi], j = this.junction(z.node)
        if (j.holders.get(v) === z && v.s - v.len / 2 > z.sOut + 0.05) { j.holders.delete(v); v.zi++ } else break
      }
      const arrived = v.s >= v.path.len - 0.02
      if (v.doomed && !v.dropped && v.s >= (v.dropAt ?? v.path.len)) {
        this.release(v); v.dropped = true; v.fade = 0
        this.droppedCount++
        this.drops.push({ x: v.pose.x, z: v.pose.z, t: this.time })
        continue
      }
      if (arrived || v.stopped > GIVE_UP) {
        if (!arrived) this.removed++
        this.release(v); v.slot.veh = null; v.slot.timer = (this.flows.get(v.slot.flow)?.wait ?? 2) * (0.6 + this.rand() * 1.2)
      }
    }
    this.vehicles = vs.filter(v => v.slot.veh === v && v.fade === undefined)
  }

  private spawn(dt: number) {
    for (const s of this.slots.values()) {
      if (s.veh) continue
      s.timer -= dt
      if (s.timer > 0) continue
      const f = this.flows.get(s.flow)
      if (!f || !f.path || s.b >= f.active) { s.timer = 0.5; continue }
      const d = DIMS[f.type], pose: Pose = { x: 0, z: 0, th: 0 }
      poseAt(f.path, 0, d.len, pose)
      // a building only has room for so many vehicles on its way in or out at once
      let toDst = 0, fromSrc = 0
      for (const u of this.vehicles) { if (u.path.dst === f.path.dst) toDst++; if (u.path.src === f.path.src) fromSrc++ }
      if (toDst >= 4 || fromSrc >= 3) { s.timer = 0.6; continue }
      // wait until the doorway is clear
      if (this.vehicles.some(u => Math.hypot(u.pose.x - pose.x, u.pose.z - pose.z) < (u.len + d.len) / 2 + 0.3)) { s.timer = 0.3; continue }
      const doomed = this.rand() < f.loss
      let dropAt = f.path.len
      if (doomed && f.path.barriers.length) {
        const chosen = [...f.path.barriers].sort((a, b) => (this.linkState.get(b.link)?.loss ?? 0) - (this.linkState.get(a.link)?.loss ?? 0))[0]
        if (chosen) dropAt = Math.min(f.path.len, chosen.s + 1.5)
      }
      const v: Veh = { id: this.nextId++, slot: s, path: f.path, len: d.len, w: d.w, vmax: d.vmax * (0.94 + this.rand() * 0.12), s: 0, v: 0.3, pose, zi: 0, stopped: 0, barrier: false, doomed, dropAt }
      s.veh = v
      this.spawned++
      if (doomed) this.doomedSpawned++
      this.vehicles.push(v)
    }
  }
}
