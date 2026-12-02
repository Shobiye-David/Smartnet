"""Network topology, flows and shortest-path search (graph theory, paper Sec 2.3.4)."""
from __future__ import annotations
import heapq
from dataclasses import dataclass

INF = float("inf")


@dataclass(frozen=True)
class Node:
    id: int
    name: str
    kind: str  # gateway | core | dist | access | server
    x: float
    y: float
    z: float


@dataclass(frozen=True)
class Link:
    id: int
    a: int
    b: int
    capacity: float      # Mbps
    base_latency: float  # ms


@dataclass(frozen=True)
class Flow:
    id: int
    src: int
    dst: int
    app: str
    priority: int        # 1 = highest (voice/video), 3 = lowest (bulk)
    base_demand: float   # Mbps


class Topology:
    def __init__(self, nodes: list[Node], links: list[Link]):
        self.nodes = nodes
        self.links = links
        self.node_by_name = {n.name: n for n in nodes}
        self.adj: dict[int, list[tuple[int, int]]] = {n.id: [] for n in nodes}
        self.link_by_name: dict[str, Link] = {}
        for l in links:
            self.adj[l.a].append((l.b, l.id))
            self.adj[l.b].append((l.a, l.id))
            na, nb = nodes[l.a].name, nodes[l.b].name
            self.link_by_name[f"{na}-{nb}"] = l
            self.link_by_name[f"{nb}-{na}"] = l

    def link_name(self, link_id: int) -> str:
        l = self.links[link_id]
        return f"{self.nodes[l.a].name}-{self.nodes[l.b].name}"

    def shortest_path(self, src: int, dst: int, cost: list[float]) -> list[int] | None:
        """Dijkstra. `cost[link_id]` may be INF to exclude a link. Returns list of link ids."""
        dist = {src: 0.0}
        prev: dict[int, tuple[int, int]] = {}
        heap = [(0.0, src)]
        while heap:
            d, u = heapq.heappop(heap)
            if u == dst:
                break
            if d > dist.get(u, INF):
                continue
            for v, lid in self.adj[u]:
                c = cost[lid]
                if c == INF:
                    continue
                nd = d + c
                if nd < dist.get(v, INF):
                    dist[v] = nd
                    prev[v] = (u, lid)
                    heapq.heappush(heap, (nd, v))
        if dst not in dist:
            return None
        path, cur = [], dst
        while cur != src:
            u, lid = prev[cur]
            path.append(lid)
            cur = u
        return path[::-1]


def default_network(live: bool = False) -> tuple[Topology, list[Flow]]:
    """10-node, 3-layer network. Hub D2 is the 'shortest' choice for most traffic,
    which is exactly the trap that classic shortest-path routing falls into."""
    spec = [
        ("GW", "gateway", -9, 0, 0),
        ("C1", "core", -4, 4, 1), ("C2", "core", -4, 0, -2), ("C3", "core", -4, -4, 1),
        ("D1", "dist", 1, 5, -1), ("D2", "dist", 1, 1, 2), ("D3", "dist", 1, -3, -2),
        ("A1", "access", 6, 4, 1), ("A2", "access", 6, -1, -1), ("SRV", "server", 6, -5, 2),
    ]
    nodes = [Node(i, n, k, x, y, z) for i, (n, k, x, y, z) in enumerate(spec)]
    idx = {n.name: n.id for n in nodes}
    link_spec = [
        ("GW", "C1", 1000, 2), ("GW", "C2", 1000, 2), ("GW", "C3", 1000, 3),
        ("C1", "D1", 600, 3), ("C1", "D2", 600, 4),
        ("C2", "D2", 800, 2), ("C2", "D3", 600, 4),
        ("C3", "D3", 600, 3),
        ("D1", "A1", 400, 3), ("D2", "A1", 400, 3),
        ("D2", "A2", 400, 2), ("D3", "A2", 400, 4),
        ("D2", "SRV", 400, 2), ("D3", "SRV", 400, 3),
    ]
    links = [Link(i, idx[a], idx[b], cap, lat) for i, (a, b, cap, lat) in enumerate(link_spec)]
    flow_spec = [
        ("GW", "A1", "Video call", 1, 100),
        ("GW", "A2", "Streaming", 2, 180),
        ("GW", "SRV", "Backup", 3, 150),
        ("GW", "A2", "Web browsing", 2, 90),
        ("GW", "A1", "Web browsing", 2, 80),
        ("SRV", "A1", "Cloud sync", 3, 120),
        ("GW", "SRV", "API traffic", 1, 60),
        # Side buildings originate and receive the same application traffic as
        # the other sites; the app labels stay the shared packet types.
        ("C1", "C3", "Video call", 1, 45),
        ("C3", "D1", "Streaming", 2, 45),
        ("D1", "D3", "Backup", 3, 40),
        ("D3", "C1", "Web browsing", 2, 40),
    ]
    if live:  # The live presenter flow follows the synthetic traffic.
        flow_spec.append(("GW", "A1", "Browser connection estimate (simulated)", 2, 40))
    flows = [Flow(i, idx[s], idx[d], app, p, bw) for i, (s, d, app, p, bw) in enumerate(flow_spec)]
    return Topology(nodes, links), flows
