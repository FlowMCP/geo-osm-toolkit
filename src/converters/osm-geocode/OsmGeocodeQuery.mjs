//
// OsmGeocodeQuery
// ---------------
// Local forward and reverse geocoding over the two baked OSM files:
//   osm-map.duckdb  tables `addresses` (street, housenumber, postcode, city, geom)
//                   and `streets` (name, geom)
//   osm-poi.duckdb  tables `boundaries` (admin polygons) and `poi` (tags, lat, lon)
// Both are ATTACHed to ONE connection by the caller; the catalog names are passed
// explicitly (`catalogs: { map, poi }`), nothing is assumed.
//
// Forward ladder: house number -> street (addresses, then street geometry) ->
// named object (poi) -> place (admin boundary). A city narrows every step through
// its boundary polygon, so addresses without an `addr:city` tag are still found.
// The answer is `found`, `ambiguous` (with candidates) or `not_found` — never a
// guessed hit. Lookups filter by name first: a spatial RTREE scan over a whole
// city envelope is far slower than the name scan (measured 25 s vs ~1 s).
//

const LICENCE = 'OpenStreetMap contributors (ODbL) — local extract via DuckDB'
const CATALOG_PATTERN = /^[a-z_][a-z0-9_]*$/
const STREET_SUFFIX = /(straße|strasse|str\.?)$/
const HOUSE_PATTERN = /^(.*\D)\s+(\d+\s?[a-zA-Z]?(?:\s?[-/]\s?\d+\s?[a-zA-Z]?)?)$/
const POSTCODE_PATTERN = /\b(\d{5})\b/
const CANDIDATE_CAP = 2000
const CANDIDATE_LIST = 10
const DOMINANT_SHARE = 0.8
const SPREAD_METERS = { houseNumber: 500, street: 8000, poi: 3000, postalCode: 15000, place: 5000 }
const MAX_REVERSE_RADIUS = 1000
const EARTH_RADIUS_METERS = 6371008.8
const ADMIN_LEVELS = { 4: 'federalState', 6: 'district', 8: 'municipality' }


export class OsmGeocodeQuery {

    // Split free text "Street 10, 10709 City" into its parts. Returns null fields
    // for parts that are not present; a single part without a number is a place.
    static parseQuery( { query } ) {
        if( typeof query !== 'string' || query.trim().length === 0 ) {
            throw new Error( 'OSM-GEOCODE-001: query must be a non-empty string' )
        }
        const postcodeMatch = query.match( POSTCODE_PATTERN )
        const postcode = postcodeMatch === null ? null : postcodeMatch[ 1 ]
        const parts = query
            .replace( POSTCODE_PATTERN, ' ' )
            .split( ',' )
            .map( ( part ) => part.replace( /\s+/g, ' ' ).trim() )
            .filter( ( part ) => part.length > 0 )
        const first = parts.length > 0 ? parts[ 0 ] : null
        const house = first === null ? null : first.match( HOUSE_PATTERN )
        const city = parts.length >= 2 ? parts[ parts.length - 1 ] : null
        const parsed = {
            street: house !== null ? house[ 1 ].trim() : ( parts.length >= 2 ? first : null ),
            housenumber: house !== null ? house[ 2 ].replace( /\s/g, '' ) : null,
            postcode,
            city,
            place: house === null && parts.length === 1 ? first : null
        }

        return { parsed }
    }


    static async forward( { connection, catalogs, street, housenumber, postcode, city, place } ) {
        OsmGeocodeQuery.#assertConnection( { connection } )
        const { map, poi } = OsmGeocodeQuery.#assertCatalogs( { catalogs } )
        const input = {
            street: OsmGeocodeQuery.#text( { value: street } ),
            housenumber: OsmGeocodeQuery.#text( { value: housenumber } ),
            postcode: OsmGeocodeQuery.#text( { value: postcode } ),
            city: OsmGeocodeQuery.#text( { value: city } ),
            place: OsmGeocodeQuery.#text( { value: place } )
        }
        if( input.street === null && input.place === null ) {
            throw new Error( 'OSM-GEOCODE-002: street or place is required' )
        }
        const { areas } = input.city === null
            ? { areas: [] }
            : await OsmGeocodeQuery.#areas( { connection, poi, name: input.city } )
        const scope = { connection, map, poi, input, areas }
        const ladder = input.street !== null
            ? [ OsmGeocodeQuery.#addressStep, OsmGeocodeQuery.#streetStep, OsmGeocodeQuery.#poiStep ]
            : [ OsmGeocodeQuery.#placeStep, OsmGeocodeQuery.#postalStep ]
        const result = await ladder.reduce( async ( previous, step ) => {
            const done = await previous
            if( done !== null ) { return done }
            return step( scope )
        }, Promise.resolve( null ) )
        const answer = result === null
            ? { status: 'not_found', anchorLevel: null, location: null, candidates: [] }
            : result

        return { status: answer.status, anchorLevel: answer.anchorLevel, location: answer.location, candidates: answer.candidates, input, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, cityAreas: areas.map( ( a ) => a.featureId ) } }
    }


    static async reverse( { connection, catalogs, lat, lon, radiusMeters } ) {
        OsmGeocodeQuery.#assertConnection( { connection } )
        const { map, poi } = OsmGeocodeQuery.#assertCatalogs( { catalogs } )
        if( typeof lat !== 'number' || !Number.isFinite( lat ) || lat < -90 || lat > 90 ) { throw new Error( 'OSM-GEOCODE-003: lat must be a finite number in [-90, 90]' ) }
        if( typeof lon !== 'number' || !Number.isFinite( lon ) || lon < -180 || lon > 180 ) { throw new Error( 'OSM-GEOCODE-003: lon must be a finite number in [-180, 180]' ) }
        if( typeof radiusMeters !== 'number' || !Number.isFinite( radiusMeters ) || radiusMeters <= 0 || radiusMeters > MAX_REVERSE_RADIUS ) {
            throw new Error( `OSM-GEOCODE-004: radiusMeters must be in (0, ${MAX_REVERSE_RADIUS}]` )
        }
        const dLat = radiusMeters / 111320
        const dLon = radiusMeters / ( 111320 * Math.cos( lat * Math.PI / 180 ) )
        // [lat, lon] axis order for ST_Distance_Sphere; geom is lon/lat.
        const point = `ST_Point( ${lat}, ${lon} )`
        const sql = [
            'SELECT feature_id, street, place, housenumber, postcode, city, ST_X( geom ) AS lon, ST_Y( geom ) AS lat,',
            `  ST_Distance_Sphere( ST_FlipCoordinates( geom ), ${point} ) AS distance_meters`,
            `FROM ${map}.addresses`,
            `WHERE ST_Intersects( geom, ST_MakeEnvelope( ${lon - dLon}, ${lat - dLat}, ${lon + dLon}, ${lat + dLat} ) )`,
            `  AND ST_Distance_Sphere( ST_FlipCoordinates( geom ), ${point} ) <= ${radiusMeters}`,
            'ORDER BY distance_meters ASC, feature_id ASC',
            'LIMIT 1'
        ].join( '\n' )
        const rows = await OsmGeocodeQuery.#rows( { connection, sql } )
        const address = rows.length === 0 ? null : Object.assign( OsmGeocodeQuery.#location( { row: rows[ 0 ] } ), { distanceMeters: Math.round( Number( rows[ 0 ][ 'distance_meters' ] ) * 10 ) / 10 } )
        const { admin } = await OsmGeocodeQuery.#admin( { connection, poi, lat, lon } )

        return { address, admin, metadata: { source: 'osm', backend: 'duckdb', licence: LICENCE, radiusMeters } }
    }


    static async #addressStep( { connection, map, poi, input, areas } ) {
        const { rows } = await OsmGeocodeQuery.#addressRows( { connection, map, poi, input, areas } )
        if( rows.length === 0 ) { return null }
        const wanted = input.housenumber === null ? null : input.housenumber.toLowerCase().replace( /\s/g, '' )
        const normalized = ( row ) => String( row[ 'housenumber' ] ).toLowerCase().replace( /\s/g, '' )
        const exact = wanted === null ? [] : rows.filter( ( row ) => normalized( row ) === wanted )
        const ranged = wanted === null || exact.length > 0
            ? []
            : rows.filter( ( row ) => OsmGeocodeQuery.#inRange( { housenumber: normalized( row ), wanted } ) )
        const houses = exact.length > 0 ? exact : ranged
        if( houses.length > 0 ) { return OsmGeocodeQuery.#decide( { rows: houses, anchorLevel: 'houseNumber' } ) }

        return OsmGeocodeQuery.#decide( { rows, anchorLevel: 'street' } )
    }


    static async #streetStep( { connection, map, poi, input, areas } ) {
        if( input.city !== null && areas.length === 0 ) { return null }
        const { variants } = OsmGeocodeQuery.#streetVariants( { street: input.street } )
        const sql = [
            'SELECT feature_id, name AS street, NULL AS housenumber, NULL AS postcode, NULL AS city,',
            '  ST_X( ST_ClosestPoint( geom, ST_Centroid( geom ) ) ) AS lon, ST_Y( ST_ClosestPoint( geom, ST_Centroid( geom ) ) ) AS lat',
            `FROM ${map}.streets`,
            `WHERE lower( name ) IN ( ${variants.map( ( v ) => OsmGeocodeQuery.#quote( { text: v } ) ).join( ', ' )} )`,
            `LIMIT ${CANDIDATE_CAP}`
        ].join( '\n' )
        const found = await OsmGeocodeQuery.#rows( { connection, sql } )
        const { rows } = await OsmGeocodeQuery.#inAreas( { connection, poi, rows: found, areas, cityTag: null } )
        if( rows.length === 0 ) { return null }

        return OsmGeocodeQuery.#decide( { rows, anchorLevel: 'street' } )
    }


    // A named object (square, park, landmark) inside the city: only with a city,
    // the poi table has no name index and is scanned inside the city box.
    static async #poiStep( { connection, poi, input, areas } ) {
        if( input.housenumber !== null || areas.length === 0 ) { return null }
        const boxes = areas
            .map( ( a ) => `( lat BETWEEN ${a.minLat} AND ${a.maxLat} AND lon BETWEEN ${a.minLon} AND ${a.maxLon} )` )
            .join( ' OR ' )
        const sql = [
            "SELECT feature_id, tags['name'] AS street, NULL AS housenumber, NULL AS postcode, NULL AS city, lon, lat",
            `FROM ${poi}.poi`,
            `WHERE ( ${boxes} ) AND lower( tags['name'] ) = ${OsmGeocodeQuery.#quote( { text: input.street.toLowerCase() } )}`,
            `LIMIT ${CANDIDATE_CAP}`
        ].join( '\n' )
        const found = await OsmGeocodeQuery.#rows( { connection, sql } )
        const { rows } = await OsmGeocodeQuery.#inAreas( { connection, poi, rows: found, areas, cityTag: null } )
        if( rows.length === 0 ) { return null }

        return OsmGeocodeQuery.#decide( { rows, anchorLevel: 'poi' } )
    }


    static async #placeStep( { connection, poi, input } ) {
        const sql = [
            'SELECT feature_id, NULL AS street, NULL AS housenumber, NULL AS postcode, name AS city, admin_level,',
            '  ST_X( ST_PointOnSurface( geom ) ) AS lon, ST_Y( ST_PointOnSurface( geom ) ) AS lat',
            `FROM ${poi}.boundaries`,
            `WHERE lower( name ) = ${OsmGeocodeQuery.#quote( { text: input.place.toLowerCase() } )}`,
            'ORDER BY admin_level ASC, feature_id ASC'
        ].join( '\n' )
        const rows = await OsmGeocodeQuery.#rows( { connection, sql } )
        if( rows.length === 0 ) { return null }

        return OsmGeocodeQuery.#decide( { rows, anchorLevel: 'place' } )
    }


    static async #postalStep( { connection, map, input } ) {
        if( input.postcode === null ) { return null }
        const sql = [
            'SELECT feature_id, street, housenumber, postcode, city, ST_X( geom ) AS lon, ST_Y( geom ) AS lat',
            `FROM ${map}.addresses WHERE postcode = ${OsmGeocodeQuery.#quote( { text: input.postcode } )}`,
            `LIMIT ${CANDIDATE_CAP}`
        ].join( '\n' )
        const rows = await OsmGeocodeQuery.#rows( { connection, sql } )
        if( rows.length === 0 ) { return null }

        return OsmGeocodeQuery.#decide( { rows, anchorLevel: 'postalCode' } )
    }


    // Addresses on the street (all house numbers), narrowed by postcode and city.
    static async #addressRows( { connection, map, poi, input, areas } ) {
        const { variants } = OsmGeocodeQuery.#streetVariants( { street: input.street } )
        const cityClause = input.city === null
            ? null
            : [ `lower( city ) = ${OsmGeocodeQuery.#quote( { text: input.city.toLowerCase() } )}` ]
                .concat( areas.map( ( a ) => `( city IS NULL AND ST_X( geom ) BETWEEN ${a.minLon} AND ${a.maxLon} AND ST_Y( geom ) BETWEEN ${a.minLat} AND ${a.maxLat} )` ) )
                .join( ' OR ' )
        const where = [
            `lower( street ) IN ( ${variants.map( ( v ) => OsmGeocodeQuery.#quote( { text: v } ) ).join( ', ' )} )`,
            input.postcode === null ? null : `postcode = ${OsmGeocodeQuery.#quote( { text: input.postcode } )}`,
            cityClause === null ? null : `( ${cityClause} )`
        ].filter( ( clause ) => clause !== null )
        const sql = [
            'SELECT feature_id, street, housenumber, postcode, city, ST_X( geom ) AS lon, ST_Y( geom ) AS lat',
            `FROM ${map}.addresses`,
            `WHERE ${where.join( ' AND ' )}`,
            `LIMIT ${CANDIDATE_CAP}`
        ].join( '\n' )
        const found = await OsmGeocodeQuery.#rows( { connection, sql } )
        if( input.city === null ) { return { rows: found } }

        return OsmGeocodeQuery.#inAreas( { connection, poi, rows: found, areas, cityTag: input.city } )
    }


    // Keep rows whose city tag matches, plus rows proven inside a city polygon.
    static async #inAreas( { connection, poi, rows, areas, cityTag } ) {
        const wanted = cityTag === null ? null : cityTag.toLowerCase()
        const tagged = rows.filter( ( row ) => wanted !== null && typeof row[ 'city' ] === 'string' && row[ 'city' ].toLowerCase() === wanted )
        const open = rows
            .map( ( row, index ) => ( { row, index } ) )
            .filter( ( { row } ) => !tagged.includes( row ) )
            .filter( ( { row } ) => areas.some( ( a ) => Number( row[ 'lon' ] ) >= a.minLon && Number( row[ 'lon' ] ) <= a.maxLon && Number( row[ 'lat' ] ) >= a.minLat && Number( row[ 'lat' ] ) <= a.maxLat ) )
        if( open.length === 0 ) { return { rows: tagged } }
        const values = open.map( ( { row, index } ) => `( ${index}, ${Number( row[ 'lon' ] )}, ${Number( row[ 'lat' ] )} )` ).join( ', ' )
        const ids = areas.map( ( a ) => OsmGeocodeQuery.#quote( { text: a.featureId } ) ).join( ', ' )
        const sql = [
            `SELECT DISTINCT p.i AS i, b.name AS area FROM ( VALUES ${values} ) AS p( i, lon, lat )`,
            `JOIN ${poi}.boundaries b ON b.feature_id IN ( ${ids} ) AND ST_Contains( b.geom, ST_Point( p.lon, p.lat ) )`
        ].join( '\n' )
        const inside = await OsmGeocodeQuery.#rows( { connection, sql } )
        const areaOf = new Map( inside.map( ( r ) => [ Number( r[ 'i' ] ), r[ 'area' ] ] ) )
        const contained = open
            .filter( ( { index } ) => areaOf.has( index ) )
            .map( ( { row, index } ) => Object.assign( {}, row, { city: row[ 'city' ] === null || row[ 'city' ] === undefined ? areaOf.get( index ) : row[ 'city' ] } ) )

        return { rows: tagged.concat( contained ) }
    }


    static async #areas( { connection, poi, name } ) {
        const sql = [
            'SELECT feature_id, admin_level, ST_XMin( geom ) AS min_lon, ST_YMin( geom ) AS min_lat, ST_XMax( geom ) AS max_lon, ST_YMax( geom ) AS max_lat',
            `FROM ${poi}.boundaries WHERE lower( name ) = ${OsmGeocodeQuery.#quote( { text: name.toLowerCase() } )}`,
            'ORDER BY feature_id'
        ].join( '\n' )
        const rows = await OsmGeocodeQuery.#rows( { connection, sql } )
        const areas = rows.map( ( row ) => ( {
            featureId: row[ 'feature_id' ],
            minLon: Number( row[ 'min_lon' ] ), minLat: Number( row[ 'min_lat' ] ),
            maxLon: Number( row[ 'max_lon' ] ), maxLat: Number( row[ 'max_lat' ] )
        } ) )

        return { areas }
    }


    static async #admin( { connection, poi, lat, lon } ) {
        const sql = [
            'SELECT name, admin_level FROM ' + poi + '.boundaries',
            `WHERE ST_Contains( geom, ST_Point( ${lon}, ${lat} ) ) AND name IS NOT NULL`,
            'ORDER BY admin_level ASC'
        ].join( '\n' )
        const rows = await OsmGeocodeQuery.#rows( { connection, sql } )
        const admin = rows.reduce( ( acc, row ) => {
            const key = ADMIN_LEVELS[ Number( row[ 'admin_level' ] ) ]
            if( key !== undefined && acc[ key ] === null ) { acc[ key ] = row[ 'name' ] }
            return acc
        }, { federalState: null, district: null, municipality: null } )

        return { admin }
    }


    // The densest cluster (candidates within the level's spread of one point) wins
    // when it holds DOMINANT_SHARE of all candidates; its representative is the
    // member nearest to the cluster mean. Otherwise the answer is ambiguous.
    static #decide( { rows, anchorLevel } ) {
        const limit = SPREAD_METERS[ anchorLevel ]
        const points = rows.map( ( row ) => ( { row, lat: Number( row[ 'lat' ] ), lon: Number( row[ 'lon' ] ) } ) )
        const cluster = points
            .map( ( center ) => points.filter( ( p ) => OsmGeocodeQuery.#meters( { a: center, b: p } ) <= limit ) )
            .reduce( ( best, members ) => members.length > best.length ? members : best, [] )
        if( cluster.length >= points.length * DOMINANT_SHARE ) {
            const { pick } = OsmGeocodeQuery.#representative( { points: cluster } )
            return { status: 'found', anchorLevel, location: OsmGeocodeQuery.#location( { row: pick.row } ), candidates: [], candidateCount: rows.length }
        }
        const groups = points.reduce( ( acc, p ) => {
            const key = `${p.row[ 'city' ] === null ? '' : String( p.row[ 'city' ] ).toLowerCase()}|${Math.round( p.lat * 20 )}|${Math.round( p.lon * 20 )}`
            if( !acc.has( key ) ) { acc.set( key, [] ) }
            acc.get( key ).push( p )
            return acc
        }, new Map() )
        const candidates = Array.from( groups.values() )
            .sort( ( a, b ) => b.length - a.length )
            .slice( 0, CANDIDATE_LIST )
            .map( ( group ) => OsmGeocodeQuery.#location( { row: OsmGeocodeQuery.#representative( { points: group } ).pick.row } ) )

        return { status: 'ambiguous', anchorLevel, location: null, candidates, candidateCount: rows.length }
    }


    // "10-13" covers 10..13, "10;12" or "10,12" lists single numbers.
    static #inRange( { housenumber, wanted } ) {
        const target = Number( wanted )
        if( !Number.isInteger( target ) ) { return false }
        const range = housenumber.match( /^(\d+)-(\d+)$/ )
        if( range !== null ) { return target >= Number( range[ 1 ] ) && target <= Number( range[ 2 ] ) }

        return housenumber.split( /[;,]/ ).some( ( part ) => part === wanted )
    }


    static #representative( { points } ) {
        const mean = {
            lat: points.reduce( ( sum, p ) => sum + p.lat, 0 ) / points.length,
            lon: points.reduce( ( sum, p ) => sum + p.lon, 0 ) / points.length
        }
        const pick = points
            .map( ( p ) => ( { p, d: OsmGeocodeQuery.#meters( { a: mean, b: p } ) } ) )
            .sort( ( x, y ) => x.d - y.d || String( x.p.row[ 'feature_id' ] ).localeCompare( String( y.p.row[ 'feature_id' ] ) ) )[ 0 ].p

        return { pick }
    }


    static #location( { row } ) {
        const value = ( key ) => row[ key ] === undefined || row[ key ] === null ? null : String( row[ key ] )

        return {
            osmId: value( 'feature_id' ),
            street: value( 'street' ),
            housenumber: value( 'housenumber' ),
            postcode: value( 'postcode' ),
            city: value( 'city' ),
            lat: Number( row[ 'lat' ] ),
            lon: Number( row[ 'lon' ] )
        }
    }


    static #streetVariants( { street } ) {
        const lower = street.toLowerCase().replace( /\s+/g, ' ' ).trim()
        const base = lower.replace( STREET_SUFFIX, '' )
        const variants = STREET_SUFFIX.test( lower )
            ? [ `${base}straße`, `${base}strasse`, `${base}str.` ]
            : [ lower ]

        return { variants }
    }


    static #meters( { a, b } ) {
        const toRad = ( deg ) => deg * Math.PI / 180
        const dLat = toRad( b.lat - a.lat )
        const dLon = toRad( b.lon - a.lon )
        const h = Math.sin( dLat / 2 ) ** 2 + Math.cos( toRad( a.lat ) ) * Math.cos( toRad( b.lat ) ) * Math.sin( dLon / 2 ) ** 2

        return 2 * EARTH_RADIUS_METERS * Math.asin( Math.sqrt( h ) )
    }


    static #text( { value } ) {
        if( value === undefined || value === null ) { return null }
        const text = String( value ).trim()

        return text.length === 0 ? null : text
    }


    static async #rows( { connection, sql } ) {
        const reader = await connection.runAndReadAll( sql )

        return reader.getRowObjects()
    }


    static #quote( { text } ) {
        return `'${String( text ).replace( /'/g, "''" )}'`
    }


    static #assertConnection( { connection } ) {
        if( connection === undefined || connection === null ) { throw new Error( 'OSM-GEOCODE-005: an open DuckDB connection must be injected' ) }

        return { ok: true }
    }


    static #assertCatalogs( { catalogs } ) {
        const valid = catalogs !== undefined && catalogs !== null
            && CATALOG_PATTERN.test( String( catalogs.map ) ) && CATALOG_PATTERN.test( String( catalogs.poi ) )
        if( !valid ) { throw new Error( 'OSM-GEOCODE-006: catalogs { map, poi } must name the attached osm-map and osm-poi databases' ) }

        return { map: catalogs.map, poi: catalogs.poi }
    }
}
