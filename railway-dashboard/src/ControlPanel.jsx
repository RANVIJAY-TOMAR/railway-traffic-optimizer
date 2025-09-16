import { useEffect, useMemo, useState } from 'react'
import { LineChart, Line, CartesianGrid, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend } from 'recharts'

export default function ControlPanel() {
	const [trains, setTrains] = useState([])
	const [optimizing, setOptimizing] = useState(false)
	const [error, setError] = useState('')
	const [history, setHistory] = useState([]) // metrics over time

	// Poll /trains for table data every 2s
	useEffect(() => {
		let cancelled = false
		let timer
		async function poll() {
			try {
				const res = await fetch('http://localhost:8000/trains', { cache: 'no-store' })
				const json = await res.json()
				if (!cancelled) {
					setTrains((json.trains || []).map(t => ({
						train_id: t.id,
						current_node: t.edge?.u,
						target_node: t.edge?.v,
						speed_mps: t.speed_mps,
						delay_s: (t.delay_min || 0) * 60,
						state: t.status
					})))
				}
			} catch (e) {
				if (!cancelled) setError(String(e))
			} finally {
				if (!cancelled) timer = setTimeout(poll, 2000)
			}
		}
		poll()
		return () => { cancelled = true; if (timer) clearTimeout(timer) }
	}, [])

	// Derived metrics
	const metrics = useMemo(() => {
		const num = trains.length || 1
		const avgSpeed = trains.reduce((s, t) => s + (t.speed_mps || 0), 0) / num
		const throughput = trains.filter(t => t.state === 'running').length * 6 // rough proxy trains/hour
		const avgDelay = trains.reduce((s, t) => s + (t.delay_s || 0), 0) / num
		return { avgSpeed, throughput, avgDelay }
	}, [trains])

	// update metric history
	useEffect(() => {
		setHistory(h => [...h.slice(-60), { t: Date.now(), avgSpeed: Number(metrics.avgSpeed?.toFixed?.(2) || metrics.avgSpeed), throughput: metrics.throughput, avgDelay: Number(metrics.avgDelay?.toFixed?.(1) || metrics.avgDelay) }])
	}, [metrics])

	async function postControl(body) {
		try {
			if (body.command === 'reset') {
				const res = await fetch('http://localhost:8000/reset', { method: 'POST' })
				const json = await res.json()
				if (!json.success) throw new Error(json.error || 'reset failed')
				return
			}
			if (body.command === 'delay') {
				const res = await fetch('http://localhost:8000/delay', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ train_id: body.train_id, delay_min: body.delay_min || 1 })
				})
				const json = await res.json()
				if (!json.success) throw new Error(json.error || 'delay failed')
				return
			}
			throw new Error('Unsupported control')
		} catch (e) {
			setError(String(e))
		}
	}

	async function runOptimizer() {
		setOptimizing(true)
		setError('')
		try {
			const res = await fetch('http://localhost:8000/optimize', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ headway_s: 60 })
			})
			const json = await res.json()
			if (!json.success) throw new Error(json.error || 'optimizer error')
		} catch (e) {
			setError(String(e))
		} finally {
			setOptimizing(false)
		}
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between">
				<h2 className="text-lg font-semibold">Controls</h2>
				<button onClick={runOptimizer} disabled={optimizing} className="px-3 py-2 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50">
					{optimizing ? 'Optimizing…' : 'Run AI Optimizer'}
				</button>
			</div>

			<div className="overflow-auto border border-gray-800 rounded">
				<table className="min-w-full text-sm">
					<thead className="bg-gray-800 text-gray-300">
						<tr>
							<th className="px-3 py-2 text-left">Train ID</th>
							<th className="px-3 py-2 text-left">Current</th>
							<th className="px-3 py-2 text-left">Next</th>
							<th className="px-3 py-2 text-right">Speed</th>
							<th className="px-3 py-2 text-right">Delay</th>
							<th className="px-3 py-2">Actions</th>
						</tr>
					</thead>
					<tbody>
						{trains.map(tr => (
							<tr key={tr.train_id} className="border-t border-gray-800">
								<td className="px-3 py-2 font-mono">{tr.train_id}</td>
								<td className="px-3 py-2 text-gray-400">{tr.current_node || '-'}</td>
								<td className="px-3 py-2 text-gray-400">{tr.target_node || '-'}</td>
								<td className="px-3 py-2 text-right">{(tr.speed_mps || 0).toFixed ? (tr.speed_mps || 0).toFixed(1) : (tr.speed_mps || 0)} m/s</td>
								<td className="px-3 py-2 text-right">{(tr.delay_s || 0).toFixed ? (tr.delay_s || 0).toFixed(0) : (tr.delay_s || 0)} s</td>
								<td className="px-3 py-2">
									<div className="flex items-center gap-2 justify-center">
										<button onClick={() => {
											const mins = prompt('Delay minutes?', '1')
											if (mins != null) postControl({ command: 'delay', train_id: tr.train_id, delay_min: parseInt(mins) || 1 })
										}} className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-500">Delay</button>
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>

			<div>
				<h3 className="text-base font-semibold mb-2">Metrics</h3>
				<div className="grid grid-cols-3 gap-3 mb-3">
					<div className="p-3 rounded bg-gray-800">
						<div className="text-xs text-gray-400">Delay Reduction %</div>
						<div className="text-xl">—</div>
					</div>
					<div className="p-3 rounded bg-gray-800">
						<div className="text-xs text-gray-400">Throughput</div>
						<div className="text-xl">{metrics.throughput} trains/h</div>
					</div>
					<div className="p-3 rounded bg-gray-800">
						<div className="text-xs text-gray-400">Avg Speed</div>
						<div className="text-xl">{(metrics.avgSpeed || 0).toFixed ? (metrics.avgSpeed || 0).toFixed(1) : metrics.avgSpeed} m/s</div>
					</div>
				</div>
				<div className="h-40 bg-gray-800 rounded p-2">
					<ResponsiveContainer width="100%" height="100%">
						<LineChart data={history.map((d, i) => ({ index: i, ...d }))} margin={{ top: 5, right: 10, bottom: 5, left: 0 }}>
							<CartesianGrid stroke="#374151" strokeDasharray="3 3" />
							<XAxis dataKey="index" tick={{ fill: '#9ca3af', fontSize: 10 }} />
							<YAxis tick={{ fill: '#9ca3af', fontSize: 10 }} />
							<Tooltip contentStyle={{ background: '#111827', border: '1px solid #374151' }} labelStyle={{ color: '#e5e7eb' }} />
							<Legend wrapperStyle={{ color: '#9ca3af' }} />
							<Line type="monotone" dataKey="avgSpeed" stroke="#22c55e" dot={false} name="Avg Speed" />
							<Line type="monotone" dataKey="throughput" stroke="#60a5fa" dot={false} name="Throughput" />
							<Line type="monotone" dataKey="avgDelay" stroke="#f97316" dot={false} name="Avg Delay" />
						</LineChart>
					</ResponsiveContainer>
				</div>
				<div className="flex items-center gap-2 mt-2">
					<button onClick={() => postControl({ command: 'reset' })} className="px-2 py-1 rounded bg-gray-700 hover:bg-gray-600">Reset</button>
					{error && <div className="text-xs text-rose-400">{error}</div>}
				</div>
			</div>
		</div>
	)
}
