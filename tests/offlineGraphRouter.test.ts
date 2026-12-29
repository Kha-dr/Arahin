import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGraphFromGeoJson,
  buildGraphFromOverpassJson,
  extractOfflineIntersections,
  routeOffline,
} from '../src/lib/engine/OfflineGraphRouter';
import type { LatLng } from '../src/lib/engine/types';

test('buildGraphFromOverpassJson parses speeds, oneway, deduplicated names, and exact bounds', () => {
  const overpassData = {
    elements: [
      { type: 'node', id: 1, lat: -6.2000, lon: 106.8000 },
      { type: 'node', id: 2, lat: -6.2000, lon: 106.8050 },
      { type: 'node', id: 3, lat: -6.2050, lon: 106.8050 },
      { type: 'node', id: 4, lat: -6.2050, lon: 106.8000 },
      // Unused node (should not affect bounds)
      { type: 'node', id: 99, lat: -7.0000, lon: 107.0000 },
      {
        type: 'way',
        id: 10,
        nodes: [1, 2],
        tags: { highway: 'motorway', name: 'Jl. Tol', oneway: 'yes' },
      },
      {
        type: 'way',
        id: 11,
        nodes: [2, 3],
        tags: { highway: 'primary', name: 'Jl. Sudirman', oneway: '-1' },
      },
      {
        type: 'way',
        id: 12,
        nodes: [3, 4],
        tags: { highway: 'residential', name: 'Jl. Sudirman' }, // duplicate name
      },
      {
        type: 'way',
        id: 13,
        nodes: [4, 1],
        tags: { highway: 'service', name: 'Gang Kecil' },
      },
      // Non-highway way should be ignored
      {
        type: 'way',
        id: 14,
        nodes: [1, 99],
        tags: { building: 'yes' },
      },
    ],
  };

  const graph = buildGraphFromOverpassJson(overpassData, 'jkt-test', 'Jakarta Test');

  assert.equal(graph.version, 1);
  assert.equal(graph.id, 'jkt-test');
  assert.equal(graph.name, 'Jakarta Test');
  assert.equal(graph.nodes.length, 8); // 4 used nodes * 2
  assert.equal(graph.edges.length, 4);

  // Deduplicated names: Jl. Tol, Jl. Sudirman, Gang Kecil
  assert.deepEqual(graph.names, ['Jl. Tol', 'Jl. Sudirman', 'Gang Kecil']);

  // Exact bounds of the 4 used nodes
  assert.deepEqual(graph.bounds, [-6.205, 106.8, -6.2, 106.805]);

  // Edge 0: motorway forward oneway (0 -> 1, speed 80, oneway 1)
  assert.equal(graph.edges[0][0], 0);
  assert.equal(graph.edges[0][1], 1);
  assert.equal(graph.edges[0][3], 80);
  assert.equal(graph.edges[0][5], 1);

  // Edge 1: primary reverse oneway '-1' (node 3 -> node 2, i.e. idx 2 -> 1, speed 55, oneway 1)
  assert.equal(graph.edges[1][0], 2);
  assert.equal(graph.edges[1][1], 1);
  assert.equal(graph.edges[1][3], 55);
  assert.equal(graph.edges[1][5], 1);

  // Edge 2: residential bidirectional (speed 30, oneway 0)
  assert.equal(graph.edges[2][3], 30);
  assert.equal(graph.edges[2][5], 0);

  // Edge 3: service bidirectional (speed 18, oneway 0)
  assert.equal(graph.edges[3][3], 18);
  assert.equal(graph.edges[3][5], 0);
});

test('buildGraphFromGeoJson snaps 5-decimal shared junctions and supports LineString + MultiLineString', () => {
  const geojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: 'Main Ave', highway: 'secondary', oneway: 'yes' },
        geometry: {
          type: 'LineString',
          coordinates: [
            [106.800001, -6.200001],
            [106.805004, -6.200002],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { name: 'Cross St', highway: 'tertiary' },
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              // Slightly perturbed beyond 5th decimal -> snaps to same junction node!
              [106.805001, -6.200004],
              [106.805000, -6.205000],
            ],
            [
              [106.805000, -6.205000],
              [106.810000, -6.205000],
            ],
          ],
        },
      },
    ],
  };

  const graph = buildGraphFromGeoJson(geojson, 'geo-1', 'GeoJSON Grid');

  // 4 unique snapped nodes: (A), (B snapped), (C), (D)
  assert.equal(graph.nodes.length, 8);
  assert.equal(graph.edges.length, 3);
  assert.deepEqual(graph.names, ['Main Ave', 'Cross St']);
  assert.equal(graph.edges[0][5], 1); // Main Ave is oneway
  assert.equal(graph.edges[1][5], 0); // Cross St is bidirectional

  // Route across the snapped junction from A to D should succeed
  const route = routeOffline(
    graph,
    { lat: -6.200001, lng: 106.800001 },
    { lat: -6.205000, lng: 106.810000 }
  );
  assert.ok(route !== null);
  assert.equal(route.points.length, 4);
  assert.ok(route.distanceMeters > 1000);
});

test('routeOffline finds shortest/fastest A* path and respects one-way constraints', () => {
  // Diamond graph:
  // A (0,0) -> B (0, 0.005) -> D (0, 0.010) : direct east, 1-way forward (A->B->D)
  // A (0,0) -> C (-0.005, 0.005) -> D (0, 0.010) : longer southern detour, bidirectional
  const overpass = {
    elements: [
      { type: 'node', id: 1, lat: -6.200, lon: 106.800 }, // A
      { type: 'node', id: 2, lat: -6.200, lon: 106.805 }, // B
      { type: 'node', id: 3, lat: -6.200, lon: 106.810 }, // D
      { type: 'node', id: 4, lat: -6.205, lon: 106.805 }, // C (detour)
      {
        type: 'way',
        id: 100,
        nodes: [1, 2, 3],
        tags: { highway: 'primary', name: 'Direct OneWay', oneway: 'yes' },
      },
      {
        type: 'way',
        id: 101,
        nodes: [1, 4, 3],
        tags: { highway: 'residential', name: 'South Detour' },
      },
    ],
  };

  const graph = buildGraphFromOverpassJson(overpass, 'diamond', 'Diamond');
  const A: LatLng = { lat: -6.200, lng: 106.800 };
  const D: LatLng = { lat: -6.200, lng: 106.810 };

  // Forward A -> D takes direct one-way (through B at lat -6.200)
  const forward = routeOffline(graph, A, D);
  assert.ok(forward !== null);
  assert.equal(forward.points.length, 3);
  assert.equal(forward.points[1].lat, -6.200);

  // Reverse D -> A CANNOT use one-way, must detour through C (lat -6.205)
  const reverse = routeOffline(graph, D, A);
  assert.ok(reverse !== null);
  assert.equal(reverse.points.length, 3);
  assert.equal(reverse.points[1].lat, -6.205);
  assert.ok(reverse.distanceMeters > forward.distanceMeters);

  // Strictly one-way dead-end reverse should return null
  const oneWayOnly = buildGraphFromOverpassJson(
    {
      elements: [
        { type: 'node', id: 1, lat: -6.200, lon: 106.800 },
        { type: 'node', id: 2, lat: -6.200, lon: 106.805 },
        { type: 'way', id: 1, nodes: [1, 2], tags: { highway: 'primary', oneway: 'yes' } },
      ],
    },
    'ow',
    'OneWayOnly'
  );
  assert.equal(routeOffline(oneWayOnly, { lat: -6.200, lng: 106.805 }, { lat: -6.200, lng: 106.800 }), null);
});

test('routeOffline supports chaining >25 waypoints (30 waypoints)', () => {
  // Build a 35-node road corridor going east
  const elements: any[] = [];
  const nodeIds: number[] = [];
  for (let i = 0; i < 35; i++) {
    elements.push({ type: 'node', id: i + 1, lat: -6.2, lon: 106.8 + i * 0.001 });
    nodeIds.push(i + 1);
  }
  elements.push({
    type: 'way',
    id: 1,
    nodes: nodeIds,
    tags: { highway: 'primary', name: 'Long Corridor' },
  });

  const graph = buildGraphFromOverpassJson({ elements }, 'corridor', 'Corridor');
  const origin: LatLng = { lat: -6.2, lng: 106.8 };
  const destination: LatLng = { lat: -6.2, lng: 106.8 + 34 * 0.001 };

  // 30 intermediate waypoints (indices 2..31)
  const waypoints: LatLng[] = [];
  for (let i = 2; i < 32; i++) {
    waypoints.push({ lat: -6.2, lng: 106.8 + i * 0.001 });
  }
  assert.equal(waypoints.length, 30);

  const route = routeOffline(graph, origin, destination, waypoints);
  assert.ok(route !== null);
  assert.equal(route.points.length, 35);
  assert.equal(route.waypoints?.length, 30);
  assert.ok(route.distanceMeters > 3500);
  assert.ok(route.durationSeconds > 200);
});

test('routeOffline generates accurate TBT maneuvers (DEPART, turns, DESTINATION) and extracts intersections', () => {
  // Path:
  // 1 (0, 0) --East--> 2 (0, 0.002) --North (LEFT 90)--> 3 (0.002, 0.002)
  // --NE (SLIGHT_RIGHT 45)--> 4 (0.004, 0.004) --SE (RIGHT 90)--> 5 (0.002, 0.006)
  // Plus side-street branches at node 2 (going South) and node 3 (going West) so degree >= 3
  const overpass = {
    elements: [
      { type: 'node', id: 1, lat: 0.000, lon: 0.000 },
      { type: 'node', id: 2, lat: 0.000, lon: 0.002 },
      { type: 'node', id: 3, lat: 0.002, lon: 0.002 },
      { type: 'node', id: 4, lat: 0.004, lon: 0.004 },
      { type: 'node', id: 5, lat: 0.002, lon: 0.006 },
      // Side street nodes
      { type: 'node', id: 20, lat: -0.002, lon: 0.002 },
      { type: 'node', id: 30, lat: 0.002, lon: 0.000 },
      { type: 'way', id: 10, nodes: [1, 2], tags: { highway: 'primary', name: 'East Rd' } },
      { type: 'way', id: 11, nodes: [2, 3], tags: { highway: 'primary', name: 'North St' } },
      { type: 'way', id: 12, nodes: [3, 4], tags: { highway: 'secondary', name: 'Diag Ave' } },
      { type: 'way', id: 13, nodes: [4, 5], tags: { highway: 'secondary', name: 'SouthEast Blvd' } },
      { type: 'way', id: 14, nodes: [2, 20], tags: { highway: 'residential', name: 'South Spur' } },
      { type: 'way', id: 15, nodes: [3, 30], tags: { highway: 'residential', name: 'West Spur' } },
    ],
  };

  const graph = buildGraphFromOverpassJson(overpass, 'turns', 'Turns & Intersections');
  const route = routeOffline(graph, { lat: 0, lng: 0 }, { lat: 0.002, lng: 0.006 });

  assert.ok(route !== null);
  assert.ok(route.steps && route.steps.length >= 5);

  const maneuvers = route.steps.map((s) => s.maneuver);
  assert.equal(maneuvers[0], 'DEPART');
  assert.equal(maneuvers[1], 'TURN_LEFT'); // East -> North
  assert.equal(maneuvers[2], 'TURN_SLIGHT_RIGHT'); // North -> NE (~45 deg)
  assert.equal(maneuvers[3], 'TURN_RIGHT'); // NE -> SE (~90 deg)
  assert.equal(maneuvers[maneuvers.length - 1], 'DESTINATION');

  // Verify street names and per-step distances
  assert.equal(route.steps[0].streetName, 'East Rd');
  assert.ok(route.steps[0].distanceMeters > 200);
  assert.equal(route.steps[1].streetName, 'North St');
  assert.ok(route.steps[1].distanceMeters > 200);

  // Verify intersections extracted at node 2 (south spur ~180°) and node 3 (west spur ~270°)
  const intersections = route.intersections ?? [];
  assert.equal(intersections.length, 2);

  // Direct call to extractOfflineIntersections matches route.intersections
  const directIntersections = extractOfflineIntersections(graph, route.points);
  assert.equal(directIntersections.length, 2);

  // Node 2 has a side street going South (~180 deg)
  assert.ok(Math.abs(directIntersections[0].nonRouteBearings[0] - 180) < 2);
  assert.equal(directIntersections[0].geometryBranches?.length, 1);

  // Node 3 has a side street going West (~270 deg)
  assert.ok(Math.abs(directIntersections[1].nonRouteBearings[0] - 270) < 2);
});

test('routeOffline returns null when origin or destination is out of bounds (>2500m)', () => {
  const graph = buildGraphFromOverpassJson(
    {
      elements: [
        { type: 'node', id: 1, lat: -6.200, lon: 106.800 },
        { type: 'node', id: 2, lat: -6.201, lon: 106.801 },
        { type: 'way', id: 1, nodes: [1, 2], tags: { highway: 'residential', name: 'Local Rd' } },
      ],
    },
    'small',
    'Small Graph'
  );

  // ~11 km away -> null
  assert.equal(
    routeOffline(graph, { lat: -6.300, lng: 106.800 }, { lat: -6.201, lng: 106.801 }),
    null
  );
  assert.equal(
    routeOffline(graph, { lat: -6.200, lng: 106.800 }, { lat: -6.200, lng: 106.900 }),
    null
  );
});
