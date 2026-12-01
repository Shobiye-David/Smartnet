export type Auth = { token: string; username: string; role: 'admin' | 'viewer' }
export type TopoNode = { id: number; name: string; kind: string; x: number; y: number; z: number }
export type TopoLink = { id: number; a: number; b: number; capacity: number; name: string }
export type TopoFlow = { id: number; app: string; src: number; dst: number; priority: number; base_demand: number }
export type Topology = { nodes: TopoNode[]; links: TopoLink[]; flows?: TopoFlow[] }
export type Level = 'Low' | 'Medium' | 'High'
export type LinkLive = { id: number; name: string; status: 'active' | 'failed'; load_ratio: number; congestion: Level; packet_loss_pct: number; throughput_mbps: number; queue_len: number; capacity: number }
export type FlowLive = { id: number; app: string; priority: number; src: string; path_links: number[] | null; delivered_pct: number; demand: number; allocated: number; base_demand?: number }
export type Metrics = {
  throughput_mbps: number; delay_ms: number; packet_loss_pct: number
  congested_links: number; priority_delivered_pct: number; demand_mbps: number
}
export type Snapshot = { tick: number; mode: 'normal' | 'smartnet'; source: string; metrics: Metrics; links: LinkLive[]; flows: FlowLive[]; live?: { mbps: number; rtt_ms: number | null } }
export type ReplayFrame = { tick: number; metrics: Metrics; links: LinkLive[]; flows: FlowLive[]; mode?: 'normal' | 'smartnet'; source?: string }
export type CompareSide = { frames: ReplayFrame[]; series: Metrics[]; average: Metrics; peak: Metrics }
export type CompareResult = { scenario: string; ticks: number; normal: CompareSide; smartnet: CompareSide }
export type SessionState = { active: boolean; running: boolean; mode: string; scenario: string; source: string; tick: number; model: string; measurementOwner?: string | null; measurementFresh?: boolean; measurementProvider?: 'self' | 'admin' | 'synthetic' }
export type ScenarioOption = { name: string; description: string }

// Provider lookup: the browser cannot know its ISP, so this asks a public IP service (it sees your public IP).
export async function detectProvider(): Promise<string | null> {
  try { const c = sessionStorage.getItem('sn-isp'); if (c) return c } catch { /* ignore */ }
  const tries: [string, (j: any) => string | null][] = [
    ['https://ipwho.is/', j => (j.success === false ? null : [j.connection?.isp || j.connection?.org, j.city].filter(Boolean).join(' · ') || null)],
    ['https://ipapi.co/json/', j => (j.error ? null : [j.org, j.city].filter(Boolean).join(' · ') || null)],
  ]
  for (const [url, pick] of tries) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000) })
      const s = pick(await r.json())
      if (s) { try { sessionStorage.setItem('sn-isp', s) } catch { /* ignore */ } return s }
    } catch { /* try the next service */ }
  }
  return null
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function call<T>(path: string, o: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const r = await fetch(path, {
    method: o.method ?? 'GET',
    headers: { ...(o.body ? { 'Content-Type': 'application/json' } : {}), ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  })
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new ApiError(r.status, data?.error ?? data?.detail ?? `Request failed (${r.status}). Is the backend running?`)
  return data as T
}
