//
// OsmDuckQuery
// ------------
// Read-only queries over a baked OSM `.duckdb` (see OsmDuckConverter). Every
// method takes an already-open @duckdb/node-api connection (`connection`) so the
// class stays pure and testable; the schema/handler owns opening + spatial LOAD.
//
// Index discipline (Memo 155 F8/Kap.4): `around`/radius does NOT use the RTREE
// via ST_Distance_Sphere alone. We prefilter with a CONSTANT envelope
// `ST_Intersects( geom, ST_MakeEnvelope( bbox ) )` (RTREE_INDEX_SCAN) and then
// re-check the exact great-circle distance. `is_in` is a baked boundary polygon
// `ST_Contains`. No silent defaults: radius/limit are explicit + capped.
//

import { SelectionRegistry } from '../overpass/SelectionRegistry.mjs'
import { CategoryCatalog } from '../overpass/CategoryCatalog.mjs'


const MAX_RADIUS_METERS = 25000
const MAX_BBOX_SPAN_DEG = 1
const DISCOVERY_SAMPLE = 5000
const LARGE_BBOX_DEG = 0.05
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 50
const LICENCE = 'OpenStreetMap contributors (ODbL) — local extract via QuackOSM/DuckDB'


export class OsmDuckQuery {
    static async nearPoint( { connection, lat, lon, radiusMeters, tagKey, tagValues, selection, categories, limit } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#assertCoordinate( { lat, lon } )
        const radius = OsmDuckQuery.#assertRadius( { radiusMeters } )
        const cappedLimit = OsmDuckQuery.#cap( { limit } )
        const box = OsmDuckQuery.#bbox( { lat, lon, radiusMeters: radius } )
        // ST_Distance_Sphere expects [lat, lon] axis order (measured: ST_Point(13,52)
        // to ST_Point(14,52) gives 111 km, the lat/lon form 68.5 km — the true 1° of
        // longitude at 52°N). Both points are therefore built as ST_Point( lat, lon ).
        const point = `ST_Point( ${lat}, ${lon} )`
        // The RTREE envelope prefilter runs on the raw geom (works for POINT and
        // POLYGON). Exact distance uses the materialised centroid columns because
        // ST_Distance_Sphere only accepts POINT geometries (area-mapped POIs like
        // building=* are polygons).
        const centroid = 'ST_Point( lat, lon )'
        const envelope = `ST_MakeEnvelope( ${box.minLon}, ${box.minLat}, ${box.maxLon}, ${box.maxLat} )`
        const tagClause = OsmDuckQuery.#filterClause( { tagKey, tagValues, selection, categories } )
        const sql = [
            OsmDuckQuery.#candidates( { envelope } ),
            "SELECT feature_id, lon, lat, tags[ 'name' ] AS name, tags,",
            `  ST_Distance_Sphere( ${centroid}, ${point} ) AS distance_meters`,
            'FROM candidates',
            `WHERE ST_Distance_Sphere( ${centroid}, ${point} ) <= ${radius}`,
            tagClause,
            'ORDER BY distance_meters ASC',
            `LIMIT ${cappedLimit}`
        ].filter( ( line ) => line.length > 0 ).join( '\n' )
        const rows = await OsmDuckQuery.#rows( { connection, sql } )
        const results = rows
            .map( ( row ) => OsmDuckQuery.#feature( { row } ) )
        return { results, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, resultCount: results.length, radiusMeters: radius } }
    }


    static async byType( { connection, lat, lon, radiusMeters, key, value, limit } ) {
        if( typeof key !== 'string' || key.length === 0 ) { throw new Error( 'OSM-QUERY-005: key is required for byType' ) }
        if( typeof value !== 'string' || value.length === 0 ) { throw new Error( 'OSM-QUERY-006: value is required for byType' ) }
        return OsmDuckQuery.nearPoint( { connection, lat, lon, radiusMeters, tagKey: key, tagValues: [ value ], limit } )
    }


    // Overpass parity (local): the same curated selections/categories, but as a
    // bounding-box query. Exactly one filter (tag | selection | categories) or none.
    static async inBoundingBox( { connection, minLon, minLat, maxLon, maxLat, tagKey, tagValues, selection, categories, limit } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#envelope( { minLon, minLat, maxLon, maxLat } )
        const cappedLimit = OsmDuckQuery.#cap( { limit } )
        const filter = OsmDuckQuery.#filterClause( { tagKey, tagValues, selection, categories } )
        const sql = [
            OsmDuckQuery.#areaCandidates( { minLon, minLat, maxLon, maxLat } ),
            "SELECT feature_id, lon, lat, tags[ 'name' ] AS name, tags, NULL AS distance_meters",
            'FROM candidates',
            'WHERE true',
            filter,
            'ORDER BY feature_id',
            `LIMIT ${cappedLimit}`
        ].filter( ( line ) => line.length > 0 ).join( '\n' )
        const rows = await OsmDuckQuery.#rows( { connection, sql } )
        const results = rows
            .map( ( row ) => OsmDuckQuery.#feature( { row } ) )
        return { results, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, resultCount: results.length, bbox: [ minLon, minLat, maxLon, maxLat ] } }
    }


    static async countInBoundingBox( { connection, minLon, minLat, maxLon, maxLat, tagKey, tagValues, selection, categories } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#envelope( { minLon, minLat, maxLon, maxLat } )
        const filter = OsmDuckQuery.#filterClause( { tagKey, tagValues, selection, categories } )
        const sql = [
            OsmDuckQuery.#areaCandidates( { minLon, minLat, maxLon, maxLat } ),
            'SELECT count(*) AS n',
            'FROM candidates',
            'WHERE true',
            filter
        ].filter( ( line ) => line.length > 0 ).join( '\n' )
        const rows = await OsmDuckQuery.#rows( { connection, sql } )
        return { count: Number( rows[ 0 ][ 'n' ] ), metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, bbox: [ minLon, minLat, maxLon, maxLat ] } }
    }


    // "What is here?": classify the POIs around a point against the category
    // catalog and count per category (sample capped at DISCOVERY_SAMPLE rows).
    static async discoverCategories( { connection, lat, lon, radiusMeters } ) {
        const { results } = await OsmDuckQuery.#nearRaw( { connection, lat, lon, radiusMeters, limit: DISCOVERY_SAMPLE } )
        const counts = results
            .map( ( feature ) => CategoryCatalog.classify( { tags: feature.tags } ) )
            .filter( ( id ) => id !== null )
            .reduce( ( acc, id ) => { acc[ id ] = ( acc[ id ] === undefined ? 0 : acc[ id ] ) + 1; return acc }, {} )
        const categories = Object.entries( counts )
            .map( ( [ id, count ] ) => ( { id, count } ) )
            .sort( ( a, b ) => b.count - a.count )
        return { categories, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, sampled: results.length, sampleCap: DISCOVERY_SAMPLE } }
    }


    // Nearest address from the map database (osm-map.duckdb, table `addresses`).
    static async nearestAddress( { connection, lat, lon, radiusMeters } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#assertCoordinate( { lat, lon } )
        const radius = OsmDuckQuery.#assertRadius( { radiusMeters } )
        const box = OsmDuckQuery.#bbox( { lat, lon, radiusMeters: radius } )
        // [lat, lon] axis order for ST_Distance_Sphere (see nearPoint); geom is lon/lat.
        const point = `ST_Point( ${lat}, ${lon} )`
        const sql = [
            'SELECT feature_id, street, place, housenumber, postcode, city, ST_X( geom ) AS lon, ST_Y( geom ) AS lat,',
            `  ST_Distance_Sphere( ST_FlipCoordinates( geom ), ${point} ) AS distance_meters`,
            'FROM addresses',
            `WHERE ST_Intersects( geom, ST_MakeEnvelope( ${box.minLon}, ${box.minLat}, ${box.maxLon}, ${box.maxLat} ) )`,
            `  AND ST_Distance_Sphere( ST_FlipCoordinates( geom ), ${point} ) <= ${radius}`,
            'ORDER BY distance_meters ASC',
            'LIMIT 1'
        ].join( '\n' )
        const rows = await OsmDuckQuery.#rows( { connection, sql } )
        const address = rows.length === 0
            ? null
            : {
                osm_id: rows[ 0 ][ 'feature_id' ],
                street: rows[ 0 ][ 'street' ],
                place: rows[ 0 ][ 'place' ],
                housenumber: rows[ 0 ][ 'housenumber' ],
                postcode: rows[ 0 ][ 'postcode' ],
                city: rows[ 0 ][ 'city' ],
                lat: Number( rows[ 0 ][ 'lat' ] ),
                lon: Number( rows[ 0 ][ 'lon' ] ),
                distanceMeters: Math.round( Number( rows[ 0 ][ 'distance_meters' ] ) * 10 ) / 10
            }
        return { address, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, radiusMeters: radius } }
    }


    static async isIn( { connection, lat, lon } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#assertCoordinate( { lat, lon } )
        const point = `ST_Point( ${lon}, ${lat} )`
        const sql = [
            'SELECT feature_id, name, admin_level',
            'FROM boundaries',
            `WHERE ST_Contains( geom, ${point} )`,
            '  AND name IS NOT NULL',
            'ORDER BY admin_level DESC NULLS LAST'
        ].join( '\n' )
        const rows = await OsmDuckQuery.#rows( { connection, sql } )
        const areas = rows
            .map( ( row ) => ( { featureId: row[ 'feature_id' ], name: row[ 'name' ], adminLevel: row[ 'admin_level' ] === null || row[ 'admin_level' ] === undefined ? null : Number( row[ 'admin_level' ] ) } ) )
        return { areas, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, resultCount: areas.length } }
    }


    static async health( { connection } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        const poiCount = await OsmDuckQuery.#scalarCount( { connection, table: 'poi' } )
        const boundaryCount = await OsmDuckQuery.#scalarCount( { connection, table: 'boundaries' } )
        const buildDate = await OsmDuckQuery.#metaValue( { connection, key: 'buildDate' } )
        const spatialSql = await OsmDuckQuery.#spatialProbe( { connection } )
        return { poiCount, boundaryCount, buildDate, spatialSql, tables: [ 'poi', 'boundaries', 'meta' ] }
    }


    // Stage 1 of every spatial query: the RTREE envelope scan, MATERIALIZED so the
    // optimizer cannot merge the tag predicates into it. Merged, DuckDB falls back
    // to a sequential scan over all POIs (measured: 24 s instead of milliseconds).
    static #candidates( { envelope } ) {
        return `WITH candidates AS MATERIALIZED ( SELECT feature_id, lon, lat, tags, geom FROM poi WHERE ST_Intersects( geom, ${envelope} ) )`
    }


    // Large areas (side > LARGE_BBOX_DEG, e.g. a whole city) return hundreds of
    // thousands of RTREE candidates; there the tag filter is the selective part,
    // so filter on tags first and bound by the stored centroid lon/lat instead.
    static #areaCandidates( { minLon, minLat, maxLon, maxLat } ) {
        const large = maxLon - minLon > LARGE_BBOX_DEG || maxLat - minLat > LARGE_BBOX_DEG
        if( large ) {
            return `WITH candidates AS ( SELECT feature_id, lon, lat, tags, geom FROM poi WHERE lon BETWEEN ${minLon} AND ${maxLon} AND lat BETWEEN ${minLat} AND ${maxLat} )`
        }
        const envelope = `ST_MakeEnvelope( ${minLon}, ${minLat}, ${maxLon}, ${maxLat} )`
        return OsmDuckQuery.#candidates( { envelope } )
    }


    static #filterClause( { tagKey, tagValues, selection, categories } ) {
        const hasTag = tagKey !== undefined && tagKey !== null && tagKey !== ''
        const hasSelection = selection !== undefined && selection !== null && selection !== ''
        const hasCategories = categories !== undefined && categories !== null
        const given = [ hasTag, hasSelection, hasCategories ].filter( ( flag ) => flag === true ).length
        if( given > 1 ) { throw new Error( 'OSM-QUERY-009: give at most one of tagKey, selection, categories' ) }
        if( hasSelection ) { return OsmDuckQuery.#clausesSql( { clauses: SelectionRegistry.get( { selection } ).clauses } ) }
        if( hasCategories ) { return OsmDuckQuery.#clausesSql( { clauses: CategoryCatalog.resolve( { categories } ).clauses } ) }
        return OsmDuckQuery.#tagClause( { tagKey, tagValues } )
    }


    // Overpass clause { element, key, op, value } -> SQL predicate. element
    // 'node' restricts to OSM nodes (feature_id 'node/...'); op '=' is exact,
    // op '~' is a regular expression (RE2), as in Overpass.
    static #clausesSql( { clauses } ) {
        const predicates = clauses
            .map( ( clause ) => {
                const key = OsmDuckQuery.#escape( { text: clause.key } )
                const value = OsmDuckQuery.#escape( { text: clause.value } )
                const match = clause.op === '='
                    ? `tags[ '${key}' ] = '${value}'`
                    : `regexp_matches( tags[ '${key}' ], '${value}' )`
                const element = clause.element === 'node' ? " AND feature_id LIKE 'node/%'" : ''
                return `( ${match}${element} )`
            } )
        return `  AND ( ${predicates.join( ' OR ' )} )`
    }


    static async #nearRaw( { connection, lat, lon, radiusMeters, limit } ) {
        return OsmDuckQuery.nearPoint( { connection, lat, lon, radiusMeters, limit } )
    }


    static #envelope( { minLon, minLat, maxLon, maxLat } ) {
        const values = [ minLon, minLat, maxLon, maxLat ]
        if( values.some( ( v ) => typeof v !== 'number' || !Number.isFinite( v ) ) ) { throw new Error( 'OSM-QUERY-010: minLon, minLat, maxLon, maxLat must be finite numbers' ) }
        if( minLon >= maxLon || minLat >= maxLat ) { throw new Error( 'OSM-QUERY-011: bbox needs minLon < maxLon and minLat < maxLat' ) }
        if( maxLon - minLon > MAX_BBOX_SPAN_DEG || maxLat - minLat > MAX_BBOX_SPAN_DEG ) { throw new Error( `OSM-QUERY-012: bbox too large (max ${MAX_BBOX_SPAN_DEG} degree per side)` ) }
        return `ST_MakeEnvelope( ${minLon}, ${minLat}, ${maxLon}, ${maxLat} )`
    }


    static #tagClause( { tagKey, tagValues } ) {
        if( tagKey === undefined || tagKey === null || tagKey === '' ) { return '' }
        if( typeof tagKey !== 'string' ) { throw new Error( 'OSM-QUERY-007: tagKey must be a string' ) }
        const key = OsmDuckQuery.#escape( { text: tagKey } )
        if( tagValues === undefined || tagValues === null || ( Array.isArray( tagValues ) && tagValues.length === 0 ) ) {
            return `  AND tags[ '${key}' ] IS NOT NULL`
        }
        if( !Array.isArray( tagValues ) ) { throw new Error( 'OSM-QUERY-008: tagValues must be an array' ) }
        const list = tagValues
            .map( ( value ) => `'${OsmDuckQuery.#escape( { text: String( value ) } )}'` )
            .join( ', ' )
        return `  AND tags[ '${key}' ] IN ( ${list} )`
    }


    static #feature( { row } ) {
        const distance = row[ 'distance_meters' ] === null || row[ 'distance_meters' ] === undefined ? null : Math.round( Number( row[ 'distance_meters' ] ) * 10 ) / 10
        return {
            osm_id: row[ 'feature_id' ],
            name: row[ 'name' ] === undefined ? null : row[ 'name' ],
            lat: Number( row[ 'lat' ] ),
            lon: Number( row[ 'lon' ] ),
            distanceMeters: distance,
            tags: OsmDuckQuery.#plainTags( { tags: row[ 'tags' ] } )
        }
    }


    static #plainTags( { tags } ) {
        if( tags === null || tags === undefined ) { return {} }
        if( tags instanceof Map ) { return Object.fromEntries( tags ) }
        // @duckdb/node-api returns MAP columns as DuckDBMapValue { entries: [ { key, value } ] }
        if( Array.isArray( tags.entries ) ) {
            return Object.fromEntries( tags.entries.map( ( entry ) => [ String( entry.key ), entry.value === null ? null : String( entry.value ) ] ) )
        }
        return tags
    }


    static #bbox( { lat, lon, radiusMeters } ) {
        const dLat = radiusMeters / 111320
        const dLon = radiusMeters / ( 111320 * Math.cos( lat * Math.PI / 180 ) )
        return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon }
    }


    static async #rows( { connection, sql } ) {
        const reader = await connection.runAndReadAll( sql )
        return reader.getRowObjects()
    }


    static async #scalarCount( { connection, table } ) {
        const rows = await OsmDuckQuery.#rows( { connection, sql: `SELECT count(*) AS n FROM ${table}` } )
        return Number( rows[ 0 ][ 'n' ] )
    }


    static async #metaValue( { connection, key } ) {
        const rows = await OsmDuckQuery.#rows( { connection, sql: `SELECT value FROM meta WHERE key = '${OsmDuckQuery.#escape( { text: key } )}'` } )
        if( rows.length === 0 ) { return null }
        return rows[ 0 ][ 'value' ]
    }


    static async #spatialProbe( { connection } ) {
        try {
            await OsmDuckQuery.#rows( { connection, sql: 'SELECT ST_Distance_Sphere( ST_Point( 0, 0 ), ST_Point( 0, 1 ) ) AS d' } )
            return true
        } catch( error ) {
            return false
        }
    }


    static #assertConnection( { connection } ) {
        if( connection === undefined || connection === null ) { throw new Error( 'OSM-QUERY-001: an open DuckDB connection must be injected' ) }
        return { ok: true }
    }


    static #assertCoordinate( { lat, lon } ) {
        if( typeof lat !== 'number' || !Number.isFinite( lat ) || lat < -90 || lat > 90 ) { throw new Error( 'OSM-QUERY-002: lat must be a finite number in [-90, 90]' ) }
        if( typeof lon !== 'number' || !Number.isFinite( lon ) || lon < -180 || lon > 180 ) { throw new Error( 'OSM-QUERY-003: lon must be a finite number in [-180, 180]' ) }
        return { ok: true }
    }


    static #assertRadius( { radiusMeters } ) {
        if( typeof radiusMeters !== 'number' || !Number.isFinite( radiusMeters ) || radiusMeters <= 0 ) { throw new Error( 'OSM-QUERY-004: radiusMeters must be a positive finite number (no silent default)' ) }
        if( radiusMeters > MAX_RADIUS_METERS ) { return MAX_RADIUS_METERS }
        return radiusMeters
    }


    static #cap( { limit } ) {
        if( typeof limit !== 'number' || !Number.isFinite( limit ) || limit <= 0 ) { return DEFAULT_LIMIT }
        if( limit > MAX_LIMIT ) { return MAX_LIMIT }
        return Math.floor( limit )
    }


    static #escape( { text } ) {
        return String( text ).replace( /'/g, "''" )
    }
}
