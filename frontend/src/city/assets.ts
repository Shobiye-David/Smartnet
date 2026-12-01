import type { Spec } from './Model'
import { VEH_W } from './palette'

const glb = (kit: string, file: string) => `/models/${kit}/Models/GLB%20format/${file}`
const FORWARD = Math.PI / 2

// `size` is the longest horizontal side (or height for `by: 'height'`). The Kenney
// vehicles face +Z, so rotate them onto the road's +X axis. Empty vehicle slots
// deliberately use the procedural shapes.
export const VEHICLES: Record<'car' | 'van' | 'truck' | 'bus' | 'bike', Spec[]> = {
  car: [
    { url: glb('cars', 'sedan.glb'), size: 0.77, yaw: FORWARD, width: VEH_W },
    { url: glb('cars', 'hatchback-sports.glb'), size: 0.76, yaw: FORWARD, width: VEH_W },
    { url: glb('cars', 'suv.glb'), size: 0.78, yaw: FORWARD, width: VEH_W },
  ],
  van: [{ url: glb('cars', 'van.glb'), size: 0.75, yaw: FORWARD, width: VEH_W }],
  truck: [{ url: glb('cars', 'truck.glb'), size: 0.82, yaw: FORWARD, width: VEH_W }],
  bus: [],
  bike: [],
}

// Kenney building fronts face +Z. Place.tsx turns each building toward its junction.
export const BUILDINGS: Record<string, Spec> = {
  gateway: { url: glb('buildings', 'building-skyscraper-d.glb'), size: 4, by: 'height' },
  server: { url: glb('buildings', 'building-n.glb'), size: 1.55, by: 'height' },
  default: { url: glb('buildings', 'building-l.glb'), size: 1.6, by: 'height' },
}

// The road kit has no booth; TollPlaza keeps its procedural booth when this is unset.
export const PROPS: Record<'tree' | 'light' | 'cone' | 'sign', Spec> & { booth?: Spec } = {
  tree: { url: glb('props', 'tree-large.glb'), size: 2, by: 'height' },
  light: { url: glb('roads', 'light-curved.glb'), size: 2.2, by: 'height' },
  cone: { url: glb('roads', 'construction-cone.glb'), size: 0.28, by: 'height' },
  sign: { url: glb('roads', 'sign-highway.glb'), size: 0.55, by: 'height' },
}
