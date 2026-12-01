import { useLayoutEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import type { Snapshot, TopoLink } from '../api'
import { LANE, LEVEL, MED, WALK, Y_ROAD, halfOf, lanesOf, plazaLen, stopOff, type Pal } from './palette'
import { Model } from './Model'
import { PROPS } from './assets'
import { TollPlaza } from './TollPlaza'

function Dashes({ x0, x1, z, c }: { x0: number; x1: number; z: number; c: Pal }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const n = Math.max(1, Math.floor((x1 - x0) / 0.7))
  useLayoutEffect(() => {
    const m = ref.current!, o = new THREE.Object3D()
    for (let i = 0; i < n; i++) { o.position.set(x0 + (i + 0.5) * ((x1 - x0) / n), Y_ROAD + 0.012, z); o.updateMatrix(); m.setMatrixAt(i, o.matrix) }
    m.instanceMatrix.needsUpdate = true
  }, [x0, x1, z, n])
  return <instancedMesh key={n} ref={ref} args={[undefined, undefined, n]}><boxGeometry args={[0.3, 0.008, 0.03]} /><meshStandardMaterial color={c.line} /></instancedMesh>
}

function Lamp({ x, z, s, dk, c }: { x: number; z: number; s: number; dk: boolean; c: Pal }) {
  return (
    <group position={[x, Y_ROAD, z]} rotation={[0, s > 0 ? Math.PI : 0, 0]}>
      <Model spec={PROPS.light} fallback={
        <group position={[0, 0.04, 0]}>
          <mesh position={[0, 0.42, 0]} castShadow><cylinderGeometry args={[0.018, 0.024, 0.84, 6]} /><meshStandardMaterial color={c.median} /></mesh>
          <mesh position={[0, 0.84, 0.12]}><boxGeometry args={[0.05, 0.02, 0.26]} /><meshStandardMaterial color={c.median} /></mesh>
          <mesh position={[0, 0.82, 0.22]}><boxGeometry args={[0.07, 0.015, 0.07]} /><meshStandardMaterial color="#fff3c4" emissive="#fff3c4" emissiveIntensity={dk ? 2 : 0.2} /></mesh>
        </group>
      } />
    </group>
  )
}

// One link = one dual carriageway. Local x runs along the road, z across it (traffic keeps right).
// ra / rb are the junction radii at each end: the road is drawn between the two junction pads, never through them.
export function Road({ L, ra, rb, pd, link, snap, c, dk }: { L: number; ra: number; rb: number; pd: number; link: TopoLink; snap: Snapshot | null; c: Pal; dk: boolean }) {
  const live = snap?.links.find(l => l.id === link.id)
  const lossGlow = useRef<THREE.MeshStandardMaterial>(null)
  useFrame(({ clock }) => { if (lossGlow.current) lossGlow.current.opacity = (live?.packet_loss_pct ?? 0) > 5 ? 0.25 + 0.28 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 3)) : 0 })
  const failed = live?.status === 'failed'
  const lanes = lanesOf(link.capacity), half = halfOf(lanes)
  const PL = plazaLen(L, ra, rb)
  const a0 = -L / 2 + ra * 0.6, a1 = L / 2 - rb * 0.6           // asphalt tucks under the junction pads
  const s0 = -L / 2 + ra, s1 = L / 2 - rb                        // kerbs and sidewalks start at the pad edge
  const xm = pd - L / 2                                          // ONE toll plaza per road (layout.ts picks a spot clear of other roads)
  const gap = PL / 2 + 0.25                                      // lane dashes and lamps keep clear of the plaza
  const dashes = [[s0 + 0.35, xm - gap], [xm + gap, s1 - 0.35]].filter(([p, q]) => q - p > 0.8)
  const lamps = useMemo(() => {
    const out: { x: number; s: number }[] = [], n = Math.floor((s1 - s0) / 3)
    for (let i = 0; i <= n; i++) out.push({ x: s0 + 0.55 + i * 3, s: i % 2 ? 1 : -1 })
    return out.filter(l => l.x < s1 - 0.3 && Math.abs(l.x - xm) > PL / 2 + 0.6)
  }, [s0, s1, xm, PL])
  const lvl = live && !failed ? LEVEL[live.congestion] : null

  return (
    <>
      <mesh position={[(a0 + a1) / 2, Y_ROAD / 2, 0]} receiveShadow><boxGeometry args={[a1 - a0, Y_ROAD, half * 2]} /><meshStandardMaterial color={failed ? '#2a2f34' : c.road} roughness={0.95} /></mesh>
      <mesh position={[(a0 + a1) / 2, Y_ROAD + 0.009, 0]}><boxGeometry args={[a1 - a0, 0.008, 0.045]} /><meshStandardMaterial ref={lossGlow} color="#e33b32" emissive="#e33b32" emissiveIntensity={0.7} transparent opacity={0} /></mesh>
      {[-1, 1].map(s => <mesh key={`w${s}`} position={[(s0 + s1) / 2, 0.05, s * (half + WALK / 2)]} receiveShadow castShadow><boxGeometry args={[s1 - s0, 0.1, WALK]} /><meshStandardMaterial color={c.plaza} /></mesh>)}
      <mesh position={[(s0 + s1) / 2, 0.06, 0]} castShadow receiveShadow><boxGeometry args={[s1 - s0, 0.12, MED * 2]} /><meshStandardMaterial color={c.median} /></mesh>
      {[-1, 1].map(s => <mesh key={`e${s}`} position={[(a0 + a1) / 2, Y_ROAD + 0.006, s * (half - 0.12)]}><boxGeometry args={[a1 - a0, 0.008, 0.025]} /><meshStandardMaterial color={c.line} /></mesh>)}
      {lvl && [-1, 1].map(s => <mesh key={`t${s}`} position={[(s0 + s1) / 2, Y_ROAD + 0.008, s * (half - 0.03)]}><boxGeometry args={[s1 - s0, 0.01, 0.06]} /><meshStandardMaterial color={lvl} emissive={lvl} emissiveIntensity={dk ? 0.6 : 0.15} /></mesh>)}
      {dashes.flatMap(([p, q], k) => Array.from({ length: (lanes - 1) * 2 }, (_, i) => <Dashes key={`${k}-${i}`} x0={p} x1={q} z={(i % 2 ? 1 : -1) * (MED + ((i >> 1) + 1) * LANE)} c={c} />))}
      {lamps.map((l, i) => <Lamp key={i} x={l.x} z={l.s * (half + WALK - 0.07)} s={l.s} dk={dk} c={c} />)}
      <group position={[xm, 0, 0]}><TollPlaza lanes={lanes} len={PL} level={live?.congestion} failed={!!failed} dk={dk} c={c} /></group>
      {failed && [-1, 1].map(e => (
        <group key={e} position={[xm + e * (stopOff(PL) - 0.25), 0, 0]}>
          {[0.26, 0.42].map((y, i) => <mesh key={y} position={[0, y, 0]} castShadow><boxGeometry args={[0.1, 0.1, half * 2 * 1.02]} /><meshStandardMaterial color={i ? '#f4f6f8' : '#c8432f'} /></mesh>)}
          {[-1, 1].map(q => <mesh key={q} position={[e * 0.2, 0.1, q * (half - 0.2)]} castShadow><coneGeometry args={[0.07, 0.2, 10]} /><meshStandardMaterial color="#e8702a" /></mesh>)}
        </group>
      ))}
    </>
  )
}

export function Junction({ r, c }: { r: number; c: Pal }) {
  return (
    <group>
      <mesh position={[0, 0.025, 0]} receiveShadow><cylinderGeometry args={[r + 0.45, r + 0.45, 0.05, 48]} /><meshStandardMaterial color={c.plaza} /></mesh>
      <mesh position={[0, 0.033, 0]} receiveShadow><cylinderGeometry args={[r, r, 0.066, 48]} /><meshStandardMaterial color={c.road} roughness={0.95} /></mesh>
    </group>
  )
}
