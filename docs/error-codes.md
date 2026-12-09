# OVP / Geo-Overpass Error Codes

Format: `PREFIX-NNN` (or `PREFIX-<HTTP>`). Every code is thrown as an `Error`
with the code as the message prefix. Severity: all are ERROR (the method aborts).

## Engine — `OverpassClient` (`OVP-CLIENT-*`)

| Code | Meaning |
|------|---------|
| `OVP-CLIENT-001` | `ql` must be a non-empty string |
| `OVP-CLIENT-406` | Overpass rejected the request (missing/invalid User-Agent) |
| `OVP-CLIENT-429` | Rate limit / gateway timeout (HTTP 429/504) after retries |
| `OVP-CLIENT-HTTP` | Other non-2xx HTTP status from Overpass |

## Query Builder — `OverpassQueryBuilder` (`QB-*`)

| Code | Meaning |
|------|---------|
| `QB-001` | Invalid element (allowed: node, way, relation, nwr) |
| `QB-002` | Invalid op (allowed: `=` or `~`) |
| `QB-003` | Unsafe tag key (injection guard) |
| `QB-004` | Unsafe tag value (injection guard) |
| `QB-005` | Clauses must be a non-empty array |

## Catalog — `CategoryCatalog` (`CAT-*`)

| Code | Meaning |
|------|---------|
| `CAT-001` | `categories` must be a non-empty array |
| `CAT-002` | Unknown category id(s) — no silent skip |

## Selections — `SelectionRegistry` (`SEL-*`)

| Code | Meaning |
|------|---------|
| `SEL-001` | Unknown selection id |

## Normalizer — `FeatureNormalizer` (`NORM-*`)

| Code | Meaning |
|------|---------|
| `NORM-001` | `elements` must be an array |
| `NORM-002` | `licence` (attribution) is required — no feature ships without it |

## Methods — `OverpassDefaultMethods` (`ODM-*`, `ODM-QL-*`)

| Code | Meaning |
|------|---------|
| `ODM-001` | `key` is required (byType) |
| `ODM-002` | `value` is required (byType) |
| `ODM-003` | discoverCategories: provide exactly one of point or bbox (no silent default) |
| `ODM-QL-001` | runOverpassQL: query must be a non-empty string |
| `ODM-QL-002` | runOverpassQL: only `[out:json]` is allowed |
| `ODM-QL-003` | runOverpassQL: query must contain a filter (tag/around/bbox/area) |

## Adding new codes

Pick the right prefix, use the next free number, document it here in the same
turn the code is introduced.

## Routing query — `OsmRouteQuery` (`OSM-ROUTE-*`)

| Code | Meaning |
|------|---------|
| `OSM-ROUTE-001` | Connection with `runAndReadAll()` required (open `osm-route.duckdb`, spatial loaded) |
| `OSM-ROUTE-002` | A point is not `{ lat, lon }` within range |
| `OSM-ROUTE-003` | `to` must be an array of 1..50 points |
| `OSM-ROUTE-004` | Unknown mode (allowed: foot, bike, car) |
| `OSM-ROUTE-005` | `speedKmh` missing or outside 1..200 |
| `OSM-ROUTE-007` | `includeGeometry` must be true or false |
| `OSM-ROUTE-008` | No usable way within ~300 m of the origin |
| `OSM-ROUTE-009` | Points span more than 0.5° (~50 km) |

Unreachable targets are not errors: they come back as `reachable: false` with a `reason`.

## Routing build — `OsmRouteConverter` (`OSM-ROUTE-BUILD-*`) and `scripts/build-route.mjs` (`OSM-ROUTE-SCRIPT-*`)

| Code | Meaning |
|------|---------|
| `OSM-ROUTE-BUILD-001` | Connection with `run()` required |
| `OSM-ROUTE-BUILD-002` | A path or build date is empty |
| `OSM-ROUTE-BUILD-003` | Region name must match `[a-z0-9-]+` |
| `OSM-ROUTE-BUILD-004` | `regions` must be a non-empty array |
| `OSM-ROUTE-BUILD-005` | `partitions` must be an integer 1..256 |
| `OSM-ROUTE-BUILD-006` | `onStep` progress callback must be a function |
| `OSM-ROUTE-SCRIPT-001` | Required environment variable missing |
| `OSM-ROUTE-SCRIPT-002` | Input `.osm.pbf` not found |
| `OSM-ROUTE-SCRIPT-003` | Stage files missing for a region (run step `stage` first) |
| `OSM-ROUTE-SCRIPT-004` | A stale `<db>.building` exists |
| `OSM-ROUTE-SCRIPT-005` | `OSM_ROUTE_STEP` is not `stage` or `assemble` |

## Geocoding — `OsmGeocodeQuery` (`OSM-GEOCODE-*`)

| Code | Meaning |
|------|---------|
| `OSM-GEOCODE-001` | `parseQuery`: query is empty or not a string |
| `OSM-GEOCODE-002` | `forward`: neither street nor place given |
| `OSM-GEOCODE-003` | `reverse`: lat/lon outside the valid range |
| `OSM-GEOCODE-004` | `reverse`: radiusMeters not in (0, 1000] |
| `OSM-GEOCODE-005` | No open DuckDB connection injected |
| `OSM-GEOCODE-006` | `catalogs { map, poi }` missing or not a plain identifier |
