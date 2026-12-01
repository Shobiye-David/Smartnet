import type { Topology } from '../api'
import { buildLayout } from './layout'
import { Traffic, carsForLoad, makeNet, overlap } from './traffic'

export function runCityTrafficHeadless() {
  const expectedCars = [[0.8, 2], [1, 2], [1.3, 3], [1.9, 5], [2.4, 6]] as const
  for (const [load, count] of expectedCars) if (carsForLoad(load) !== count) throw new Error(`load ${load} maps to ${carsForLoad(load)} cars instead of ${count}`)
  const topo: Topology = {
    nodes: [
      { id: 0, name: 'A', kind: 'gateway', x: -8, y: 0, z: 0 },
      { id: 1, name: 'B', kind: 'router', x: 0, y: 0, z: 0 },
      { id: 2, name: 'C', kind: 'router', x: 8, y: 0, z: 0 },
      { id: 3, name: 'D', kind: 'server', x: 16, y: 0, z: 0 },
    ],
    links: [
      { id: 0, a: 0, b: 1, capacity: 600, name: 'A-B' },
      { id: 1, a: 1, b: 2, capacity: 600, name: 'B-C' },
      { id: 2, a: 2, b: 3, capacity: 600, name: 'C-D' },
    ],
  }
  const sim = new Traffic(makeNet(topo, buildLayout(topo)))
  sim.setFlow(1, 'car', 'A', [0, 1, 2], 0, 6, 2.4, 0.25)
  for (let i = 0; i < 6; i++) sim.slot(1, i)
  for (let i = 0; i < 600 * 30; i++) {
    sim.step(1 / 30)
    for (let a = 0; a < sim.vehicles.length; a++) for (let b = a + 1; b < sim.vehicles.length; b++) {
      const x = sim.vehicles[a], y = sim.vehicles[b]
      if (overlap(x.pose, x.len / 2, x.w / 2, y.pose, y.len / 2, y.w / 2)) throw new Error(`overlap between vehicle ${x.id} and ${y.id}`)
    }
  }
  if (sim.removed !== 0) throw new Error(`safety-net removals: ${sim.removed}`)
  const share = sim.spawned ? sim.droppedCount / sim.spawned : 0
  if (Math.abs(share - 0.25) > 0.15) throw new Error(`dropped share ${share.toFixed(3)} differs from configured 0.25 loss`)
}

export function runCityFailureTrafficCheck() {
  const names = ['GW', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3', 'A1', 'A2', 'SRV']
  const coords = [[-9, 0, 0], [-4, 4, 1], [-4, 0, -2], [-4, -4, 1], [1, 5, -1], [1, 1, 2], [1, -3, -2], [6, 4, 1], [6, -1, -1], [6, -5, 2]]
  const nodeKinds = ['gateway', 'core', 'core', 'core', 'dist', 'dist', 'dist', 'access', 'access', 'server']
  const nodes = names.map((name, id) => ({ id, name, kind: nodeKinds[id], x: coords[id][0], y: coords[id][1], z: coords[id][2] }))
  const rawLinks: [string, string, number, number][] = [
    ['GW', 'C1', 1000, 2], ['GW', 'C2', 1000, 2], ['GW', 'C3', 1000, 3], ['C1', 'D1', 600, 3], ['C1', 'D2', 600, 4], ['C2', 'D2', 800, 2], ['C2', 'D3', 600, 4], ['C3', 'D3', 600, 3], ['D1', 'A1', 400, 3], ['D2', 'A1', 400, 3], ['D2', 'A2', 400, 2], ['D3', 'A2', 400, 4], ['D2', 'SRV', 400, 2], ['D3', 'SRV', 400, 3],
  ]
  const links = rawLinks.map(([a, b, capacity], id) => ({ id, a: names.indexOf(a), b: names.indexOf(b), capacity, name: `${a}-${b}` }))
  const topo: Topology = { nodes, links }
  const latency = rawLinks.map(x => x[3])
  const route = (src: string, dst: string, blocked = new Set<number>()) => {
    const start = names.indexOf(src), goal = names.indexOf(dst), dist = Array(10).fill(Infinity), prev = Array(10).fill(-1), used = new Set<number>()
    dist[start] = 0
    while (used.size < 10) {
      let u = -1
      for (let i = 0; i < 10; i++) if (!used.has(i) && (u < 0 || dist[i] < dist[u])) u = i
      if (u < 0 || !Number.isFinite(dist[u]) || u === goal) break
      used.add(u)
      for (const l of links) {
        if (blocked.has(l.id) || (l.a !== u && l.b !== u)) continue
        const v = l.a === u ? l.b : l.a, nd = dist[u] + latency[l.id]
        if (nd < dist[v]) { dist[v] = nd; prev[v] = l.id }
      }
    }
    const ids: number[] = []; let cur = goal
    while (cur !== start && prev[cur] >= 0) { const id = prev[cur]; ids.unshift(id); cur = links[id].a === cur ? links[id].b : links[id].a }
    return cur === start ? ids : null
  }
  const flows = [
    { id: 0, src: 'GW', dst: 'A1', priority: 1 }, { id: 1, src: 'GW', dst: 'A2', priority: 2 }, { id: 2, src: 'GW', dst: 'SRV', priority: 3 },
    { id: 3, src: 'GW', dst: 'A2', priority: 2 }, { id: 4, src: 'GW', dst: 'A1', priority: 2 }, { id: 5, src: 'SRV', dst: 'A1', priority: 3 }, { id: 6, src: 'GW', dst: 'SRV', priority: 1 },
  ]
  const sim = new Traffic(makeNet(topo, buildLayout(topo)))
  const noOverlaps = () => {
    for (let a = 0; a < sim.vehicles.length; a++) for (let b = a + 1; b < sim.vehicles.length; b++) {
      const x = sim.vehicles[a], y = sim.vehicles[b]
      if (overlap(x.pose, x.len / 2, x.w / 2, y.pose, y.len / 2, y.w / 2)) throw new Error(`closure-route overlap between vehicle ${x.id} and ${y.id}`)
    }
  }
  const configure = (blocked: Set<number>, surge: boolean) => flows.forEach(f => {
    const path = route(f.src, f.dst, blocked)
    const load = surge && f.priority >= 2 ? 2.4 : 1
    sim.setFlow(f.id, 'car', f.src, path, f.id, carsForLoad(load), load, 0)
    for (let b = 0; b < 6; b++) sim.slot(f.id, b)
  })
  configure(new Set(), false)
  for (let i = 0; i < 30 * 30; i++) { sim.step(1 / 30); noOverlaps() }
  configure(new Set(), true)
  for (let i = 0; i < 30 * 30; i++) { sim.step(1 / 30); noOverlaps() }
  const failed = 5, blocked = new Set([failed]), beforeFailureSpawn = sim.spawned
  sim.closed = blocked
  configure(blocked, true)
  for (let i = 0; i < 120 * 30; i++) { sim.step(1 / 30); noOverlaps() }
  const queued = sim.vehicles.some(v => v.barrier && v.path.barriers.some(b => b.link === failed))
  const moving = sim.vehicles.filter(v => !v.barrier && v.v > 0.25).length
  if (!queued) throw new Error('vehicles already on the failed route did not wait at the closed road')
  if (sim.spawned <= beforeFailureSpawn + 2 || moving < 3) throw new Error(`traffic did not resume on alternate routes (spawned ${sim.spawned - beforeFailureSpawn}, moving ${moving}; ${sim.vehicles.slice(0, 12).map(v => `${v.id}:${v.path.src}>${v.path.dst}@${v.s.toFixed(1)} v${v.v.toFixed(2)} b${Number(v.barrier)} z${v.zi}/${v.path.zones.length} xy${v.pose.x.toFixed(1)},${v.pose.z.toFixed(1)} route[${v.path.barriers.map(x => x.link)}]`).join(' ')}; holders ${[...(sim as any).junctions].map(([n, j]: any) => `${n}:${[...j.holders.keys()].map((v: any) => v.id).join(',')}`).join(' ')})`)
}
