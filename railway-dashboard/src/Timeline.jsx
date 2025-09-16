import { useMemo } from 'react'

export default function Timeline({ trains = [] }) {
	// Simple horizontal bars: each train gets a row; progress 0..1 represented
	const rows = useMemo(() => {
		return trains.map((t, i) => ({ id: t.train_id || t.id, y: i }))
	}, [trains])

	return (
		<div className="w-full border border-gray-800 rounded bg-gray-800/40">
			<svg width="100%" height={Math.max(40, rows.length * 24)} viewBox={`0 0 100 ${Math.max(40, rows.length * 24)}`} preserveAspectRatio="none">
				{rows.map((r, idx) => (
					<g key={r.id} transform={`translate(0, ${idx * 24 + 6})`}>
						<rect x={2} y={0} width={96} height={12} fill="#1f2937" rx={2} />
						<rect x={2} y={0} width={96 * Math.max(0, Math.min(1, (trains[idx]?.progress || 0)))} height={12} fill="#60a5fa" rx={2} />
						<text x={4} y={10} fill="#e5e7eb" fontSize={6}>{r.id}</text>
					</g>
				))}
			</svg>
		</div>
	)
}


