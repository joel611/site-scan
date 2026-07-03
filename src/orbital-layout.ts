import type { GraphNode, GraphEdge } from "./types"

type Pos = { x: number; y: number; z: number }

export function computeSolarOrbitLayout(nodes: GraphNode[]): Map<string, Pos> {
  const positions = new Map<string, Pos>()
  const nodeCount = nodes.length
  const planetRadius = 8 * Math.sqrt(nodeCount)
  const moonRadius = planetRadius * 2
  const asteroidRadius = planetRadius * 3

  // Sun at origin
  const sunNode = nodes.find(n => n.depth === 0)
  if (sunNode) positions.set(sunNode.id, { x: 0, y: 0, z: 0 })

  const byCommunity = new Map<string, { planets: GraphNode[]; moons: GraphNode[]; asteroids: GraphNode[] }>()
  for (const n of nodes) {
    const role = n.role
    if (role === 'sun') continue
    const key = n.community != null ? n.community : '__orphan__'
    if (!byCommunity.has(key)) byCommunity.set(key, { planets: [], moons: [], asteroids: [] })
    const g = byCommunity.get(key)!
    if (role === 'planet') g.planets.push(n)
    else if (role === 'moon') g.moons.push(n)
    else g.asteroids.push(n)
  }

  const communityKeys = [...byCommunity.keys()].filter(k => k !== '__orphan__')
  const totalCommunities = communityKeys.length || 1

  communityKeys.forEach((key, ci) => {
    const g = byCommunity.get(key)!
    const arcFraction = 1 / totalCommunities
    const arcStartAngle = (ci / totalCommunities) * 2 * Math.PI
    const arcSpan = arcFraction * 2 * Math.PI * 0.8
    const centroidAngle = arcStartAngle + arcFraction * Math.PI

    const numPlanets = g.planets.length
    g.planets.forEach((n, i) => {
      const angle = arcStartAngle + arcFraction * 2 * Math.PI * ((i + 0.5) / (numPlanets || 1))
      positions.set(n.id, { x: Math.cos(angle) * planetRadius, y: Math.sin(angle) * planetRadius, z: n.depth * -60 })
    })

    const sortedMoons = [...g.moons].sort(moonSortKey)
    const moonLocalRadius = planetRadius * 0.55
    sortedMoons.forEach((n, i) => {
      if (numPlanets === 0) {
        const offset = sortedMoons.length > 1 ? arcSpan * (i / (sortedMoons.length - 1)) - arcSpan / 2 : 0
        positions.set(n.id, {
          x: Math.cos(centroidAngle + offset) * moonRadius,
          y: Math.sin(centroidAngle + offset) * moonRadius,
          z: n.depth * -60,
        })
        return
      }
      const planetIndex = i % numPlanets
      const planet = g.planets[planetIndex]!
      const planetPos = positions.get(planet.id)!
      const planetAngle = Math.atan2(planetPos.y, planetPos.x)
      const moonsForPlanet = Math.ceil(sortedMoons.length / numPlanets)
      const indexForPlanet = Math.floor(i / numPlanets)
      const spread = moonsForPlanet > 1 ? (Math.PI * 1.2) / (moonsForPlanet - 1) : 0
      const moonAngle = planetAngle + indexForPlanet * spread - (spread * (moonsForPlanet - 1)) / 2
      positions.set(n.id, {
        x: planetPos.x + Math.cos(moonAngle) * moonLocalRadius,
        y: planetPos.y + Math.sin(moonAngle) * moonLocalRadius,
        z: n.depth * -60,
      })
    })

    g.asteroids.forEach((n, i) => {
      const jitter = (i * 0.5 + 0.3) * (i % 2 === 0 ? 1 : -1)
      const angle = centroidAngle + jitter
      const r = asteroidRadius * (0.9 + (i % 3) * 0.1)
      positions.set(n.id, { x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: n.depth * -60 })
    })
  })

  const orphanGroup = byCommunity.get('__orphan__')
  if (orphanGroup) {
    const orphans = [...orphanGroup.planets, ...orphanGroup.moons, ...orphanGroup.asteroids]
    orphans.forEach((n, i) => {
      const angle = (i / Math.max(1, orphans.length)) * 2 * Math.PI
      positions.set(n.id, { x: Math.cos(angle) * asteroidRadius, y: Math.sin(angle) * asteroidRadius, z: n.depth * -60 })
    })
  }

  // Fallback for any missed nodes
  for (const n of nodes) {
    if (!positions.has(n.id)) {
      positions.set(n.id, { x: Math.random() * 100 - 50, y: Math.random() * 100 - 50, z: n.depth * -60 })
    }
  }

  return positions
}

function moonSortKey(a: GraphNode, b: GraphNode): number {
  if (a.subcluster == null && b.subcluster != null) return 1
  if (a.subcluster != null && b.subcluster == null) return -1
  if (a.subcluster != null && b.subcluster != null) return String(a.subcluster).localeCompare(String(b.subcluster))
  return 0
}

// ── Server-side layout: orbital seed → ForceAtlas2 → Noverlap ────────────────

export function computeLayout(nodes: GraphNode[], edges: GraphEdge[]): void {
  const positions = computeSolarOrbitLayout(nodes)

  const { DirectedGraph } = require("graphology") as { DirectedGraph: new () => any }
  const forceAtlas2 = require("graphology-layout-forceatlas2") as any
  const noverlap = require("graphology-layout-noverlap") as any

  const g = new DirectedGraph()
  for (const node of nodes) {
    const pos = positions.get(node.id)!
    g.addNode(node.id, {
      x: pos.x,
      y: pos.y,
      mass: ({ sun: 60, planet: 20, moon: 4, asteroid: 1 } as Record<string, number>)[node.role] ?? 4,
    })
  }

  // Fix sun at origin
  const sun = nodes.find(n => n.role === 'sun')
  if (sun) g.setNodeAttribute(sun.id, 'fixed', true)

  for (const edge of edges) {
    if (g.hasNode(edge.source) && g.hasNode(edge.target)) {
      const srcCom = nodes.find(n => n.id === edge.source)?.community
      const tgtCom = nodes.find(n => n.id === edge.target)?.community
      try {
        g.addEdge(edge.source, edge.target, { weight: srcCom === tgtCom ? 2.0 : 0.3 })
      } catch { /* skip duplicate */ }
    }
  }

  const nodeCount = nodes.length
  const fa2Settings = {
    gravity: nodeCount < 300 ? 0.9 : nodeCount < 1500 ? 0.6 : 0.35,
    scalingRatio: nodeCount < 300 ? 10 : nodeCount < 1500 ? 8 : 5,
    strongGravityMode: nodeCount > 500,
    slowDown: nodeCount < 300 ? 1 : nodeCount < 1500 ? 3 : 10,
    barnesHutOptimize: nodeCount > 200,
    barnesHutTheta: nodeCount >= 1500 ? 0.8 : 0.6,
    edgeWeightInfluence: 0.8,
    outboundAttractionDistribution: true,
    linLogMode: false,
    adjustSizes: true,
  }

  forceAtlas2.assign(g, {
    iterations: nodeCount < 300 ? 200 : nodeCount < 1500 ? 175 : 150,
    settings: fa2Settings,
  })

  noverlap.assign(g, { maxIterations: 20, ratio: 1.1, margin: 8, expansion: 1.05 })

  // Write positions back to nodes
  for (const node of nodes) {
    node.x = g.getNodeAttribute(node.id, 'x')
    node.y = g.getNodeAttribute(node.id, 'y')
    node.z = node.depth * -60
  }
}
