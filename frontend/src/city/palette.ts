import * as THREE from 'three'
import type { TopoNode } from '../api'

export const LEVEL = { Low: '#2e8b6a', Medium: '#d9902b', High: '#c8432f' } as const

export const PAL = {
  light: { land: '#cfdccf', road: '#4d5964', line: '#f1f4f6', gold: '#e3b341', wall: '#eef1f4', glass: '#9db4c6', roof: '#c9d1d8', plaza: '#b9c4cc', tree: '#5f9a6a', median: '#8c98a2', booth: '#f4f6f8', canopy: '#e9eef2', brand: '#3d68e8' },
  dark: { land: '#16202a', road: '#56626f', line: '#e3e9ef', gold: '#e0b13c', wall: '#3b4857', glass: '#f0cf7a', roof: '#2c3642', plaza: '#46525e', tree: '#3f7a58', median: '#6f7c88', booth: '#cfd8df', canopy: '#aeb9c2', brand: '#3d68e8' },
}
export type Pal = typeof PAL.light

// Road cross-section (world units, symmetric about the centreline, traffic keeps right):
//   | sidewalk | edge | lane … lane | median | lane … lane | edge | sidewalk |
export const LANE = 0.58 // wide enough for a 0.38-wide vehicle to clear the toll islands with a hand's breadth either side
export const MED = 0.14
export const WALK = 0.36
export const PER = 6 // spawn still caps shared building approaches at four arriving and three departing vehicles
export const SPEED = 2.2
export const Y_ROAD = 0.06

export const lanesOf = (cap: number) => (cap >= 1000 ? 3 : cap >= 600 ? 2 : 1)
export const halfOf = (lanes: number) => MED + lanes * LANE
export const plazaLen = (L: number, ra: number, rb: number) => Math.max(0.9, Math.min(1.5, (L - ra - rb) * 0.22))
// The toll plaza sits in the middle of the visible stretch of road (between the two junction pads), so the plazas of
// roads that meet at a junction are never beside each other. Distance is measured from the road's `a` end.
export const plazaDist = (L: number, ra: number, rb: number) => (L + ra - rb) / 2
// Vehicles stop this far from the plaza centre when the road is closed (the red/white bars stand just in front).
export const stopOff = (pl: number) => pl / 2 + 0.55
export const TOLL_ISLAND = 0.14   // width of the raised islands between lanes
export const TOLL_V = 0.8         // vehicles roll through the plaza at this speed (world units / s)
export const VEH_W = 0.38         // widest a vehicle may be (models are squeezed to this if wider)
export const P = (n: TopoNode) => new THREE.Vector3(n.x, 0, n.y * 0.9)
export const rnd = (s: number) => { const x = Math.sin(s) * 10000; return x - Math.floor(x) }
