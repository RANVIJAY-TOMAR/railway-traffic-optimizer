import { useEffect, useMemo, useRef, useState } from 'react'
import ControlPanel from './ControlPanel'
import { MapContainer, TileLayer, Polyline, Rectangle, Marker, Tooltip, Pane, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Timeline from './Timeline'

function FitBounds({ bbox }) {
	const map = useMap()
	useEffect(() => {
		if (!bbox) return
		const bounds = L.latLngBounds(
			[bbox.minLat, bbox.minLon],
			[bbox.maxLat, bbox.maxLon]
		)
		map.fitBounds(bounds, { padding: [20, 20] })
	}, [bbox, map])
	return null
}

export default function RailwayDashboard() {
	const [graph, setGraph] = useState({ nodes: [], edges: [] })
	const [stations, setStations] = useState([])
	const [signals, setSignals] = useState([])
	const [telemetry, setTelemetry] = useState([])
	const [simTime, setSimTime] = useState(0)
	const [bbox, setBbox] = useState(null)
	const [error, setError] = useState('')
	const [connectionMode, setConnectionMode] = useState('')
	const [lastUpdateMs, setLastUpdateMs] = useState(0)
	const lastTelemetryRef = useRef({ data: [], ts: 0 })
	const rafRef = useRef(0)

	useEffect(() => {
		let cancelled = false
		async function loadStatic() {
			try {
				const netRes = await fetch('http://localhost:8000/network')
				const net = await netRes.json()
				if (!cancelled) {
					setGraph({ nodes: net.nodes || [], edges: net.edges || [] })
					const lats = []
					const lons = []
					;(net.nodes || []).forEach(n => { if (n.lat != null && n.lon != null) { lats.push(n.lat); lons.push(n.lon) } })
					if (lats.length && lons.length) setBbox({ minLat: Math.min(...lats), maxLat: Math.max(...lats), minLon: Math.min(...lons), maxLon: Math.max(...lons) })
					setStations((net.nodes || []).filter(n => n.type === 'station'))
					setSignals([])
				}
			} catch (e) { if (!cancelled) setError(String(e)) }
		}
		loadStatic()
		return () => { cancelled = true }
	}, [])

	// Live updates: try WS; fallback to HTTP polling if WS not available
	useEffect(() => {
		let cancelled = false
		let ws
		let httpTimer
		function startHttpFallback() {
			async function poll() {
				try {
					const res = await fetch('http://localhost:8000/trains', { cache: 'no-store' })
					const json = await res.json()
					if (!cancelled) {
						const data = json.trains || []
						const ts = performance.now()
						lastTelemetryRef.current = { data, ts }
						setTelemetry(data)
						setLastUpdateMs(ts)
						setConnectionMode('http')
					}
				} catch (e) { if (!cancelled) setError(String(e)) }
				finally { if (!cancelled) httpTimer = setTimeout(poll, 1000) }
			}
			poll()
		}
		async function connect() {
			try {
				ws = new WebSocket('ws://localhost:8000/updates')
				ws.onopen = () => { if (httpTimer) { clearTimeout(httpTimer); httpTimer = undefined } setConnectionMode('ws') }
				ws.onmessage = (ev) => {
					if (cancelled) return
					try {
						const msg = JSON.parse(ev.data)
						if (msg.type === 'state' && msg.data && msg.data.trains) {
							const data = msg.data.trains
							const ts = performance.now()
							lastTelemetryRef.current = { data, ts }
							setTelemetry(data)
							setLastUpdateMs(ts)
						}
					} catch {}
				}
				ws.onerror = () => { if (!httpTimer) startHttpFallback() }
				ws.onclose = () => { if (!httpTimer) startHttpFallback() }
			} catch (e) { if (!cancelled) setError(String(e)); startHttpFallback() }
		}
		connect()
		return () => { cancelled = true; if (ws) ws.close(); if (httpTimer) clearTimeout(httpTimer) }
	}, [])

	// (Removed duplicate WS effect to avoid double connections)

	useEffect(() => {
		function step() {
			const snap = lastTelemetryRef.current
			const ageMs = Math.max(0, performance.now() - (snap.ts || 0))
			const ageS = ageMs / 1000
			if (snap.data && snap.data.length) {
				setTelemetry(snap.data.map(t => {
					const edgeLen = t.edge_length_m || 1
					const base = typeof t.progress === 'number' ? t.progress : 0
					const speed = t.speed_mps || 0
					const delta = (speed * ageS) / edgeLen
					return { ...t, progress: Math.max(0, Math.min(1, base + delta)) }
				}))
			}
			rafRef.current = requestAnimationFrame(step)
		}
		rafRef.current = requestAnimationFrame(step)
		return () => cancelAnimationFrame(rafRef.current)
	}, [])

	// Build node map for quick lookups
	const nodeById = useMemo(() => {
		const m = new Map()
		for (const n of graph.nodes || []) m.set(n.id, n)
		return m
	}, [graph.nodes])

	// Decode edges into latlngs (WKT or fallback straight between nodes) with unique keys
	const edgeLatLngs = useMemo(() => {
		const out = []
		const edges = graph.edges || []
		for (let i = 0; i < edges.length; i++) {
			const e = edges[i]
			const wkt = e.geometry_wkt
			let latlngs = []
			if (wkt && wkt.startsWith('LINESTRING')) {
				const inside = wkt.slice(wkt.indexOf('(') + 1, wkt.lastIndexOf(')'))
				latlngs = inside.split(',').map(s => s.trim()).map(p => {
					const [lonStr, latStr] = p.split(/\s+/)
					return [parseFloat(latStr), parseFloat(lonStr)]
				}).filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon))
			} else {
				const a = nodeById.get(e.source)
				const b = nodeById.get(e.target)
				if (a && b && a.lat != null && a.lon != null && b.lat != null && b.lon != null) latlngs = [[a.lat, a.lon], [b.lat, b.lon]]
			}
			if (latlngs.length >= 2) out.push({ key: `${e.source}->${e.target}#${i}`, pair: `${e.source}|${e.target}`, latlngs })
		}
		return out
	}, [graph.edges, nodeById])

	// Occupied edge pairs from telemetry
	const occupiedPairs = useMemo(() => {
		const s = new Set()
		for (const t of telemetry) {
			if (t.edge && t.edge.u && t.edge.v) s.add(`${t.edge.u}|${t.edge.v}`)
		}
		return s
	}, [telemetry])

	// Train positions as latlngs (use first edge per pair for mapping)
	const trainLatLngs = useMemo(() => {
		const m = new Map()
		for (const e of edgeLatLngs) { if (!m.has(e.pair)) m.set(e.pair, e.latlngs) }
		return telemetry.map(t => {
			const pairKey = t.edge && t.edge.u && t.edge.v ? `${t.edge.u}|${t.edge.v}` : null
			let latlngs = pairKey ? m.get(pairKey) : null
			if ((!latlngs || latlngs.length < 2) && pairKey) {
				const a = nodeById.get(t.edge.u)
				const b = nodeById.get(t.edge.v)
				if (a && b) latlngs = [[a.lat, a.lon], [b.lat, b.lon]]
			}
			if (!latlngs || latlngs.length < 2) {
				const a = t.edge && nodeById.get(t.edge.u)
				if (a) return { id: t.train_id, lat: a.lat, lon: a.lon, status: t.status }
				return null
			}
			const total = latlngs.reduce((acc, cur, i) => i ? acc + L.latLng(cur).distanceTo(L.latLng(latlngs[i-1])) : 0, 0)
			if (total <= 0) return null
			const target = Math.max(0, Math.min(1, t.progress || 0)) * total
			let acc = 0
			for (let i = 1; i < latlngs.length; i++) {
				const a = L.latLng(latlngs[i-1])
				const b = L.latLng(latlngs[i])
				const d = a.distanceTo(b)
				if (acc + d >= target) {
					const f = (target - acc) / (d || 1)
					const lat = a.lat + (b.lat - a.lat) * f
					const lon = a.lng + (b.lng - a.lng) * f
					return { id: t.train_id, lat, lon, status: t.status }
				}
				acc += d
			}
			const last = latlngs[latlngs.length - 1]
			return { id: t.train_id, lat: last[0], lon: last[1], status: t.status }
		}).filter(Boolean)
	}, [telemetry, edgeLatLngs])

	const center = bbox ? [(bbox.minLat + bbox.maxLat)/2, (bbox.minLon + bbox.maxLon)/2] : [28.6448, 77.2167]

	return (
		<div className="w-full h-screen flex bg-gray-950 text-gray-100">
			<div className="flex-1 relative">
				<MapContainer center={center} zoom={14} className="w-full h-full" preferCanvas>
					{/* Base OSM */}
					<TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap" />
					{/* Optional: enable ORM overlay after base works */}
					<TileLayer url="https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png" opacity={0.8} attribution="&copy; OpenRailwayMap" />
					{bbox && <FitBounds bbox={bbox} />}

					{/* Render edges on top for emphasis */}
					<Pane name="tracks" style={{ zIndex: 410 }}>
						{edgeLatLngs.map(e => {
							const occ = occupiedPairs.has(e.pair)
							return (
								<Polyline key={e.key} positions={e.latlngs} color={occ ? '#ef4444' : '#a3a3a3'} weight={occ ? 4 : 3} opacity={0.95} />
							)
						})}
					</Pane>

					{/* Stations */}
					<Pane name="stations" style={{ zIndex: 420 }}>
						{stations.map(s => (
							<Rectangle key={s.id} bounds={[[s.lat - 0.00005, s.lon - 0.00005],[s.lat + 0.00005, s.lon + 0.00005]]} pathOptions={{ color: '#ffffff', weight: 1, fillColor: '#2563eb', fillOpacity: 1 }} >
								<Tooltip direction="top" offset={[0, -4]} opacity={1}><span>{s.name || s.id}</span></Tooltip>
							</Rectangle>
						))}
					</Pane>

					{/* Signals */}
					<Pane name="signals" style={{ zIndex: 430 }}>
						{signals.map(sig => (
							<Rectangle key={sig.id} bounds={[[sig.lat - 0.00004, sig.lon - 0.00004],[sig.lat + 0.00004, sig.lon + 0.00004]]} pathOptions={{ color: '#ffffff', weight: 1, fillColor: sig.state === 'green' ? '#22c55e' : '#ef4444', fillOpacity: 1 }} />
						))}
					</Pane>

					{/* Trains */}
					<Pane name="trains" style={{ zIndex: 440 }}>
						{trainLatLngs.map(t => (
							<Marker key={t.id} position={[t.lat, t.lon]} icon={L.divIcon({ className: 'train-icon', html: `<div style=\"width:12px;height:12px;border-radius:3px;background:${t.status==='running'?'#fde047':t.status==='stopped'?'#f97316':'#a855f7'};border:1px solid #1f2937\"></div>` })}>
								<Tooltip direction="right" offset={[8,0]} opacity={1}><span>{t.id}</span></Tooltip>
							</Marker>
						))}
					</Pane>
				</MapContainer>
			</div>
			<div className="w-96 border-l border-gray-800 bg-gray-900 p-4 flex flex-col gap-4 overflow-auto">
				<div className="text-sm text-gray-400">Sim time: {simTime.toFixed ? simTime.toFixed(1) : simTime}s</div>
				<div className="text-sm text-gray-400">Trains: {telemetry.length} · Stations: {stations.length} · Signals: {signals.length}</div>
				<ControlPanel />
				<div>
					<h3 className="text-base font-semibold mb-2">Timeline</h3>
					<Timeline trains={telemetry} />
				</div>
				{error && <div className="mt-2 text-xs text-rose-400">{error}</div>}
			</div>
		</div>
	)
}
