import { OverpassClient } from './OverpassClient.mjs'
import { OverpassQueryBuilder } from './OverpassQueryBuilder.mjs'
import { CategoryCatalog } from './CategoryCatalog.mjs'
import { SelectionRegistry } from './SelectionRegistry.mjs'
import { FeatureNormalizer } from './FeatureNormalizer.mjs'
import { Validation } from '../../shared/Validation.mjs'


//
// OverpassDefaultMethods
// ----------------------
// The shared geo method family on top of the Live-Query engine. The eskalation
// ladder (Memo 100 Kap. 9.4): selection -> categories[] -> discoverCategories
// -> runOverpassQL. `selection` XOR `categories[]` always collapses to ONE union
// query. Radius is always in METERS. No silent defaults: a selector is required
// where the memo says so.
//

const MAX_RADIUS_METERS = 2000

const METHOD_CATALOG = [
    {
        name: 'nearPoint',
        params: {
            lat:          { type: 'number',  required: true,  description: 'Center latitude (WGS84)' },
            lon:          { type: 'number',  required: true,  description: 'Center longitude (WGS84)' },
            radiusMeters: { type: 'number',  required: true,  description: 'Search radius in METERS (max 2000)' },
            selection:    { type: 'string',  required: false, description: 'Pre-built selection id (XOR categories)' },
            categories:   { type: 'array',   required: false, description: 'Category ids to combine into one query (XOR selection)' },
            limit:        { type: 'integer', required: false, default: 50, description: 'Max results' }
        }
    },
    {
        name: 'inBoundingBox',
        params: {
            minLon:     { type: 'number',  required: true,  description: 'West bound (WGS84 longitude, lon-first RFC 7946)' },
            minLat:     { type: 'number',  required: true,  description: 'South bound (WGS84 latitude)' },
            maxLon:     { type: 'number',  required: true,  description: 'East bound (WGS84 longitude)' },
            maxLat:     { type: 'number',  required: true,  description: 'North bound (WGS84 latitude)' },
            selection:  { type: 'string',  required: false, description: 'Pre-built selection id (XOR categories)' },
            categories: { type: 'array',   required: false, description: 'Category ids to combine into one query (XOR selection)' },
            limit:      { type: 'integer', required: false, default: 100, description: 'Max results' }
        }
    },
    {
        name: 'byType',
        params: {
            lat:          { type: 'number',  required: true,  description: 'Center latitude (WGS84)' },
            lon:          { type: 'number',  required: true,  description: 'Center longitude (WGS84)' },
            radiusMeters: { type: 'number',  required: true,  description: 'Search radius in METERS (max 2000)' },
            key:          { type: 'string',  required: true,  description: 'OSM tag key (e.g. amenity)' },
            value:        { type: 'string',  required: true,  description: 'OSM tag value (e.g. restaurant)' },
            limit:        { type: 'integer', required: false, default: 50, description: 'Max results' }
        }
    },
    {
        name: 'discoverCategories',
        params: {
            lat:          { type: 'number', required: false, description: 'Center latitude (XOR bbox)' },
            lon:          { type: 'number', required: false, description: 'Center longitude (XOR bbox)' },
            radiusMeters: { type: 'number', required: false, description: 'Radius in METERS (with lat/lon)' },
            minLon:       { type: 'number', required: false, description: 'bbox west (XOR radius form)' },
            minLat:       { type: 'number', required: false, description: 'bbox south' },
            maxLon:       { type: 'number', required: false, description: 'bbox east' },
            maxLat:       { type: 'number', required: false, description: 'bbox north' }
        }
    },
    {
        name: 'nearestAddress',
        params: {
            lat:          { type: 'number',  required: true,  description: 'Latitude (WGS84)' },
            lon:          { type: 'number',  required: true,  description: 'Longitude (WGS84)' },
            radiusMeters: { type: 'number',  required: false, default: 250, description: 'Search radius in METERS (max 2000)' }
        }
    },
    {
        name: 'runOverpassQL',
        params: {
            query:        { type: 'string',  required: true,  description: 'Raw OverpassQL (must contain a filter/bbox/area)' },
            timeoutSec:   { type: 'integer', required: false, default: 30, description: 'Server timeout in seconds' },
            maxSizeBytes: { type: 'integer', required: false, default: 0,  description: 'Server maxsize in bytes (0 = server default)' }
        }
    }
]


export class OverpassDefaultMethods {
    static getAllMethods() {
        return METHOD_CATALOG.map( ( m ) => ( { ...m } ) )
    }


    static getMethodByName( { name } ) {
        const method = METHOD_CATALOG.find( ( m ) => m.name === name )
        if( !method ) { throw new Error( `Unknown method: ${name}` ) }
        return { ...method }
    }


    static async nearPoint( { lat, lon, radiusMeters, selection = null, categories = null, limit = 50 } ) {
        OverpassDefaultMethods.#assert( { struct: Validation.coordinate( { lat, lon } ) } )
        OverpassDefaultMethods.#assert( { struct: Validation.radiusMeters( { radiusMeters, maxRadiusMeters: MAX_RADIUS_METERS } ) } )
        const { clauses } = OverpassDefaultMethods.#resolveSelector( { selection, categories } )
        const { ql } = OverpassQueryBuilder.buildAround( { clauses, lat, lon, radiusMeters, timeoutSec: 30 } )
        const { elements, meta } = await OverpassClient.query( { ql } )
        const fc = FeatureNormalizer.toFeatureCollection( {
            elements, licence: meta.attribution, center: { lat, lon },
            categoryOf: ( { tags } ) => CategoryCatalog.classify( { tags } ), limit
        } )
        return { ...fc, meta: { ...fc.meta, fromCache: meta.fromCache } }
    }


    static async inBoundingBox( { minLon, minLat, maxLon, maxLat, selection = null, categories = null, limit = 100 } ) {
        OverpassDefaultMethods.#assert( { struct: Validation.boundingBox( { minLon, minLat, maxLon, maxLat } ) } )
        const { clauses } = OverpassDefaultMethods.#resolveSelector( { selection, categories } )
        const { ql } = OverpassQueryBuilder.buildBbox( { clauses, minLon, minLat, maxLon, maxLat, timeoutSec: 30 } )
        const { elements, meta } = await OverpassClient.query( { ql } )
        const fc = FeatureNormalizer.toFeatureCollection( {
            elements, licence: meta.attribution, center: null,
            categoryOf: ( { tags } ) => CategoryCatalog.classify( { tags } ), limit
        } )
        return { ...fc, meta: { ...fc.meta, fromCache: meta.fromCache } }
    }


    static async byType( { lat, lon, radiusMeters, key, value, limit = 50 } ) {
        OverpassDefaultMethods.#assert( { struct: Validation.coordinate( { lat, lon } ) } )
        OverpassDefaultMethods.#assert( { struct: Validation.radiusMeters( { radiusMeters, maxRadiusMeters: MAX_RADIUS_METERS } ) } )
        if( typeof key !== 'string' || key.length === 0 ) { throw new Error( 'ODM-001: key is required' ) }
        if( typeof value !== 'string' || value.length === 0 ) { throw new Error( 'ODM-002: value is required' ) }
        const clauses = [ { element: 'nwr', key, op: '=', value } ]
        const { ql } = OverpassQueryBuilder.buildAround( { clauses, lat, lon, radiusMeters, timeoutSec: 30 } )
        const { elements, meta } = await OverpassClient.query( { ql } )
        const fc = FeatureNormalizer.toFeatureCollection( {
            elements, licence: meta.attribution, center: { lat, lon },
            categoryOf: ( { tags } ) => CategoryCatalog.classify( { tags } ), limit
        } )
        return { ...fc, meta: { ...fc.meta, fromCache: meta.fromCache } }
    }


    static async discoverCategories( { lat = null, lon = null, radiusMeters = null, minLon = null, minLat = null, maxLon = null, maxLat = null } ) {
        const hasPoint = lat !== null && lon !== null && radiusMeters !== null
        const hasBbox = minLon !== null && minLat !== null && maxLon !== null && maxLat !== null
        if( hasPoint === hasBbox ) {
            throw new Error( 'ODM-003: provide exactly one of {lat,lon,radiusMeters} or {minLon,minLat,maxLon,maxLat} (no silent default)' )
        }
        const { clauses } = CategoryCatalog.discoveryClauses()
        const built = hasPoint
            ? OverpassQueryBuilder.buildAround( { clauses, lat, lon, radiusMeters, timeoutSec: 40 } )
            : OverpassQueryBuilder.buildBbox( { clauses, minLon, minLat, maxLon, maxLat, timeoutSec: 40 } )
        const { elements, meta } = await OverpassClient.query( { ql: built.ql } )

        const counts = new Map()
        elements
            .forEach( ( element ) => {
                const id = CategoryCatalog.classify( { tags: element.tags } )
                if( id === null ) { return }
                counts.set( id, ( counts.get( id ) === undefined ? 0 : counts.get( id ) ) + 1 )
            } )
        const categories = [ ...counts.entries() ]
            .map( ( [ categoryId, count ] ) => ( { categoryId, count } ) )
            .sort( ( a, b ) => b.count - a.count )
        return { categories, meta: { source: 'overpass', licence: meta.attribution, scanned: elements.length, fromCache: meta.fromCache } }
    }


    static async nearestAddress( { lat, lon, radiusMeters = 250 } ) {
        OverpassDefaultMethods.#assert( { struct: Validation.coordinate( { lat, lon } ) } )
        OverpassDefaultMethods.#assert( { struct: Validation.radiusMeters( { radiusMeters, maxRadiusMeters: MAX_RADIUS_METERS } ) } )
        const clauses = [ { element: 'nwr', key: 'addr:housenumber', op: '~', value: '.' } ]
        const { ql } = OverpassQueryBuilder.buildAround( { clauses, lat, lon, radiusMeters, timeoutSec: 30 } )
        const { elements, meta } = await OverpassClient.query( { ql } )
        const fc = FeatureNormalizer.toFeatureCollection( {
            elements, licence: meta.attribution, center: { lat, lon }, categoryOf: null, limit: 1
        } )
        if( fc.features.length === 0 ) {
            return { found: false, address: null, snapDistanceMeters: null, meta: { source: 'overpass', licence: meta.attribution } }
        }
        const nearest = fc.features[ 0 ]
        const tags = nearest.properties.tags
        return {
            found: true,
            address: {
                housenumber: tags[ 'addr:housenumber' ] === undefined ? null : tags[ 'addr:housenumber' ],
                street: tags[ 'addr:street' ] === undefined ? null : tags[ 'addr:street' ],
                postcode: tags[ 'addr:postcode' ] === undefined ? null : tags[ 'addr:postcode' ],
                city: tags[ 'addr:city' ] === undefined ? null : tags[ 'addr:city' ]
            },
            coordinates: nearest.geometry.coordinates,
            osm_id: nearest.properties.osm_id,
            snapDistanceMeters: nearest.properties._distanceMeters,
            meta: { source: 'overpass', licence: meta.attribution, fromCache: meta.fromCache }
        }
    }


    static async runOverpassQL( { query, timeoutSec = 30, maxSizeBytes = 0 } ) {
        const guarded = OverpassDefaultMethods.#guardRawQuery( { query, timeoutSec, maxSizeBytes } )
        const { elements, meta } = await OverpassClient.query( { ql: guarded.ql } )
        return {
            elements,
            metadata: {
                source: 'overpass',
                licence: meta.attribution,
                elementCount: elements.length,
                isTruncated: meta.isTruncated === true,
                remark: meta.remark === undefined ? null : meta.remark,
                fromCache: meta.fromCache,
                effectiveQuery: guarded.ql
            }
        }
    }


    // ----- guards / helpers -------------------------------------------------

    static #guardRawQuery( { query, timeoutSec, maxSizeBytes } ) {
        if( typeof query !== 'string' || query.trim().length === 0 ) {
            throw new Error( 'ODM-QL-001: query must be a non-empty string' )
        }
        const lower = query.toLowerCase()
        if( lower.includes( '[out:xml]' ) || lower.includes( 'out:csv' ) ) {
            throw new Error( 'ODM-QL-002: only [out:json] is allowed' )
        }
        const hasFilter = query.includes( 'around:' )
            || query.includes( '[bbox:' )
            || /\(\s*-?\d/.test( query )
            || query.includes( 'area' )
            || /\[\s*"/.test( query )
            || /\["?[a-z]/i.test( query )
        if( !hasFilter ) {
            throw new Error( 'ODM-QL-003: query must contain a filter (tag, around:, bbox or area) — unbounded queries are rejected' )
        }

        // Strip any client-supplied settings header, then prepend our own.
        const withoutHeader = query.replace( /^\s*\[out:[^\]]*\][^;]*;/i, '' ).trim()
        const maxSizePart = maxSizeBytes > 0 ? `[maxsize:${maxSizeBytes}]` : ''
        const header = `[out:json][timeout:${timeoutSec}]${maxSizePart};`
        const ql = `${header}\n${withoutHeader}`
        return { ql }
    }


    static #resolveSelector( { selection, categories } ) {
        OverpassDefaultMethods.#assert( { struct: Validation.selector( { selection, categories } ) } )
        if( selection !== null ) {
            const { clauses } = SelectionRegistry.get( { selection } )
            return { clauses }
        }
        return CategoryCatalog.resolve( { categories } )
    }


    static #assert( { struct } ) {
        if( !struct.status ) { throw new Error( struct.messages.join( '; ' ) ) }
        return { ok: true }
    }
}
