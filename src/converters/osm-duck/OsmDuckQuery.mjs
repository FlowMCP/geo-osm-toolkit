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

const MAX_RADIUS_METERS = 25000
const MAX_LIMIT = 500
const DEFAULT_LIMIT = 50
const LICENCE = 'OpenStreetMap contributors (ODbL) — local extract via QuackOSM/DuckDB'


export class OsmDuckQuery {
    static async nearPoint( { connection, lat, lon, radiusMeters, tagKey, tagValues, limit } ) {
        OsmDuckQuery.#assertConnection( { connection } )
        OsmDuckQuery.#assertCoordinate( { lat, lon } )
        const radius = OsmDuckQuery.#assertRadius( { radiusMeters } )
        const cappedLimit = OsmDuckQuery.#cap( { limit } )
        const box = OsmDuckQuery.#bbox( { lat, lon, radiusMeters: radius } )
        const point = `ST_Point( ${lon}, ${lat} )`
        // The RTREE envelope prefilter runs on the raw geom (works for POINT and
        // POLYGON). Exact distance uses the materialised centroid ST_Point(lon,lat)
        // because ST_Distance_Sphere only accepts POINT geometries (area-mapped POIs
        // like building=* are polygons).
        const centroid = 'ST_Point( lon, lat )'
        const envelope = `ST_MakeEnvelope( ${box.minLon}, ${box.minLat}, ${box.maxLon}, ${box.maxLat} )`
        const tagClause = OsmDuckQuery.#tagClause( { tagKey, tagValues } )
        const sql = [
            "SELECT feature_id, lon, lat, tags[ 'name' ] AS name, tags,",
            `  ST_Distance_Sphere( ${centroid}, ${point} ) AS distance_meters`,
            'FROM poi',
            `WHERE ST_Intersects( geom, ${envelope} )`,
            tagClause,
            `  AND ST_Distance_Sphere( ${centroid}, ${point} ) <= ${radius}`,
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
