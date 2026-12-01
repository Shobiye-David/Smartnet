export type Theme = 'light' | 'dark'
export type View = 'technical' | 'expressive'

// Plain-language names for the network's places. Technical view keeps the engineering codes (GW, C1, D2...).
export const FRIENDLY: Record<string, string> = {
  GW: 'Internet Gateway', C1: 'North Interchange', C2: 'Central Interchange', C3: 'South Interchange',
  D1: 'Hilltop Hub', D2: 'Central Hub', D3: 'Harbour Hub', A1: 'Campus', A2: 'Downtown', SRV: 'Data Centre',
}
export const roadName = (link: string) => link.split('-').map(p => FRIENDLY[p] ?? p).join(' to ')

// Each kind of traffic travels as a different vehicle.
export const VEHICLE: Record<string, 'bus' | 'van' | 'truck' | 'car' | 'bike'> = {
  'Video call': 'bus', Streaming: 'van', Backup: 'truck', 'Web browsing': 'car',
  'Cloud sync': 'truck', 'API traffic': 'bike', 'Presenter laptop (live)': 'car',
}

export const WORDS = {
  technical: { mode: ['Traditional routing', 'SmartNet'], loss: 'Packet loss', delay: 'Delay', thr: 'Throughput', jam: 'Congested links', prio: 'Priority traffic delivered', busy: 'Busy links', share: 'Bandwidth sharing', surge: 'Surge traffic', fail: 'Fail link C2–D2', clear: 'Clear events' },
  expressive: { mode: ['Traditional routing', 'SmartNet'], loss: 'Traffic lost', delay: 'Travel time', thr: 'Traffic delivered', jam: 'Jammed roads', prio: 'Important traffic delivered', busy: 'Busy roads', share: 'Who gets the road', surge: 'Rush hour', fail: 'Close central road', clear: 'Reopen and calm' },
} as const
