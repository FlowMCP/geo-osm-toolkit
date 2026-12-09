// Internal building blocks
export { Validation } from './shared/Validation.mjs'

export { OverpassClient } from './converters/overpass/OverpassClient.mjs'
export { OverpassQueryBuilder } from './converters/overpass/OverpassQueryBuilder.mjs'
export { CategoryCatalog } from './converters/overpass/CategoryCatalog.mjs'
export { SelectionRegistry } from './converters/overpass/SelectionRegistry.mjs'
export { FeatureNormalizer } from './converters/overpass/FeatureNormalizer.mjs'


// FlowMCP Consumer API (Live-Query mode — Memo 100)
export { OverpassDefaultMethods } from './converters/overpass/OverpassDefaultMethods.mjs'
export { FlowMcpAdapter } from './adapters/FlowMcpAdapter.mjs'


// Backend B — local DuckDB (Memo 155): bake a Geofabrik extract into a native
// .duckdb (+RTREE) and query it server-less/offline. Driver is injected (DI).
export { OsmDuckConverter } from './converters/osm-duck/OsmDuckConverter.mjs'
export { OsmDuckQuery } from './converters/osm-duck/OsmDuckQuery.mjs'
export { OsmRouteConverter } from './converters/osm-route/OsmRouteConverter.mjs'
export { OsmRouteQuery } from './converters/osm-route/OsmRouteQuery.mjs'
export { OsmGeocodeQuery } from './converters/osm-geocode/OsmGeocodeQuery.mjs'
