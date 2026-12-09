# geo-osm-toolkit

[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](https://nodejs.org)
[![License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

**Version:** 0.1.0

FlowMCP add-on for **OpenStreetMap**, with **two backends under one roof**:

- **Backend A — live Overpass API** (`Overpass*` / `FlowMcpAdapter`): one HTTP
  request per call (with a response cache), curated categories/selections, keyless.
- **Backend B — local DuckDB** (`OsmDuckConverter` / `OsmDuckQuery`): a native
  `.duckdb` (+ persisted RTREE) baked once from a Geofabrik extract, for unlimited
  server-less offline spatial queries. See [DuckDB backend](#duckdb-backend-local).

Both answer *"where am I, what is around me?"*. Unlike the In-Memory add-ons
(`geojson` / `csv-tsv`) and the sealed-SQLite `gtfs` add-on, Backend A is
Live-Query; Backend B is a cold, indexed local snapshot.

It shares the common geo method family — `nearPoint`, `inBoundingBox`, `byType`
— and adds three Overpass-specific methods: `discoverCategories`,
`nearestAddress` and the raw escape-hatch `runOverpassQL`.

## Runtime category

**Live-Query** (HTTP per call + in-memory cache). The four operational blockers
— rate-limit, cache, ToS/ODbL attribution, keyless access — are encapsulated in
`OverpassClient`, so consumers (e.g. the `geo` provider) never carry them.

## Install

```bash
npm install github:FlowMCP/geo-osm-toolkit
```

## Query

Two selectors, never both, never neither (no silent default): a pre-built
`selection` or an explicit `categories[]`. Either collapses to **one** Overpass
union query (one API slot).

```js
import { OverpassDefaultMethods } from 'geo-osm-toolkit'

// Pre-built selection (gotchas baked in)
const transit = await OverpassDefaultMethods.nearPoint( {
    lat: 52.5251, lon: 13.3694, selection: 'public_transport', radiusMeters: 400, limit: 20
} )

// Explicit categories -> one combined query
const food = await OverpassDefaultMethods.nearPoint( {
    lat: 52.5251, lon: 13.3694, categories: [ 'restaurant', 'cafe', 'bakery' ], radiusMeters: 500
} )
```

Every method returns a normalized GeoJSON **FeatureCollection** (RFC 7946,
coordinates `[lon, lat]`) with anchor fields `osm_id`, `name`, `category`,
`_source`, `licence` and (for radius queries) `_distanceMeters`.

## Escalation ladder

1. `selection` — pre-built combined template (`selections.json`)
2. `categories[]` — assemble your own from the catalog (`categories.json`, 238 categories / 8 groups)
3. `discoverCategories({ lat, lon, radiusMeters } | bbox)` — "what is here?" (counts, no geometry)
4. `runOverpassQL({ query })` — raw OverpassQL for experts, with guards

## Methods

| Method | Input | Output |
|--------|-------|--------|
| `nearPoint` | `{ lat, lon, radiusMeters, selection?\|categories[]?, limit? }` | FeatureCollection (distance-sorted) |
| `inBoundingBox` | `{ minLon, minLat, maxLon, maxLat, selection?\|categories[]?, limit? }` (lon-first) | FeatureCollection |
| `byType` | `{ lat, lon, radiusMeters, key, value, limit? }` | FeatureCollection |
| `discoverCategories` | `{ lat, lon, radiusMeters }` XOR `{ minLon, minLat, maxLon, maxLat }` | `{ categories:[{categoryId,count}], meta }` |
| `nearestAddress` | `{ lat, lon, radiusMeters? }` | `{ found, address, snapDistanceMeters }` |
| `runOverpassQL` | `{ query, timeoutSec?, maxSizeBytes? }` | `{ elements, metadata{ isTruncated, elementCount } }` |

## FlowMCP integration

```js
import { FlowMcpAdapter } from 'geo-osm-toolkit'

const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: 'geo-overpass' } )
const result = await FlowMcpAdapter.executeMethod( { method: 'nearPoint', params: { /* … */ } } )
```

## DuckDB backend (local)

Backend B (Memo 155) is a **server-less, offline** OSM query path: a Geofabrik
extract is baked once into a native `.duckdb` with a **persisted RTREE** index
(the whole reason to bake — the RTREE only exists on native tables, ~21× on
selective spatial queries; not "smaller memory"). It answers *"what is around
me"* from a cold local snapshot, with no rate limits.

**Dependencies** (both optional peers — the live Overpass path works without them):

- `@duckdb/node-api` (npm) — the DuckDB driver, injected by the schema (DI).
- QuackOSM (Python) — reconstructs node→way→polygon geometry during the bake.

**Bake** (`scripts/build-db.mjs`, env-var driven — never argv):

```bash
OSM_PBF=/path/germany-latest.osm.pbf \
OSM_PY=/path/venv/bin/python \
OSM_DB="$HOME/.flowmcp/data/osm/osm-poi.duckdb" \
OSM_SCRATCH=/path/scratch \
node scripts/build-db.mjs
```

It runs QuackOSM (`scripts/osm_export.py`) → GeoParquet (POI + admin polygons) →
native `.duckdb` (+RTREE + `meta.buildDate`) → **atomic swap** onto `OSM_DB`.

**Query** — every method takes an already-open DuckDB connection (DI):

```js
import { OsmDuckQuery } from 'geo-osm-toolkit'

// index-correct radius: RTREE envelope prefilter + exact ST_Distance_Sphere
const { results } = await OsmDuckQuery.nearPoint( { connection, lat, lon, radiusMeters, limit } )
await OsmDuckQuery.byType( { connection, lat, lon, radiusMeters, key: 'amenity', value: 'pharmacy' } )
await OsmDuckQuery.isIn( { connection, lat, lon } )   // enclosing admin boundaries
await OsmDuckQuery.health( { connection } )            // counts + buildDate + spatial probe
```

**Refresh** — the extract is deliberately frozen; "upgrading" is a periodic full
re-bake with an atomic swap (see the `osm-refresh` skill). The `geoOsmHealth`
tool's staleness signal (`GEO-OSM-HEALTH-005`) is *when*; the skill is *how*.

## Over-fetch > under-fetch (Memo 100 R16)

One union query = one API slot; ten single queries = ten slots + cooldowns →
429. Clause count is not the limit; result size is. The builder therefore always
emits `out tags center;` (never `out geom`), keeps a radius ceiling (2000 m) and
sends a descriptive `User-Agent` (a generic one triggers HTTP 406).

## Scope

Point/area POI discovery only. **No routing, no topology.** Events are not in OSM
(use kulturdaten.berlin). S-Bahn is folded into station/halt (not cleanly
separable outside Berlin/Hamburg); `stop_position` is never exposed.

## Error Codes

See [docs/error-codes.md](./docs/error-codes.md). Overpass prefixes: `OVP-CLIENT-*`
(engine), `QB-*` (query builder), `CAT-*` (catalog), `SEL-*` (selections),
`NORM-*` (normalizer), `ODM-*` / `ODM-QL-*` (methods / raw-query guards). DuckDB
backend prefixes: `OSM-CONV-*` (converter), `OSM-QUERY-*` (query), `OSM-BUILD-*`
(build script), `OSM-EXPORT-*` (QuackOSM export).

## Data policy & attribution

All results carry the live ODbL attribution from the Overpass response in
`meta.licence` / `properties.licence`. Data © OpenStreetMap contributors.

## Tests

```bash
npm test                  # jest unit suite (no network)
npm run test:coverage:src # coverage (>=80% enforced)
npm run test:live         # live integration against overpass-api.de
npm run test:osm          # DuckDB backend integration (needs @duckdb/node-api)
```

## License

MIT
