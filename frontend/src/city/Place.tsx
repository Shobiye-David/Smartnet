import { useMemo } from 'react'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import type { TopoNode } from '../api'
import { FRIENDLY } from '../names'
import { BUILDINGS, PROPS } from './assets'
import { Model } from './Model'
import { rnd, type Pal } from './palette'

function windows(cols: number, rows: number, seed: number, c: Pal, dark: boolean, lit: boolean) {
  const cv = document.createElement('canvas')
  cv.width = cols * 16; cv.height = rows * 20
  const g = cv.getContext('2d')!
  g.fillStyle = lit ? '#000' : c.wall
  g.fillRect(0, 0, cv.width, cv.height)
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const on = rnd(seed + x * 7.1 + y * 13.7) > 0.45
    if (lit && !(dark && on)) continue
    g.fillStyle = lit ? c.glass : dark ? '#1b232b' : c.glass
    g.fillRect(x * 16 + 3, y * 20 + 4, 10, 12)
  }
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function Tower({ w, h, d, c, dark, seed }: { w: number; h: number; d: number; c: Pal; dark: boolean; seed: number }) {
  const cols = Math.max(2, Math.round(w * 4)), rows = Math.max(2, Math.round(h * 3.5))
  const map = useMemo(() => windows(cols, rows, seed, c, dark, false), [cols, rows, seed, c, dark])
  const em = useMemo(() => (dark ? windows(cols, rows, seed, c, dark, true) : null), [cols, rows, seed, c, dark])
  return (
    <mesh position={[0, h / 2 + 0.08, 0]} castShadow receiveShadow>
      <boxGeometry args={[w, h, d]} />
      {[0, 1, 4, 5].map(i => <meshStandardMaterial key={i} attach={`material-${i}`} map={map} emissive="#ffffff" emissiveMap={em ?? undefined} emissiveIntensity={dark ? 1 : 0} roughness={0.7} />)}
      {[2, 3].map(i => <meshStandardMaterial key={i} attach={`material-${i}`} color={c.roof} />)}
    </mesh>
  )
}

function Tree({ x, z, s = 1, c }: { x: number; z: number; s?: number; c: Pal }) {
  return (
    <group position={[x, 0.05, z]} scale={s}>
      <Model spec={PROPS.tree} fallback={<>
        <mesh position={[0, 0.12, 0]} castShadow><cylinderGeometry args={[0.03, 0.04, 0.24, 6]} /><meshStandardMaterial color="#6b4f3a" /></mesh>
        <mesh position={[0, 0.42, 0]} castShadow><coneGeometry args={[0.18, 0.5, 8]} /><meshStandardMaterial color={c.tree} /></mesh>
      </>} />
    </group>
  )
}

// The building stands beside the junction on its own paved lot, facing it, so it never sits on the road.
export function Place({ n, c, dark, away }: { n: TopoNode; c: Pal; dark: boolean; away: THREE.Vector3 }) {
  const seed = n.id * 31 + 7
  const gw = n.kind === 'gateway'
  const spec = BUILDINGS[n.kind] ?? BUILDINGS.default
  const side = new THREE.Vector3(-away.z, 0, away.x).normalize().multiplyScalar(1.3)
  const yaw = Math.atan2(-away.x, -away.z)
  const h = gw ? 2.6 : n.kind === 'server' ? 1.2 : 1.5
  return (
    <group>
      <mesh position={[away.x, 0.02, away.z]} receiveShadow><cylinderGeometry args={[1.05, 1.05, 0.04, 32]} /><meshStandardMaterial color={c.plaza} /></mesh>
      <group position={[away.x, 0.04, away.z]} rotation={[0, yaw, 0]}>
        <Model spec={spec} glow={dark} fallback={<Tower w={0.9} h={h} d={0.9} c={c} dark={dark} seed={seed} />} />
      </group>
      <Tree x={away.x + side.x} z={away.z + side.z} s={1 + rnd(seed) * 0.4} c={c} />
      <Tree x={away.x - side.x} z={away.z - side.z} s={0.9 + rnd(seed + 1) * 0.4} c={c} />
      <Html position={[away.x, h + 0.9, away.z]} center style={{ pointerEvents: 'none' }}><span className="node-label">{FRIENDLY[n.name] ?? n.name}</span></Html>
    </group>
  )
}
