import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import type { Level } from '../api'
import { PROPS } from './assets'
import { Model } from './Model'
import { LANE, LEVEL, MED, TOLL_ISLAND, halfOf, type Pal } from './palette'

const ISLAND_H = 0.14

// Boom barrier: stays up while the road is open, drops when the road is closed. Eased, not linear.
function Arm({ x, z, s, open, dk }: { x: number; z: number; s: number; open: boolean; dk: boolean }) {
  const g = useRef<THREE.Group>(null)
  useFrame((_, dt) => {
    const t = open ? -s * 1.35 : 0, k = 1 - Math.exp(-dt * 6)
    if (g.current) g.current.rotation.x += (t - g.current.rotation.x) * k
  })
  return (
    <group ref={g} position={[x, 0.34, z]}>
      <mesh position={[0, 0, s * 0.18]} castShadow><boxGeometry args={[0.035, 0.035, 0.36]} /><meshStandardMaterial color="#f4f6f8" emissive="#c8432f" emissiveIntensity={dk ? 0.25 : 0} /></mesh>
      {[0.06, 0.18, 0.3].map(o => <mesh key={o} position={[0, 0.001, s * o]}><boxGeometry args={[0.037, 0.037, 0.05]} /><meshStandardMaterial color="#c8432f" /></mesh>)}
    </group>
  )
}

function Booth({ w, c }: { w: number; c: Pal }) {
  return (
    <group>
      <mesh position={[0, 0.17, 0]} castShadow><boxGeometry args={[0.5, 0.34, w]} /><meshStandardMaterial color={c.booth} /></mesh>
      <mesh position={[0, 0.22, 0]}><boxGeometry args={[0.36, 0.11, w + 0.012]} /><meshStandardMaterial color="#1b2733" roughness={0.3} /></mesh>
      <mesh position={[0, 0.355, 0]} castShadow><boxGeometry args={[0.56, 0.03, w + 0.06]} /><meshStandardMaterial color={c.brand} /></mesh>
    </group>
  )
}

// A toll plaza spans one road end: a raised island between every pair of lanes (median included) carrying a booth,
// a boom barrier on every lane, a canopy with a signal per lane. Lights follow live congestion; red = road closed.
export function TollPlaza({ lanes, len, level, failed, dk, c }: { lanes: number; len: number; level?: Level; failed: boolean; dk: boolean; c: Pal }) {
  const half = halfOf(lanes)
  const lamp = failed ? '#c8432f' : level ? LEVEL[level] : '#2e8b6a'
  const islands: { z: number; w: number }[] = [{ z: 0, w: MED * 2 }]
  const laneRows: { z: number; pivot: number; s: number }[] = []
  for (const s of [-1, 1]) for (let k = 0; k < lanes; k++) {
    if (k > 0) islands.push({ z: s * (MED + k * LANE), w: TOLL_ISLAND })
    laneRows.push({ z: s * (MED + (k + 0.5) * LANE), pivot: s * (MED + k * LANE + (k > 0 ? TOLL_ISLAND / 2 : 0)), s })
  }
  const roofW = half * 2 + 0.5
  return (
    <group>
      {islands.map(i => (
        <group key={i.z} position={[0, 0, i.z]}>
          <mesh position={[0, ISLAND_H / 2, 0]} castShadow receiveShadow><boxGeometry args={[len, ISLAND_H, i.w]} /><meshStandardMaterial color={c.median} /></mesh>
          {[-1, 1].map(e => <mesh key={e} position={[e * (len / 2 - 0.05), ISLAND_H + 0.004, 0]}><boxGeometry args={[0.1, 0.008, i.w]} /><meshStandardMaterial color={c.gold} /></mesh>)}
          <group position={[0, ISLAND_H, 0]}><Model spec={PROPS.booth} fallback={<Booth w={Math.max(0.1, i.w - 0.03)} c={c} />} /></group>
        </group>
      ))}
      {laneRows.map(r => <Arm key={r.z} x={0} z={r.pivot} s={r.s} open={!failed} dk={dk} />)}
      <group position={[0, 1.22, 0]}>
        <Model spec={PROPS.sign} fallback={
          <group>
            <mesh position={[0, 0.16, 0]} castShadow><boxGeometry args={[0.025, 0.32, 0.025]} /><meshStandardMaterial color="#66717c" /></mesh>
            <mesh position={[0, 0.38, 0]} castShadow><boxGeometry args={[0.42, 0.2, 0.035]} /><meshStandardMaterial color="#26734d" /></mesh>
          </group>
        } />
      </group>
      <group position={[0, 1.18, 0]}>
        <mesh castShadow><boxGeometry args={[0.7, 0.07, roofW]} /><meshStandardMaterial color={c.canopy} /></mesh>
        {[-1, 1].map(e => <mesh key={e} position={[e * 0.35, -0.01, 0]}><boxGeometry args={[0.02, 0.1, roofW]} /><meshStandardMaterial color={c.brand} emissive={c.brand} emissiveIntensity={dk ? 0.9 : 0.1} /></mesh>)}
        {laneRows.map(r => <mesh key={r.z} position={[0, -0.06, r.z]}><boxGeometry args={[0.12, 0.04, 0.12]} /><meshStandardMaterial color={lamp} emissive={lamp} emissiveIntensity={dk ? 1.6 : 0.8} /></mesh>)}
      </group>
      {[-1, 1].map(s => <mesh key={s} position={[0, 0.6, s * (half + 0.2)]} castShadow><boxGeometry args={[0.1, 1.2, 0.1]} /><meshStandardMaterial color={c.canopy} /></mesh>)}
    </group>
  )
}
