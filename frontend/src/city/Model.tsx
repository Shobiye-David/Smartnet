import { Component, Suspense, useMemo, type ReactNode } from 'react'
import { useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js'

// `width` (vehicles): the model is squeezed sideways if it is wider than this, so it fits a toll lane.
export type Spec = { url: string; size: number; by?: 'length' | 'height'; yaw?: number; width?: number }

// Set VITE_USE_GLB=false to force the procedural look (handy when comparing or debugging).
const USE_GLB = import.meta.env.VITE_USE_GLB !== 'false'

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(e: unknown) { if (import.meta.env.DEV) console.warn('[city] GLB unavailable, using fallback:', (e as Error)?.message) }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

// Kenney buildings paint their windows in the blue cells of one shared colour palette. For the night view we make a
// second picture of that palette: black everywhere except those blue cells, which glow warm. Used as the emissive map.
const windowMaps = new WeakMap<object, THREE.CanvasTexture>()
function windowGlow(map: THREE.Texture): THREE.CanvasTexture | null {
  const img = map.image as CanvasImageSource & { width: number; height: number }
  if (!img || !img.width) return null
  const cached = windowMaps.get(img); if (cached) return cached
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height
  const g = cv.getContext('2d', { willReadFrequently: true })!
  g.drawImage(img, 0, 0)
  const d = g.getImageData(0, 0, cv.width, cv.height), p = d.data
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], gr = p[i + 1], b = p[i + 2]
    const glass = b > 200 && b - r > 40 && gr > r + 20       // light or mid blue (not purple, not grey)
    p[i] = glass ? 255 : 0; p[i + 1] = glass ? 255 : 0; p[i + 2] = glass ? 255 : 0
  }
  g.putImageData(d, 0, 0)
  const t = new THREE.CanvasTexture(cv)
  t.colorSpace = THREE.SRGBColorSpace
  windowMaps.set(img, t)
  return t
}
function lightWindows(root: THREE.Object3D) {
  const lit = (src: THREE.Material) => {
    const mat = (src as THREE.MeshStandardMaterial).clone(), map = mat.map
    const em = map && windowGlow(map)
    if (!map || !em) return mat
    const t = em.clone()                       // own texture object, same picture; copy the map's UV transform
    t.offset.copy(map.offset); t.repeat.copy(map.repeat); t.center.copy(map.center); t.rotation = map.rotation
    t.flipY = map.flipY; t.wrapS = map.wrapS; t.wrapT = map.wrapT; t.channel = map.channel; t.needsUpdate = true
    mat.emissiveMap = t; mat.emissive = new THREE.Color('#ffc766'); mat.emissiveIntensity = 1.5
    return mat
  }
  root.traverse(o => {
    const m = o as THREE.Mesh
    if (m.isMesh) m.material = Array.isArray(m.material) ? m.material.map(lit) : lit(m.material)
  })
}

// Loads once (drei caches by url), clones per instance, then centres, grounds and scales the clone to spec.size.
function Glb({ spec, glow }: { spec: Spec; glow?: boolean }) {
  const { scene } = useGLTF(spec.url)
  const obj = useMemo(() => {
    const c = clone(scene)
    c.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
    if (glow) lightWindows(c)
    const box = new THREE.Box3().setFromObject(c), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
    c.position.set(-mid.x, -box.min.y, -mid.z)
    const g = new THREE.Group()
    g.add(c)
    const k = spec.size / ((spec.by === 'height' ? size.y : Math.max(size.x, size.z)) || 1)
    g.scale.setScalar(k)
    if (spec.width) {
      const axis = size.x < size.z ? 'x' : 'z', f = Math.min(1, spec.width / ((axis === 'x' ? size.x : size.z) * k || 1))
      c.scale[axis] = f; c.position[axis] = -mid[axis] * f
    }
    g.rotation.y = spec.yaw ?? 0
    return g
  }, [scene, spec, glow])
  return <primitive object={obj} />
}

/** Shows `fallback` while the GLB loads, and for good if it is missing or broken. */
export function Model({ spec, fallback, glow }: { spec?: Spec; fallback: ReactNode; glow?: boolean }) {
  if (!spec || !USE_GLB) return <>{fallback}</>
  return <Boundary fallback={fallback}><Suspense fallback={fallback}><Glb spec={spec} glow={glow} /></Suspense></Boundary>
}
