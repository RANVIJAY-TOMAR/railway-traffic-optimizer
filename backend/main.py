from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any, Dict, List

import networkx as nx
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

try:
	from .simulation import RailwaySimulation, Train, TrainType
except ImportError:
	from simulation import RailwaySimulation, Train, TrainType


def build_linear_network() -> nx.MultiDiGraph:
	G = nx.MultiDiGraph()
	# Five stations: A-B-C-D-E with simple coords (lat,lon near Delhi for map)
	coords = {
		"A": (28.6400, 77.2100),
		"B": (28.6420, 77.2150),
		"C": (28.6440, 77.2200),
		"D": (28.6460, 77.2250),
		"E": (28.6480, 77.2300),
	}
	order = ["A", "B", "C", "D", "E"]
	for nid in order:
		lat, lon = coords[nid]
		G.add_node(nid, type="station", lat=lat, lon=lon, name=f"Station {nid}")
	for i in range(len(order) - 1):
		u = order[i]; v = order[i + 1]
		# 3000 m between stations, 80 km/h max
		G.add_edge(u, v, length=3000.0, max_speed=80)
		G.add_edge(v, u, length=3000.0, max_speed=80)
	return G


def seed_trains(sim: RailwaySimulation) -> None:
	# 3 express, 2 freight, with routes and simple timetables
	sim.add_train(Train(id="EXP1", type=TrainType.EXPRESS, speed_mps=40.0, priority=1, route=["A","B","C","D","E"], planned_times_min={"A":0}))
	sim.add_train(Train(id="EXP2", type=TrainType.EXPRESS, speed_mps=38.0, priority=1, route=["E","D","C","B","A"], planned_times_min={"E":0}))
	sim.add_train(Train(id="EXP3", type=TrainType.EXPRESS, speed_mps=36.0, priority=1, route=["A","B","C","D","E"], planned_times_min={"A":2}))
	sim.add_train(Train(id="FRG1", type=TrainType.FREIGHT, speed_mps=22.0, priority=3, route=["E","D","C","B","A"], planned_times_min={"E":1}))
	sim.add_train(Train(id="FRG2", type=TrainType.FREIGHT, speed_mps=20.0, priority=3, route=["A","B","C","D","E"], planned_times_min={"A":3}))


@asynccontextmanager
async def lifespan(app: FastAPI):
	await sim.start()
	try:
		yield
	except Exception:
		raise
	finally:
		await sim.stop()


app = FastAPI(lifespan=lifespan)
app.add_middleware(
	CORSMiddleware,
	allow_origins=["*"],
	allow_credentials=True,
	allow_methods=["*"],
	allow_headers=["*"],
)

G = build_linear_network()
sim = RailwaySimulation(G, minute_seconds=0.25)
seed_trains(sim)


class InjectDelayIn(BaseModel):
	train_id: str
	delay_min: int


@app.get("/network")
async def get_network() -> Dict[str, Any]:
	nodes: List[Dict[str, Any]] = []
	for nid, data in G.nodes(data=True):
		nodes.append({"id": nid, "type": data.get("type"), "lat": data.get("lat"), "lon": data.get("lon"), "name": data.get("name")})
	edges: List[Dict[str, Any]] = []
	for u, v, data in G.edges(data=True):
		edges.append({"source": u, "target": v, "length": data.get("length"), "max_speed": data.get("max_speed")})
	return {"nodes": nodes, "edges": edges}


@app.get("/trains")
async def get_trains() -> Dict[str, Any]:
	return sim.state_snapshot()


@app.post("/delay")
async def post_delay(body: InjectDelayIn) -> Dict[str, Any]:
	t = sim.trains.get(body.train_id)
	if not t:
		return {"success": False, "error": "train not found"}
	t.delay_min += max(0, int(body.delay_min))
	return {"success": True}


@app.post("/reset")
async def post_reset() -> Dict[str, Any]:
	sim.reset()
	return {"success": True}


@app.post("/optimize")
async def post_optimize(body: Dict[str, Any] | None = None) -> Dict[str, Any]:
	# trigger an immediate decisions computation based on current conflicts
	# Reuse internal optimizer from simulation
	try:
		conflicts = sim._find_conflicts()  # type: ignore[attr-defined]
		decisions = sim._optimizer.decide(conflicts, sim.trains)  # type: ignore[attr-defined]
		return {"success": True, "decisions": decisions}
	except Exception as e:
		return {"success": False, "error": str(e)}


@app.websocket("/updates")
async def ws_updates(ws: WebSocket) -> None:
	await ws.accept()
	try:
		queue = await sim.updates()
		while True:
			msg = await queue.get()
			await ws.send_json(msg)
	except WebSocketDisconnect:
		return


if __name__ == "__main__":
	import uvicorn
	uvicorn.run(app, host="0.0.0.0", port=8000)
