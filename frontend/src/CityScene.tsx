import { useMemo, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import type { Snapshot, Topology } from './api'
import { PAL } from './city/palette'
import { buildLayout } from './city/layout'
import { Junction, Road } from './city/Road'
import { Place } from './city/Place'
import { Fleet } from './city/Vehicles'

// Expressive view. Layers, bottom to top: land → junction pads → roads (asphalt, median, kerbs, lamps) →
// toll plazas (islands, booths, barriers, canopy) → buildings → vehicles. Each layer lives in src/city/.
export default function CityScene({ topo, snap, dark, reducedQuality = false }: { topo: Topology; snap: Snapshot | null; dark: boolean; reducedQuality?: boolean }) {
  const c = PAL[dark ? 'dark' : 'light']
  const [auto, setAuto] = useState(true)
  const reduce = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  const layout = useMemo(() => buildLayout(topo), [topo])
  const { pos, radius, away } = layout
  const k = window.innerWidth < 900 ? 1.7 : 1

  return (
    <Canvas shadows={!reducedQuality} dpr={reducedQuality ? 1 : [1, 2]} camera={{ position: [11 * k, 12 * k, 17 * k], fov: 38 }}>
      <color attach="background" args={[c.land]} />
      <fog attach="fog" args={[c.land, 34, 72]} />
      <hemisphereLight args={[dark ? '#6c7f99' : '#ffffff', c.land, dark ? 0.95 : 0.85]} />
      <directionalLight position={[8, 14, 6]} intensity={dark ? 1.1 : 1.3} castShadow={!reducedQuality} shadow-mapSize={[reducedQuality ? 512 : 2048, reducedQuality ? 512 : 2048]}
        shadow-camera-left={-18} shadow-camera-right={18} shadow-camera-top={14} shadow-camera-bottom={-14} shadow-camera-near={1} shadow-camera-far={50} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow><planeGeometry args={[140, 90]} /><meshStandardMaterial color={c.land} /></mesh>

      {topo.nodes.map(n => <group key={`j${n.id}`} position={pos.get(n.id)}><Junction r={radius.get(n.id)!} c={c} /></group>)}
      {topo.links.map(l => {
        const a = pos.get(l.a)!, b = pos.get(l.b)!, d = b.clone().sub(a)
        return (
          <group key={l.id} position={a.clone().add(b).multiplyScalar(0.5)} rotation={[0, -Math.atan2(d.z, d.x), 0]}>
            <Road L={d.length()} ra={radius.get(l.a)!} rb={radius.get(l.b)!} pd={layout.plaza.get(l.id)!} link={l} snap={snap} c={c} dk={dark} />
          </group>
        )
      })}
      {topo.nodes.map(n => <group key={`p${n.id}`} position={pos.get(n.id)}><Place n={n} c={c} dark={dark} away={away.get(n.id)!} /></group>)}
      {snap && <Fleet topo={topo} snap={snap} layout={layout} />}

      <OrbitControls makeDefault enableDamping autoRotate={auto && !reduce} autoRotateSpeed={0.35} onStart={() => setAuto(false)}
        target={[-1.5, 0, 0]} maxPolarAngle={Math.PI * 0.47} minDistance={7} maxDistance={64} />
    </Canvas>
  )
}
