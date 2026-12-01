import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
import type { Snapshot, Topology, TopoLink, TopoNode } from './api'

// Pipes: thickness = capacity, coloured core = how full it is. Beads = traffic. Fewer beads = traffic being lost.
const LEVEL = { Low: '#2e8b6a', Medium: '#d9902b', High: '#c8432f' } as const
const GROUND = '#e8ecef'
const BEADS = 12, MAX = 300, SPEED = 2.2
const K = window.innerWidth < 900 ? 1.5 : 1 // start zoomed out on phones; pinch to zoom in
const UP = new THREE.Vector3(0, 1, 0)
const toV = (n: TopoNode) => new THREE.Vector3(n.x, n.z * 0.8, n.y * 0.9)

function Pipe({ a, b, link, snap }: { a: THREE.Vector3; b: THREE.Vector3; link: TopoLink; snap: Snapshot | null }) {
  const live = snap?.links.find(l => l.id === link.id)
  const failed = live?.status === 'failed'
  const { mid, len, quat } = useMemo(() => {
    const d = b.clone().sub(a)
    return { mid: a.clone().add(b).multiplyScalar(0.5), len: d.length(), quat: new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()) }
  }, [a, b])
  const r = 0.07 + (link.capacity / 1000) * 0.15
  const fill = useRef<THREE.Mesh>(null)
  const mat = useRef<THREE.MeshStandardMaterial>(null)
  const glow = useRef<THREE.MeshBasicMaterial>(null)
  const lost = (live?.packet_loss_pct ?? 0) > 5
  const target = useRef(new THREE.Color(LEVEL.Low))
  const goal = !live || failed ? 0 : r * 0.8 * Math.min(1, Math.max(0.15, live.load_ratio))
  if (live) target.current.set(LEVEL[live.congestion])
  useFrame((state, dt) => {
    const m = fill.current
    if (!m) return
    const k = 1 - Math.exp(-dt * 5)
    const s = m.scale.x + (goal - m.scale.x) * k
    m.scale.set(s, len, s)
    m.visible = s > 0.004
    mat.current?.color.lerp(target.current, k)
    if (glow.current) glow.current.opacity = lost ? 0.18 + 0.12 * (0.5 + 0.5 * Math.sin(state.clock.elapsedTime * 3)) : 0
  })
  return (
    <group position={mid} quaternion={quat}>
      <mesh scale={[r * 1.16, len, r * 1.16]}>
        <cylinderGeometry args={[1, 1, 1, 16, 1, true]} />
        <meshBasicMaterial ref={glow} color="#e33b32" transparent opacity={0} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh scale={[r, len, r]}>
        <cylinderGeometry args={[1, 1, 1, 20, 1, true]} />
        <meshStandardMaterial color={failed ? '#3a3f45' : '#b9c4cd'} transparent opacity={failed ? 0.85 : 0.35} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh ref={fill} scale={[0.0001, len, 0.0001]}>
        <cylinderGeometry args={[1, 1, 1, 16]} />
        <meshStandardMaterial ref={mat} color={LEVEL.Low} roughness={0.5} />
      </mesh>
    </group>
  )
}

function NodeMesh({ n, p, dark }: { n: TopoNode; p: THREE.Vector3; dark: boolean }) {
  const big = n.kind === 'gateway' || n.kind === 'server'
  return (
    <group position={p}>
      <mesh>
        {big ? <boxGeometry args={[0.7, 0.7, 0.7]} /> : <sphereGeometry args={[0.32, 24, 16]} />}
        <meshStandardMaterial color={dark ? '#cfd8df' : '#1b2733'} roughness={0.6} />
      </mesh>
      <Html position={[0, 0.75, 0]} center style={{ pointerEvents: 'none' }}>
        <span className="node-label">{n.name}</span>
      </Html>
    </group>
  )
}

type Route = { pts: THREE.Vector3[]; cum: number[]; len: number; count: number; lane: number; prio: number; links: number[]; loss: number; dropAt: number }

function Beads({ topo, snap, dark }: { topo: Topology; snap: Snapshot; dark: boolean }) {
  const mesh = useRef<THREE.InstancedMesh>(null)
  const routes = useRef<Route[]>([])
  const positions = useRef(new Map<string, number>())
  const reduce = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  const idx = useMemo(() => ({
    nodes: new Map(topo.nodes.map(n => [n.id, n])),
    byName: new Map(topo.nodes.map(n => [n.name, n])),
    links: new Map(topo.links.map(l => [l.id, l])),
  }), [topo])
  const dummy = useMemo(() => new THREE.Object3D(), [])
  const tmp = useMemo(() => new THREE.Vector3(), [])

  useEffect(() => {
    const rs: Route[] = []
    snap.flows.forEach((f, i) => {
      const start = idx.byName.get(f.src)
      if (!start || !f.path_links) return
      const flowLinks = f.path_links
      let cur = start.id
      const pts = [toV(start)]
      for (const id of f.path_links) {
        const l = idx.links.get(id)
        if (!l) return
        cur = l.a === cur ? l.b : l.a
        pts.push(toV(idx.nodes.get(cur)!))
      }
      const cum = [0]
      for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + pts[k].distanceTo(pts[k - 1]))
      const flowBase = f.base_demand ?? topo.flows?.find(x => x.id === f.id)?.base_demand
      const load = flowBase && flowBase > 0 ? f.demand / flowBase : 1
      if (cum[cum.length - 1] > 0) {
        const worst = flowLinks.reduce((best, id, j) => {
          const loss = snap.links.find(l => l.id === id)?.packet_loss_pct ?? 0
          const prior = snap.links.find(l => l.id === flowLinks[best])?.packet_loss_pct ?? 0
          return loss > prior ? j : best
        }, 0)
        rs.push({ pts, cum, len: cum[cum.length - 1], count: Math.max(4, Math.min(BEADS, Math.round(4 + (load - 1) * 5))), lane: i, prio: f.priority, links: flowLinks, loss: 1 - f.delivered_pct / 100, dropAt: flowLinks.length ? cum[Math.min(cum.length - 1, Math.round((worst + 0.5) / flowLinks.length * (cum.length - 1)))] : cum[cum.length - 1] })
      }
    })
    routes.current = rs
    const m = mesh.current
    if (!m) return
    const c = new THREE.Color()
    rs.forEach((r, i) => {
      c.set(r.prio === 1 ? '#3d68e8' : dark ? '#e6ebef' : '#14202b')
      for (let b = 0; b < BEADS; b++) m.setColorAt(i * BEADS + b, c)
    })
    if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [snap, idx, dark])

  useFrame(({ clock }, dt) => {
    const m = mesh.current
    if (!m) return
    const t = reduce ? 0 : clock.elapsedTime
    let n = 0
    for (const r of routes.current) {
      const shown = r.count
      for (let b = 0; b < BEADS && n < MAX; b++, n++) {
        const key = `${r.lane}:${b}`
        let s = positions.current.get(key) ?? ((b / shown) * r.len)
        let segIx = 0
        while (segIx < r.cum.length - 2 && r.cum[segIx + 1] <= s) segIx++
        const linkId = r.links[Math.min(r.links.length - 1, segIx)]
        const liveLink = snap.links.find(l => l.id === linkId)
        const end = r.cum[Math.min(r.cum.length - 1, segIx + 1)]
        if (liveLink?.status === 'failed') s = Math.min(s, r.cum[segIx] + (end - r.cum[segIx]) * 0.9)
        else s = (s + SPEED * Math.min(dt, 0.1) * (liveLink?.congestion === 'High' ? 0.4 : 1)) % r.len
        const doomed = b < shown * r.loss
        if (doomed) {
          s = Math.min(s, r.dropAt)
          if (s >= r.dropAt - 0.03 && (t % 1) > 0.8) s = 0
        }
        positions.current.set(key, s)
        let k = 1
        while (k < r.cum.length - 1 && r.cum[k] < s) k++
        const seg = r.cum[k] - r.cum[k - 1] || 1
        tmp.lerpVectors(r.pts[k - 1], r.pts[k], (s - r.cum[k - 1]) / seg)
        dummy.position.set(tmp.x, tmp.y + (r.lane - 3) * 0.035, tmp.z)
        const fading = doomed && s >= r.dropAt - 0.04 && (t * SPEED) % 1 > 0.45
        dummy.scale.setScalar(b < shown ? (fading ? 0.08 : doomed ? 0.65 : 1) : 0)
        if (m.instanceColor) m.setColorAt(n, new THREE.Color(doomed ? '#d83b32' : r.prio === 1 ? '#3d68e8' : dark ? '#e6ebef' : '#14202b'))
        dummy.updateMatrix()
        m.setMatrixAt(n, dummy.matrix)
      }
    }
    m.count = n
    m.instanceMatrix.needsUpdate = true
  })

  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, MAX]} frustumCulled={false}>
      <sphereGeometry args={[0.09, 12, 8]} />
      <meshBasicMaterial />
    </instancedMesh>
  )
}

export default function Scene({ topo, snap, dark, reducedQuality = false }: { topo: Topology; snap: Snapshot | null; dark: boolean; reducedQuality?: boolean }) {
  const pos = useMemo(() => new Map(topo.nodes.map(n => [n.id, toV(n)])), [topo])
  return (
    <Canvas dpr={reducedQuality ? 1 : [1, 2]} camera={{ position: [5 * K, 9 * K, 19 * K], fov: 38 }}>
      <color attach="background" args={[dark ? '#10161c' : GROUND]} />
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 10, 8]} intensity={1.1} />
      {topo.links.map(l => <Pipe key={l.id} a={pos.get(l.a)!} b={pos.get(l.b)!} link={l} snap={snap} />)}
      {topo.nodes.map(n => <NodeMesh key={n.id} n={n} p={pos.get(n.id)!} dark={dark} />)}
      {snap && <Beads topo={topo} snap={snap} dark={dark} />}
      <OrbitControls makeDefault enableDamping target={[-1, 0, 0]} maxPolarAngle={Math.PI * 0.48} minDistance={8} maxDistance={60} />
    </Canvas>
  )
}
