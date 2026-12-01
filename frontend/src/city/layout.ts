import * as THREE from 'three'
import type { Topology } from '../api'
import { P, WALK, halfOf, lanesOf, plazaLen } from './palette'

export type Layout = {
  pos: Map<number, THREE.Vector3>   // junction centre
  radius: Map<number, number>       // junction pad radius
  away: Map<number, THREE.Vector3>  // offset from the junction centre to the building's centre
  plaza: Map<number, number>        // link id -> where its toll plaza stands, measured from the link's `a` end
}

type Box = { x: number; z: number; ux: number; uz: number; hl: number; hw: number }   // oriented rectangle
const hit = (a: Box, b: Box) => {
  for (const [ax, az] of [[a.ux, a.uz], [-a.uz, a.ux], [b.ux, b.uz], [-b.uz, b.ux]]) {
    const r = (q: Box) => q.hl * Math.abs(q.ux * ax + q.uz * az) + q.hw * Math.abs(-q.uz * ax + q.ux * az)
    if (Math.abs((b.x - a.x) * ax + (b.z - a.z) * az) > r(a) + r(b)) return false
  }
  return true
}

// Shared by the scene (which draws roads and buildings) and the traffic (which drives between them), so both agree
// on where every junction pad and every building door is.
export function buildLayout(topo: Topology): Layout {
  const pos = new Map(topo.nodes.map(n => [n.id, P(n)]))

  // Each junction is as big as its widest road needs, plus a margin for the sidewalks.
  const radius = new Map(topo.nodes.map(n => [n.id, 1.2]))
  for (const l of topo.links) {
    const need = halfOf(lanesOf(l.capacity)) + WALK + 0.2
    radius.set(l.a, Math.max(radius.get(l.a)!, need)); radius.set(l.b, Math.max(radius.get(l.b)!, need))
  }

  // Buildings sit on the side of the junction with the fewest roads, outside the pad.
  const sum = new Map(topo.nodes.map(n => [n.id, new THREE.Vector3()]))
  for (const l of topo.links) {
    const d = pos.get(l.b)!.clone().sub(pos.get(l.a)!).normalize()
    sum.get(l.a)!.add(d); sum.get(l.b)!.sub(d)
  }
  const away = new Map([...sum].map(([id, v]) => [id, (v.lengthSq() < 1e-6 ? new THREE.Vector3(-1, 0, 0) : v.normalize().negate()).multiplyScalar(radius.get(id)! + 1.6)] as [number, THREE.Vector3]))

  // Toll plazas: start in the middle of each road, then slide along it until the plaza (canopy and pillars, with a
  // margin) touches no other road and no other plaza. So plazas stay apart even where roads cross.
  const unit = (l: Topology['links'][number]) => {
    const a = pos.get(l.a)!, b = pos.get(l.b)!, L = a.distanceTo(b)
    return { a, L, ux: (b.x - a.x) / L, uz: (b.z - a.z) / L, half: halfOf(lanesOf(l.capacity)), ra: radius.get(l.a)!, rb: radius.get(l.b)! }
  }
  const bodies = new Map(topo.links.map(l => {
    const u = unit(l)
    return [l.id, { x: u.a.x + u.ux * u.L / 2, z: u.a.z + u.uz * u.L / 2, ux: u.ux, uz: u.uz, hl: Math.max(0.1, u.L / 2 - 0.5 * Math.min(u.ra, u.rb)), hw: u.half + WALK } as Box]
  }))
  const plaza = new Map<number, number>()
  const order = [...topo.links].sort((p, q) => q.capacity - p.capacity)
  const info = new Map(order.map(l => {
    const u = unit(l), pl = plazaLen(u.L, u.ra, u.rb), along = Math.max(pl / 2, 0.35) + 0.12
    return [l.id, { u, along, mid: (u.L + u.ra - u.rb) / 2, lo: u.ra + along + 0.05, hi: u.L - u.rb - along - 0.05 }]
  }))
  const boxAt = (id: number, d: number): Box => { const i = info.get(id)!; return { x: i.u.a.x + i.u.ux * d, z: i.u.a.z + i.u.uz * d, ux: i.u.ux, uz: i.u.uz, hl: i.along, hw: i.u.half + 0.4 } }
  for (const l of order) plaza.set(l.id, info.get(l.id)!.mid)
  // Greedy, then a few clean-up passes: move each plaza to the spot with the fewest clashes, as close to the middle as it can.
  for (let pass = 0; pass < 4; pass++) for (const l of order) {
    const i = info.get(l.id)!
    const cost = (d: number) => {
      const box = boxAt(l.id, d); let c = 0
      for (const [id, b] of bodies) if (id !== l.id && hit(box, b)) c += 1
      for (const o of order) if (o.id !== l.id && hit(box, boxAt(o.id, plaza.get(o.id)!))) c += 4
      return c * 100 + Math.abs(d - i.mid)
    }
    let best = plaza.get(l.id)!, bc = cost(best)
    for (let d = i.lo; d <= i.hi; d += 0.1) { const c = cost(d); if (c < bc - 1e-9) { bc = c; best = d } }
    plaza.set(l.id, best)
  }
  return { pos, radius, away, plaza }
}
