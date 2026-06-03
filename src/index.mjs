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
