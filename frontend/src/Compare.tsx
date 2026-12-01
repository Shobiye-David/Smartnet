import { useEffect, useRef, useState } from 'react'
import { call, type CompareResult, type ReplayFrame, type Topology } from './api'
import { WORDS, type View } from './names'
import Scene from './Scene'
import CityScene from './CityScene'

// Replay: the SAME traffic (same seed) runs through both routing methods, so the difference is fair.
type Scen = { name: string; description: string }
const NB = '\u00A0'
const ROWS = [
  { k: 'packet_loss_pct', w: 'loss', fmt: (v: number) => `${v.toFixed(1)}${NB}%`, lowerBetter: true },
  { k: 'delay_ms', w: 'delay', fmt: (v: number) => `${v.toFixed(1)}${NB}ms`, lowerBetter: true },
  { k: 'throughput_mbps', w: 'thr', fmt: (v: number) => `${Math.round(v)}${NB}Mbps`, lowerBetter: false },
  { k: 'congested_links', w: 'jam', fmt: (v: number) => v.toFixed(1), lowerBetter: true },
  { k: 'priority_delivered_pct', w: 'prio', fmt: (v: number) => `${Math.round(v)}${NB}%`, lowerBetter: false },
] as const

function change(n: number, s: number, lowerBetter: boolean) {
  if (Math.abs(n) < 1e-9) return '—'
  const pct = ((s - n) / n) * 100
  if (Math.abs(pct) < 1) return 'about the same'
  const better = lowerBetter ? s < n : s > n
  return `${Math.abs(pct).toFixed(0)}%${NB}${pct < 0 ? 'lower' : 'higher'} · ${better ? 'better' : 'worse'}`
}

function Chart({ a, b, cursor }: { a: number[]; b: number[]; cursor: number }) {
  const W = 520, H = 150, P = 28
  const max = Math.max(1, ...a, ...b)
  const pts = (v: number[]) => v.map((y, i) => `${P + (i / Math.max(1, v.length - 1)) * (W - 2 * P)},${H - P - (y / max) * (H - 2 * P)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Packet loss over time for both routing methods">
      <line className="axis" x1={P} y1={H - P} x2={W - P} y2={H - P} />
      <line className="axis" x1={P} y1={P - 8} x2={P} y2={H - P} />
      <text x={P + 6} y={P - 2}>{max.toFixed(0)}{NB}% lost</text>
      <text x={W - P} y={H - 8} textAnchor="end">time → {a.length}{NB}s</text>
      <polyline className="ln normal" points={pts(a)} />
      <polyline className="ln smart" points={pts(b)} />
      <line className="replay-cursor" x1={P + cursor / Math.max(1, a.length - 1) * (W - 2 * P)} x2={P + cursor / Math.max(1, a.length - 1) * (W - 2 * P)} y1={P - 6} y2={H - P} />
    </svg>
  )
}

export default function Compare({ token, view, open, onClose }: { token: string; view: View; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const W = WORDS[view]
  const [scen, setScen] = useState<Scen[]>([])
  const [name, setName] = useState('surge')
  const [res, setRes] = useState<CompareResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [topo, setTopo] = useState<Topology | null>(null)
  const [replay, setReplay] = useState(false)
  const [replayView, setReplayView] = useState<View>(view)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [frame, setFrame] = useState(0)
  const hasFrames = !!res && ['normal', 'smartnet'].every(mode => Array.isArray(res[mode as 'normal' | 'smartnet']?.frames) && res[mode as 'normal' | 'smartnet'].frames.length > 0)

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  useEffect(() => {
    if (open && scen.length === 0) call<Scen[]>('/api/scenarios', { token }).then(setScen).catch(() => { /* the default option still works */ })
    if (open && !topo) call<Topology>('/api/topology', { token }).then(setTopo).catch(() => setErr('Could not load the network topology.'))
  }, [open, token, scen.length, topo])

  useEffect(() => { setReplayView(view) }, [view])
  useEffect(() => {
    if (!playing || !res) return
    const timer = window.setInterval(() => setFrame(i => Math.min(res.ticks - 1, i + speed)), 1000)
    return () => window.clearInterval(timer)
  }, [playing, speed, res])
  useEffect(() => { if (res && frame >= res.ticks - 1) setPlaying(false) }, [frame, res])

  const run = async () => {
    setBusy(true); setErr('')
    try {
      const raw = await call<any>('/api/compare', { method: 'POST', token, body: { scenario: name, ticks: 300, seed: 42, source: 'synthetic' } })
      const normalize = (side: any) => ({
        ...side,
        frames: Array.isArray(side?.frames) ? side.frames : [],
        series: Array.isArray(side?.series) ? side.series : [],
        peak: side?.peak ?? Object.fromEntries(Object.keys(side?.average ?? {}).map(k => [k, Math.max(0, ...(side?.series ?? []).map((m: any) => Number(m[k]) || 0))])),
      })
      const result = { ...raw, normal: normalize(raw?.normal), smartnet: normalize(raw?.smartnet) } as CompareResult
      const replayReady = result.normal.frames.length > 0 && result.smartnet.frames.length > 0
      setRes(result); setFrame(0); setPlaying(replayReady); setReplay(replayReady)
      setErr(replayReady ? '' : 'Comparison data loaded, but replay frames are missing. Restart the Python engine and try again.')
    }
    catch (e) { setErr(e instanceof Error ? e.message : 'Could not run the comparison. Is the engine running?') }
    finally { setBusy(false) }
  }

  return (
    <dialog ref={ref} className={`compare${replay ? ' replay-open' : ''}`} aria-labelledby="cmp-title" onClose={onClose} onClick={e => { if (e.target === ref.current) onClose() }}>
      <div className="cmp-head">
        <h2 id="cmp-title">Same traffic, two routing methods</h2>
        <button className="ghost" onClick={() => { setPlaying(false); onClose() }}>Close</button>
      </div>
      <p className="muted">Both runs replay identical traffic for 300 simulated seconds, so any difference comes from how traffic is routed.</p>
      <div className="cmp-controls">
        <label>Situation
          <select value={name} onChange={e => setName(e.target.value)}>
            {(scen.length ? scen : [{ name: 'surge', description: 'Calm, then a big traffic surge' }]).map(s => <option key={s.name} value={s.name}>{s.description}</option>)}
          </select>
        </label>
        <button className="primary" onClick={() => void run()} disabled={busy}>{busy ? 'Running…' : res ? 'Run again' : 'Run comparison'}</button>
      </div>
      <p className="error" role="alert">{err}</p>
      {res && <div className="cmp-out">
        {hasFrames && <button className="primary replay-launch" onClick={() => { setReplay(true); setFrame(0); setPlaying(true) }}>Watch replay</button>}
        {replay && hasFrames && topo && <>
          <div className="seg replay-toggle" role="group" aria-label="Replay view">
            {(['expressive', 'technical'] as const).map(v => <button key={v} aria-pressed={replayView === v} onClick={() => setReplayView(v)}>{v === 'expressive' ? 'Expressive' : 'Technical'}</button>)}
          </div>
          <div className="replay-scenes">{(['normal', 'smartnet'] as const).map(mode => {
            const f: ReplayFrame | undefined = res[mode].frames[frame]
            const snap = f ? { ...f, mode, source: 'synthetic' as const } : null
            return <section className="replay-side" key={mode}>
              <h3>{mode === 'normal' ? WORDS[replayView].mode[0] : WORDS[replayView].mode[1]}</h3>
              <div className="replay-canvas">{snap && (replayView === 'expressive' ? <CityScene topo={topo} snap={snap} dark={document.documentElement.dataset.theme === 'dark'} reducedQuality /> : <Scene topo={topo} snap={snap} dark={document.documentElement.dataset.theme === 'dark'} reducedQuality />)}</div>
              {f && <p className="replay-stats">Delay {f.metrics.delay_ms.toFixed(1)} ms · Loss {f.metrics.packet_loss_pct.toFixed(1)}% · Throughput {Math.round(f.metrics.throughput_mbps)} Mbps · Jammed roads {f.metrics.congested_links}<br /><span>{name === 'surge' ? 'Surge from 80 s to 220 s' : name === 'failure' ? 'C2-D2 failure from 100 s to 220 s' : name === 'fluctuation' ? 'Capacity fluctuation throughout' : `${name[0].toUpperCase()}${name.slice(1)} demand`}</span></p>}
            </section>
          })}</div>
          <div className="replay-controls">
            <button onClick={() => { setFrame(0); setPlaying(true) }}>Restart</button><button onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
            <select aria-label="Replay speed" value={speed} onChange={e => setSpeed(Number(e.target.value))}>{[1, 2, 4].map(s => <option key={s} value={s}>{s}x</option>)}</select>
            <input aria-label="Replay time" type="range" min={0} max={res.ticks - 1} value={frame} onChange={e => { setFrame(Number(e.target.value)); setPlaying(false) }} />
            <span>{frame}s / {res.ticks}s</span>
          </div>
        </>}
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Result</th><th scope="col">{W.mode[0]} avg.</th><th scope="col">Peak</th><th scope="col">{W.mode[1]} avg.</th><th scope="col">Peak</th><th scope="col">Change</th></tr></thead>
            <tbody>
              {ROWS.map(r => {
                const n = res.normal.average[r.k], s = res.smartnet.average[r.k]
                return <tr key={r.k}><th scope="row">{W[r.w]}</th><td>{r.fmt(n)}</td><td>{r.fmt(res.normal.peak[r.k])}</td><td>{r.fmt(s)}</td><td>{r.fmt(res.smartnet.peak[r.k])}</td><td>{change(n, s, r.lowerBetter)}</td></tr>
              })}
            </tbody>
          </table>
        </div>
        <Chart a={res.normal.series.map(m => m.packet_loss_pct)} b={res.smartnet.series.map(m => m.packet_loss_pct)} cursor={frame} />
        <p className="legend small">
          <span><svg width="28" height="8" aria-hidden="true"><line className="ln normal" x1="0" y1="4" x2="28" y2="4" /></svg>{W.mode[0]} (dashed)</span>
          <span><svg width="28" height="8" aria-hidden="true"><line className="ln smart" x1="0" y1="4" x2="28" y2="4" /></svg>{W.mode[1]} (solid)</span>
        </p>
      </div>}
    </dialog>
  )
}
