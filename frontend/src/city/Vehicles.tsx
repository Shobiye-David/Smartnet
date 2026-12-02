import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import type { Snapshot, Topology } from '../api'
import type { Layout } from './layout'
import { Traffic, carsForLoad, makeNet } from './traffic'
import { VEHICLE } from '../names'
import { VEHICLES } from './assets'
import { Model } from './Model'
import { PER, Y_ROAD } from './palette'

export type VT = 'bus' | 'van' | 'truck' | 'car' | 'bike'
const SC = 1.15
const isConnectionEstimate = (app: string) => app.startsWith('Browser connection estimate') || app === 'Presenter laptop (live)'

const wheel = (x: number, z: number, r = 0.07) => (
  <mesh key={`${x}${z}`} position={[x, r, z]} rotation={[Math.PI / 2, 0, 0]} castShadow><cylinderGeometry args={[r, r, 0.06, 12]} /><meshStandardMaterial color="#111827" /></mesh>
)
const box = (x: number, y: number, l: number, h: number, w: number, col: string, key: string) => (
  <mesh key={key} position={[x, y, 0]} castShadow><boxGeometry args={[l, h, w]} /><meshStandardMaterial color={col} /></mesh>
)

// Procedural stand-ins, used until (or instead of) a GLB for that vehicle type.
function Procedural({ type }: { type: VT }) {
  const parts: Record<VT, JSX.Element[]> = {
    car: [box(0, 0.15, 0.55, 0.14, 0.28, '#7b61a8', 'b'), box(-0.02, 0.28, 0.28, 0.12, 0.24, '#cfe0ee', 'c'), wheel(0.18, 0.15), wheel(0.18, -0.15), wheel(-0.18, 0.15), wheel(-0.18, -0.15)],
    van: [box(0, 0.22, 0.72, 0.26, 0.3, '#f4f6f8', 'b'), box(0, 0.24, 0.73, 0.05, 0.31, '#3d68e8', 's'), box(0.3, 0.3, 0.1, 0.14, 0.27, '#1b2733', 'w'), wheel(0.22, 0.16), wheel(0.22, -0.16), wheel(-0.22, 0.16), wheel(-0.22, -0.16)],
    truck: [box(0.4, 0.22, 0.28, 0.26, 0.32, '#4b5563', 'c'), box(-0.12, 0.28, 0.66, 0.34, 0.34, '#d8dde2', 'g'), box(0.5, 0.3, 0.06, 0.12, 0.26, '#1b2733', 'w'), wheel(0.4, 0.17), wheel(0.4, -0.17), wheel(-0.05, 0.17), wheel(-0.05, -0.17), wheel(-0.3, 0.17), wheel(-0.3, -0.17)],
    bus: [box(0, 0.24, 1.0, 0.32, 0.34, '#3d68e8', 'b'), box(0, 0.32, 0.92, 0.1, 0.345, '#1b2733', 'w'), box(0, 0.41, 1.0, 0.03, 0.34, '#2c4fb8', 'r'), wheel(0.32, 0.18), wheel(0.32, -0.18), wheel(-0.32, 0.18), wheel(-0.32, -0.18)],
    bike: [box(0, 0.12, 0.3, 0.07, 0.08, '#111827', 'b'), wheel(0.13, 0, 0.065), wheel(-0.13, 0, 0.065), box(-0.02, 0.27, 0.1, 0.2, 0.1, '#3d68e8', 'r'),
      <mesh key="h" position={[-0.02, 0.43, 0]}><sphereGeometry args={[0.06, 10, 8]} /><meshStandardMaterial color="#e8c9a8" /></mesh>],
  }
  const L = { car: [0.28, 0.17, 0.28], van: [0.37, 0.2, 0.3], truck: [0.55, 0.18, 0.32], bus: [0.51, 0.22, 0.34], bike: [0.16, 0.13, 0.08] }[type]
  return (
    <group scale={SC}>
      {parts[type]}
      {[1, -1].map(q => <mesh key={`l${q}`} position={[L[0], L[1], q * L[2] * 0.3]}><boxGeometry args={[0.02, 0.04, 0.06]} /><meshStandardMaterial color="#fff3c4" emissive="#fff3c4" emissiveIntensity={1.3} /></mesh>)}
    </group>
  )
}

function Vehicle({ type, variant, setRef }: { type: VT; variant: number; setRef: (g: THREE.Group | null) => void }) {
  const list = VEHICLES[type]
  const spec = list.length ? list[variant % list.length] : undefined
  return <group ref={setRef} visible={false}><Model spec={spec} fallback={<Procedural type={type} />} /></group>
}

// Vehicles are driven by the traffic simulation (traffic.ts): every trip starts inside a building, ends inside a
// building, follows lanes round smooth corners, and gives way to other vehicles. This component only draws them.
const STEP = 1 / 60
const RAMP = 0.5 // vehicles shrink in / out over this distance so they appear to come out of / go into the doorway
function DropBursts({ sim }: { sim: Traffic }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  useFrame(() => {
    sim.drops = sim.drops.filter(d => sim.time - d.t < 1.2)
    sim.drops.forEach((d, i) => {
      const g = refs.current[i]
      if (!g) return
      const age = sim.time - d.t
      g.visible = age < 1.2
      g.position.set(d.x, Y_ROAD + 0.03 + age * 0.55, d.z)
      g.scale.setScalar(0.2 + age * 1.4)
      g.children.forEach(c => { const m = (c as THREE.Mesh).material as THREE.MeshBasicMaterial; if (m?.opacity !== undefined) m.opacity = Math.max(0, 1 - age / 1.2) })
    })
  })
  return <>{Array.from({ length: 32 }, (_, i) => <group key={i} ref={g => { refs.current[i] = g }} visible={false}>
    <mesh rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.25, 0.32, 24]} /><meshBasicMaterial color="#e33b32" transparent opacity={0.9} /></mesh>
    {[0, 1, 2, 3].map(j => <mesh key={j} position={[(j - 1.5) * 0.18, 0.25 + j * 0.12, (j % 2 ? 1 : -1) * 0.15]}><boxGeometry args={[0.07, 0.07, 0.07]} /><meshBasicMaterial color="#e33b32" transparent opacity={0.9} /></mesh>)}
  </group>)}</>
}

export function Fleet({ topo, snap, layout }: { topo: Topology; snap: Snapshot; layout: Layout }) {
  const refs = useRef<(THREE.Group | null)[]>([])
  const reduce = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  const sim = useMemo(() => new Traffic(makeNet(topo, layout)), [topo, layout])
  const fresh = useRef(true)
  const acc = useRef(0)
  const visibleFlows = snap.flows.filter(f => !isConnectionEstimate(f.app))
  const sig = visibleFlows.map(f => f.id + f.app).join('|')
  const kinds = useMemo(() => visibleFlows.map(f => ({ id: f.id, type: (VEHICLE[f.app] ?? 'car') as VT })), [sig]) // eslint-disable-line
  useEffect(() => { fresh.current = true }, [sim])

  // New snapshot: tell the simulation each flow's route and how many vehicles it deserves (fewer = traffic being lost).
  useEffect(() => {
    visibleFlows.forEach((f, fi) => {
      const type = (VEHICLE[f.app] ?? 'car') as VT
      sim.setFlow(f.id, type, f.src, f.path_links, fi, 0)
      const len = sim.routeLength(f.id)
      const flowBase = f.base_demand ?? topo.flows?.find(x => x.id === f.id)?.base_demand
      const load = flowBase && flowBase > 0 ? f.demand / flowBase : 1
      const n = carsForLoad(load)
      sim.setFlow(f.id, type, f.src, f.path_links, fi, len ? n : 0, load, 1 - f.delivered_pct / 100)
      for (let b = 0; b < PER; b++) sim.slot(f.id, b)
    })
    sim.dropFlowsExcept(new Set(visibleFlows.map(f => f.id)))
    sim.closed = new Set(snap.links.filter(l => l.status === 'failed').map(l => l.id))
    sim.linkState = new Map(snap.links.map(l => [l.id, { congestion: l.congestion, capacity: l.capacity / (topo.links.find(t => t.id === l.id)?.capacity || 1), loss: l.packet_loss_pct }]))
    if (fresh.current) { fresh.current = false; sim.warm(12) } // start with traffic already on the roads
  }, [snap, sim])

  useFrame((_, dt) => {
    if (!reduce) {
      acc.current = Math.min(acc.current + dt, 0.1)
      while (acc.current >= STEP) { sim.step(STEP); acc.current -= STEP }
    }
    kinds.forEach((k, fi) => {
      for (let b = 0; b < PER; b++) {
        const g = refs.current[fi * PER + b]
        if (!g) continue
        const v = sim.slots.get(`${k.id}:${b}`)?.veh
        if (!v) { g.visible = false; continue }
        const left = v.path.len - v.s, sc = Math.max(0.001, Math.min(1, v.s / RAMP, left / RAMP))
        g.position.set(v.pose.x, Y_ROAD, v.pose.z)
        g.rotation.y = -v.pose.th
        g.scale.setScalar(v.fade === undefined ? sc : Math.max(0.001, 1 - v.fade / 0.45))
        g.visible = true
      }
    })
  })

  return <><DropBursts sim={sim} />{kinds.flatMap((k, fi) => Array.from({ length: PER }, (_, b) => <Vehicle key={`${k.id}-${b}`} type={k.type} variant={fi + b} setRef={g => { refs.current[fi * PER + b] = g }} />))}</>
}
