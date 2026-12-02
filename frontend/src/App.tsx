import { useCallback, useEffect, useRef, useState } from 'react'
import Scene from './Scene'
import CityScene from './CityScene'
import Compare from './Compare'
import { ModelResults, RunHistory, Sparkline, type HistoryPoint } from './DataScreens'
import { Icon } from './icons'
import { FRIENDLY as _F, VEHICLE, WORDS, roadName, type Theme, type View } from './names'
import { ApiError, call, detectProvider, type Auth, type ScenarioOption, type SessionState, type Snapshot, type Topology } from './api'

const NB = '\u00A0' // non-breaking space between a number and its unit
const pretty = (name: string) => name.replace('-', '–')
const KEY = 'smartnet-auth'
const SCOPE_KEY = 'smartnet-simulation-scope'
const initScope = (): 'shared' | 'private' => {
  try { return sessionStorage.getItem(SCOPE_KEY) === 'private' ? 'private' : 'shared' } catch { return 'shared' }
}
const isConnectionEstimate = (app: string) => app.startsWith('Browser connection estimate') || app === 'Presenter laptop (live)'
function bandwidthRows(flows: Snapshot['flows']) {
  const groups = new Map<string, Snapshot['flows']>()
  for (const flow of flows) {
    const key = `${flow.app}:${flow.priority}`
    groups.set(key, [...(groups.get(key) ?? []), flow])
  }
  return [...groups.values()].map(group => {
    const flow = group[0]
    const total = group.reduce((sum, f) => sum + Math.max(0, f.demand), 0)
    const delivered = total > 0 ? group.reduce((sum, f) => sum + Math.max(0, f.demand) * f.delivered_pct, 0) / total : flow.delivered_pct
    return { flow, delivered }
  })
}
const initTheme = (): Theme => {
  try { const s = localStorage.getItem('sn-theme'); if (s === 'light' || s === 'dark') return s } catch { /* ignore */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
const initView = (): View => { try { return localStorage.getItem('sn-view') === 'technical' ? 'technical' : 'expressive' } catch { return 'expressive' } }
void _F

function loadAuth(): Auth | null {
  try { return JSON.parse(sessionStorage.getItem(KEY) || 'null') } catch { return null }
}

function Login({ onAuth }: { onAuth: (a: Auth) => void }) {
  const [u, setU] = useState('')
  const [p, setP] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (path: string, body?: unknown) => {
    setBusy(true); setErr('')
    try { onAuth(await call<Auth>(path, { method: 'POST', body })) }
    catch (e) { setErr(e instanceof Error ? e.message : 'Something went wrong. Try again.') }
    finally { setBusy(false) }
  }
  return (
    <main className="login">
      <h1>SmartNet</h1>
      <p className="muted">Machine-learning routing on a simulated network.</p>
      <form onSubmit={e => { e.preventDefault(); if (registering && p !== confirm) { setErr('Passwords do not match.'); return } void go(registering ? '/api/auth/register' : '/api/auth/login', { username: u, password: p }) }}>
        <label>Username<input value={u} onChange={e => setU(e.target.value)} autoComplete="username" minLength={registering ? 3 : undefined} maxLength={50} spellCheck={false} autoFocus required /></label>
        <label>Password<div className="password-field"><input type={showPassword ? 'text' : 'password'} value={p} onChange={e => setP(e.target.value)} autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 8 : undefined} maxLength={72} required /><button className="password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onMouseDown={e => e.preventDefault()} onClick={() => setShowPassword(v => !v)}><Icon n={showPassword ? 'eyeOff' : 'eye'} /></button></div></label>
        {registering && <label>Confirm password<div className="password-field"><input type={showConfirm ? 'text' : 'password'} value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="new-password" minLength={8} maxLength={72} required /><button className="password-toggle" type="button" aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'} aria-pressed={showConfirm} onMouseDown={e => e.preventDefault()} onClick={() => setShowConfirm(v => !v)}><Icon n={showConfirm ? 'eyeOff' : 'eye'} /></button></div></label>}
        <button className="primary" type="submit" disabled={busy}>{busy ? (registering ? 'Creating account…' : 'Signing in…') : (registering ? 'Create account' : 'Sign in')}</button>
      </form>
      <button className="ghost" onClick={() => { setErr(''); setRegistering(v => !v) }} disabled={busy}>{registering ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
      {registering && <p className="muted small">New accounts can view the shared demo and run a private simulation.</p>}
      <p className="error" role="alert">{err}</p>
    </main>
  )
}

function Live({ auth, onLogout, theme, setTheme, view, setView }: { auth: Auth; onLogout: () => void; theme: Theme; setTheme: (t: Theme) => void; view: View; setView: (v: View) => void }) {
  const [topo, setTopo] = useState<Topology | null>(null)
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [session, setSession] = useState<SessionState | null>(null)
  const [scenarios, setScenarios] = useState<ScenarioOption[]>([])
  const [selectedScenario, setSelectedScenario] = useState('normal')
  const [selectedSource, setSelectedSource] = useState<'synthetic' | 'live' | 'admin'>('live')
  const [scope, setScope] = useState<'shared' | 'private'>(initScope)
  const [selectedScope, setSelectedScope] = useState<'shared' | 'private'>(initScope)
  const [adminLinkAvailable, setAdminLinkAvailable] = useState(false)
  const [configBusy, setConfigBusy] = useState(false)
  const trafficPickerRef = useRef<HTMLDetailsElement>(null)
  const [status, setStatus] = useState<'starting' | 'waiting' | 'live' | 'lost'>('starting')
  const [msg, setMsg] = useState('')
  const admin = auth.role === 'admin'
  const token = auth.token
  const sessionBase = scope === 'private' ? '/api/private/session' : '/api/session'
  const canControl = admin || scope === 'private'
  const W = WORDS[view]
  const dark = theme === 'dark'
  const [open, setOpen] = useState(false)
  const [viewerInfoOpen, setViewerInfoOpen] = useState(false)
  const viewerInfoRef = useRef<HTMLDivElement>(null)
  const [cmp, setCmp] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyMetric, setHistoryMetric] = useState<'loss'|'delay'|'delivered'>('loss')
  const [historyPoints, setHistoryPoints] = useState<HistoryPoint[]>([])
  const [eventMarks, setEventMarks] = useState<{tick:number;label:string}[]>([])
  const [provider, setProvider] = useState<string | null | undefined>(undefined)
  useEffect(() => { void detectProvider().then(setProvider) }, [])
  useEffect(() => {
    if (!viewerInfoOpen) return
    const closeOnOutside = (event: PointerEvent) => {
      if (!viewerInfoRef.current?.contains(event.target as Node)) setViewerInfoOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setViewerInfoOpen(false) }
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [viewerInfoOpen])
  useEffect(() => {
    if (!snap) return
    setHistoryPoints(points => [...points, { tick: snap.tick, delay_ms: snap.metrics.delay_ms, packet_loss_pct: snap.metrics.packet_loss_pct, throughput_mbps: snap.metrics.throughput_mbps, congested_links: snap.metrics.congested_links, priority_delivered_pct: snap.metrics.priority_delivered_pct }].slice(-120))
  }, [snap])

  useEffect(() => {
    if (!canControl || session?.source !== 'live' || session.measurementOwner !== auth.username
        || (scope === 'private' && session.measurementProvider !== 'self')) return
    let stopped = false
    let sending = false
    const sendSample = async () => {
      if (sending || stopped) return
      sending = true
      const started = performance.now()
      try {
        const info = (navigator as Navigator & { connection?: { downlink?: number; rtt?: number } }).connection
        const reportedMbps = info?.downlink
        let mbps: number
        let rttMs: number
        if (Number.isFinite(reportedMbps) && reportedMbps! > 0) {
          mbps = reportedMbps!
          rttMs = Number.isFinite(info?.rtt) ? info!.rtt! : 0
        } else {
          const response = await fetch(`${sessionBase}/network-probe?t=${Date.now()}`, {
            cache: 'no-store', headers: { Authorization: `Bearer ${token}` },
          })
          if (!response.ok) throw new Error('The network probe was rejected.')
          const bytes = (await response.arrayBuffer()).byteLength
          const elapsedMs = Math.max(1, performance.now() - started)
          mbps = (bytes * 8) / (elapsedMs * 1000)
          rttMs = elapsedMs
        }
        await call(`${sessionBase}/live-sample`, {
          method: 'POST', token, body: { mbps, rttMs },
        })
      } catch (e) {
        if (!stopped) setMsg(e instanceof Error ? e.message : 'Could not send the admin network measurement.')
      } finally {
        sending = false
      }
    }
    void sendSample()
    const timer = window.setInterval(() => void sendSample(), 10000)
    return () => { stopped = true; window.clearInterval(timer) }
  }, [admin, canControl, auth.username, scope, sessionBase, session?.source, session?.measurementOwner, session?.measurementProvider, token])

  useEffect(() => {
    let stopped = false
    const refresh = async () => {
      try {
        const shared = await call<SessionState>('/api/session/state', { token })
        if (!stopped) setAdminLinkAvailable(shared.active && shared.source === 'live' && shared.measurementFresh === true)
      } catch { if (!stopped) setAdminLinkAvailable(false) }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 10000)
    return () => { stopped = true; window.clearInterval(timer) }
  }, [token])

  useEffect(() => {
    let es: EventSource | undefined
    let dead = false
    ;(async () => {
      try {
        // If this is an older tab without a remembered scope, restore an active
        // viewer-owned run before falling back to the shared demo.
        let rememberedScope: string | null = null
        try { rememberedScope = sessionStorage.getItem(SCOPE_KEY) } catch { /* ignore */ }
        if (!admin && !rememberedScope && scope === 'shared') {
          const privateState = await call<SessionState>('/api/private/session/state', { token })
          if (privateState.active) {
            if (!dead) { setScope('private'); setSelectedScope('private') }
            return
          }
        }
        const [t, availableScenarios] = await Promise.all([
          call<Topology>('/api/topology', { token }),
          call<ScenarioOption[]>('/api/scenarios', { token }),
        ])
        if (dead) return
        setTopo(t)
        setScenarios(availableScenarios)
        let s = await call<SessionState>(`${sessionBase}/state`, { token })
        if (!s.active) {
          if (admin && scope === 'shared') s = await call<SessionState>('/api/session/start', { method: 'POST', token, body: { scenario: 'normal', mode: 'normal', source: 'live' } })
          else if (scope === 'private') s = await call<SessionState>('/api/private/session/start', { method: 'POST', token, body: { scenario: 'normal', mode: 'normal', source: 'synthetic' } })
          else setStatus('waiting')
        }
        if (dead) return
        setSession(s)
        setSelectedScenario(s.scenario || 'normal')
        setSelectedSource(s.source === 'live' ? s.measurementProvider === 'admin' ? 'admin' : 'live' : 'synthetic')
        setSelectedScope(scope)
        es = new EventSource(`${sessionBase}/stream?token=${encodeURIComponent(token)}`)
        es.addEventListener('tick', e => { setSnap(JSON.parse((e as MessageEvent).data)); setStatus('live') })
        es.onerror = () => setStatus('lost')
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) onLogout()
        else setMsg(e instanceof Error ? e.message : 'Could not reach the backend.')
      }
    })()
    return () => { dead = true; es?.close() }
  }, [token, admin, onLogout, scope, sessionBase])

  const act = useCallback(async (path: string, body?: unknown) => {
    if (!canControl) return false
    try { setSession(await call<SessionState>(`${sessionBase}/${path}`, { method: 'POST', token, body })); setMsg(''); return true }
    catch (e) { setMsg(e instanceof Error ? e.message : 'That did not work. Try again.'); return false }
  }, [canControl, sessionBase, token])

  const applyTrafficConfig = async () => {
    if ((!admin && selectedScope === 'shared') || configBusy) return
    setConfigBusy(true)
    setMsg('Starting the selected traffic simulation…')
    try {
      const base = selectedScope === 'private' ? '/api/private/session' : '/api/session'
      const next = await call<SessionState>(`${base}/start`, {
        method: 'POST', token,
        body: { scenario: selectedScenario, mode: mode, source: selectedSource },
      })
      setSession(next)
      setScope(selectedScope)
      try { sessionStorage.setItem(SCOPE_KEY, selectedScope) } catch { /* ignore */ }
      setSnap(null)
      setHistoryPoints([])
      setEventMarks([])
      setStatus('starting')
      setMsg('')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not start that traffic simulation.')
    } finally {
      setConfigBusy(false)
    }
  }

  const mode = snap?.mode ?? 'normal'
  const surge = async () => { if (await act('surge', { multiplier: 2.4, duration: 120 })) { const t=snap?.tick??0; setEventMarks(m=>[...m,{tick:t,label:'Surge started'},{tick:t+120,label:'Surge ended'}].slice(-20)) } }
  const fail = async () => { if (await act('fail', { link: 'C2-D2', duration: 120 })) { const t=snap?.tick??0; setEventMarks(m=>[...m,{tick:t,label:'Road closed'},{tick:t+120,label:'Road reopened'}].slice(-20)) } }
  const clearEvent = async () => { if (await act('clear')) { const t=snap?.tick??0; setEventMarks(m=>[...m,{tick:t,label:'Event cleared'}].slice(-20)) } }
  const toggle = () => act('mode', { mode: mode === 'normal' ? 'smartnet' : 'normal' })
  const pause = () => act(session?.running ? 'pause' : 'resume')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input,textarea,select,dialog')) return
      const k = e.key.toLowerCase()
      if (k === 's') void surge()
      else if (k === 'f') void fail()
      else if (k === 'c') void clearEvent()
      else if (k === 'm') void toggle()
      else if (k === 'r') setCmp(true)
      else if (k === ' ') { e.preventDefault(); void pause() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const m = snap?.metrics
  const hot = (snap?.links ?? []).filter(l => l.status === 'failed' || l.congestion !== 'Low').sort((a, b) => b.load_ratio - a.load_ratio).slice(0, 5)
  const statusText = { starting: 'Connecting…', waiting: 'No shared demo is running. Open Traffic setup → Simulation space → Private simulation to run your own.', lost: 'Connection lost. Reconnecting…', live: `Live · second ${snap?.tick ?? 0}` }[status]
  const viewerShared = !admin && scope === 'shared'
  const viewerHelp = 'Viewing the shared demo. To run your own, use the network icon at the lower left to open Traffic setup. Choose Private simulation under Simulation space, then Apply and restart.'
  const rows: [string, string][] = m ? [
    [W.loss, `${m.packet_loss_pct.toFixed(1)}${NB}%`],
    [W.delay, `${m.delay_ms.toFixed(1)}${NB}ms`],
    [W.thr, `${Math.round(m.throughput_mbps)}${NB}Mbps`],
    [W.jam, String(m.congested_links)],
    [W.prio, `${Math.round(m.priority_delivered_pct)}${NB}%`],
  ] : []

  return (
    <div className={`app${open ? ' open' : ''}`}>
      <div className="scene" role="img" aria-label="3D view of the network. Pipe thickness shows capacity and the coloured core shows load. Moving beads are traffic.">
        {topo && (view === 'technical' ? <Scene topo={topo} snap={snap} dark={dark} /> : <CityScene topo={topo} snap={snap} dark={dark} />)}
      </div>

      <header className="brand">
        <div><h1>SmartNet</h1><p className="muted" aria-live="polite">{statusText}</p></div>
        <div className="settings">
          <div className="seg" role="radiogroup" aria-label="View style">
            {(['expressive', 'technical'] as const).map(v => <button key={v} role="radio" aria-checked={view === v} aria-label={v === 'expressive' ? 'Expressive view' : 'Technical view'} title={v === 'expressive' ? 'Expressive view' : 'Technical view'} onClick={() => setView(v)}><Icon n={v === 'expressive' ? 'city' : 'nodes'} /><span>{v === 'expressive' ? 'Expressive' : 'Technical'}</span></button>)}
          </div>
          <div className="seg" role="radiogroup" aria-label="Theme">
            {(['light', 'dark'] as const).map(t => <button key={t} role="radio" aria-checked={theme === t} aria-label={t === 'light' ? 'Light theme' : 'Dark theme'} title={t === 'light' ? 'Light theme' : 'Dark theme'} onClick={() => setTheme(t)}><Icon n={t === 'light' ? 'sun' : 'moon'} /><span>{t === 'light' ? 'Light' : 'Dark'}</span></button>)}
          </div>
        </div>
      </header>

      <div className="mode" role="radiogroup" aria-label="Routing mode">
        {(['normal', 'smartnet'] as const).map(v => (
        <button key={v} role="radio" aria-checked={mode === v} disabled={!canControl} onClick={() => void act('mode', { mode: v })}>
            {v === 'normal' ? W.mode[0] : W.mode[1]}
          </button>
        ))}
      </div>

      <details ref={trafficPickerRef} className="traffic-picker" aria-label="Traffic source and scenario">
        <summary aria-label="Traffic source and scenario settings" title="Traffic source and scenario"><Icon n="traffic" /><span>{scope === 'private' ? 'Private simulation' : 'Shared demo'} · {session?.scenario ?? 'normal'} · {session?.source === 'live' ? 'Live link estimate' : 'Synthetic'}</span></summary>
        <div className="traffic-picker-body">
          <div className="traffic-picker-head"><h2>Traffic setup</h2><button type="button" className="ghost small" onClick={() => trafficPickerRef.current?.removeAttribute('open')}>Close</button></div>
          <label>Simulation space
            <select value={selectedScope} onChange={e => { const next = e.target.value as 'shared' | 'private'; setSelectedScope(next); setSelectedSource('live') }}>
              <option value="shared" disabled={!admin}>Shared demo (admin measurement)</option>
              <option value="private">Private simulation (only you)</option>
            </select>
          </label>
          <label>Scenario
            <select value={selectedScenario} onChange={e => setSelectedScenario(e.target.value)} disabled={!admin && selectedScope === 'shared' || scenarios.length === 0}>
              {scenarios.map(s => <option key={s.name} value={s.name}>{s.description}</option>)}
            </select>
          </label>
          <label>Traffic source
            <select value={selectedSource} onChange={e => setSelectedSource(e.target.value as 'synthetic' | 'live' | 'admin')} disabled={!admin && selectedScope === 'shared'}>
              <option value="synthetic">Synthetic traffic</option>
              {selectedScope === 'private' ? <>
                <option value="live">Your live connection (default)</option>
                <option value="admin" disabled={!adminLinkAvailable}>Shared admin connection{adminLinkAvailable ? '' : ' (not active)'}</option>
              </> : <option value="live">Admin live connection</option>}
            </select>
          </label>
          {selectedScope === 'private'
            ? <p className="muted small setup-note">Starts with your browser connection. The admin reading is optional when fresh; neither source reroutes your laptop traffic.</p>
            : <p className="muted small setup-note">The shared run continues after the admin signs out, but its reading goes stale. If no run is active, choose Private simulation.</p>}
          {session?.source === 'live' && snap?.live && <p className="muted small setup-reading">{session.measurementProvider === 'admin' || scope === 'shared' ? 'Admin' : 'Your'} link estimate: {snap.live.mbps.toFixed(1)} Mbps{snap.live.rtt_ms == null ? '' : ` · ${Math.round(snap.live.rtt_ms)} ms`}{(scope === 'shared' || session.measurementProvider === 'admin') && !adminLinkAvailable ? ' · reading is stale' : ''}</p>}
          <button className="primary" onClick={() => void applyTrafficConfig()} disabled={!admin && selectedScope === 'shared' || configBusy || !scenarios.length}>
            {configBusy ? 'Starting…' : 'Apply and restart'}
          </button>
        </div>
      </details>

      <section className={`controls${viewerShared ? ' viewer-shared' : ''}`} aria-label="Presenter controls">
        {canControl && <>
          <button onClick={() => void surge()}><Icon n="bolt" />{W.surge}<kbd>S</kbd></button>
          <button onClick={() => void fail()}><Icon n="block" />{W.fail}<kbd>F</kbd></button>
          <button onClick={() => void clearEvent()}><Icon n="reset" />{W.clear}<kbd>C</kbd></button>
          <button onClick={() => void pause()}><Icon n={session?.running === false ? 'play' : 'pause'} />{session?.running === false ? 'Resume' : 'Pause'}<kbd>Space</kbd></button>
        </>}
        <button className="compare-action" onClick={() => setCmp(true)}><Icon n="compare" />Compare methods<kbd>R</kbd></button>
        {viewerShared ? <>
          <p className="muted small viewer-help-desktop" role="status">{viewerHelp}</p>
          <div className="viewer-info-mobile" ref={viewerInfoRef}>
            <button className="viewer-info-button" type="button" aria-label="How to run your own simulation" aria-expanded={viewerInfoOpen} aria-controls="viewer-private-help" onClick={() => setViewerInfoOpen(v => !v)}><Icon n="info" /></button>
            {viewerInfoOpen && <div className="viewer-info-popover" id="viewer-private-help" role="status">{viewerHelp}</div>}
          </div>
        </> : <p className="muted small" role="status">{msg || `You are in the ${scope === 'private' ? 'private simulation' : 'shared demo'}. Switch mode with M.`}</p>}
      </section>

      <aside className="panel" aria-label="Live results">
        <button className="sheet" aria-label={open ? 'Hide details' : 'Show details'} aria-expanded={open} onClick={() => setOpen(!open)}><Icon n="chev" /><span>{open ? 'Hide details' : 'Show details'}</span></button>
        <div className="screen-links more"><button onClick={()=>setModelOpen(true)}>Model results</button><button onClick={()=>setHistoryOpen(true)}>Run history</button></div>
        {!m ? <p className="muted">{msg || 'Waiting for the first reading…'}</p> : <>
          <dl className="metrics">
            {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          <Sparkline points={historyPoints} markers={eventMarks} metric={historyMetric} onMetric={setHistoryMetric} />
          <div className="more"><h2>{W.busy}</h2>
          {hot.length === 0 ? <p className="muted">No congested links.</p> : (
            <ul className="hot">
              {hot.map(l => <li key={l.id}><span>{view === 'technical' ? pretty(l.name) : roadName(l.name)}</span><span>{l.status === 'failed' ? 'Failed' : `${l.congestion} · ${Math.round(l.load_ratio * 100)}${NB}%`}</span></li>)}
            </ul>
          )}
          <h2>{W.share}</h2>
          <ul className="flows">
            {bandwidthRows(snap!.flows.filter(f => !isConnectionEstimate(f.app))).map(({flow:f, delivered}) => (
              <li key={f.id}>
                <div className="flow-head"><span>{f.app}{view === 'expressive' ? ` · ${VEHICLE[f.app] ?? 'car'}` : ''}{f.priority === 1 ? ' · priority' : ''}</span><span>{Math.round(delivered)}{NB}%</span></div>
                <div className="bar" role="progressbar" aria-label={`${f.app} delivered`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(delivered)}>
                  <span style={{ width: `${Math.min(100, delivered)}%` }} />
                </div>
              </li>
            ))}
          </ul>
          </div>
        </>}
        <p className="muted small meta more">Traffic: {session?.scenario ?? '—'} · {session?.source === 'live' ? session.measurementProvider === 'admin' || scope === 'shared' ? 'Admin live connection' : 'Your live connection' : session?.source ?? '—'}<br />Your connection: {provider === undefined ? 'detecting…' : provider ?? 'not available'}<br />Model: {session?.model ?? '—'}</p>
        <button className="ghost small" onClick={onLogout}>Sign out ({auth.username})</button>
      </aside>
      <Compare token={token} view={view} open={cmp} onClose={() => setCmp(false)} />
      <ModelResults token={token} open={modelOpen} onClose={()=>setModelOpen(false)} />
      <RunHistory auth={auth} open={historyOpen} onClose={()=>setHistoryOpen(false)} />
    </div>
  )
}

export default function App() {
  const [auth, setAuth] = useState<Auth | null>(loadAuth)
  const logout = useCallback(() => { try { sessionStorage.removeItem(KEY) } catch { /* ignore */ } setAuth(null) }, [])
  const [theme, setTheme] = useState<Theme>(initTheme)
  const [view, setView] = useState<View>(initView)
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('sn-theme', theme) } catch { /* ignore */ } }, [theme])
  useEffect(() => { try { localStorage.setItem('sn-view', view) } catch { /* ignore */ } }, [view])
  if (!auth) return <Login onAuth={a => { try { sessionStorage.setItem(KEY, JSON.stringify(a)) } catch { /* ignore */ } setAuth(a) }} />
  return <Live auth={auth} onLogout={logout} theme={theme} setTheme={setTheme} view={view} setView={setView} />
}
