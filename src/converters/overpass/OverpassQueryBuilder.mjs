//
// OverpassQueryBuilder
// --------------------
// Renders a list of clause objects ({ element, key, op, value }) into ONE
// Overpass union query — the central "over-fetch > under-fetch" rule (Memo 100
// R16): one union query = one API slot, instead of N separate requests.
//
// Two geometry families: `around:` (radius in METERS around a point) and bbox
// ((minlat,minlon,maxlat,maxlon) per clause). `out tags center;` is always used
// (never `out geom`) to keep the response small. Clause keys/values are
// validated against an injection-safe charset (defence in depth — the curated
// catalog/selection inputs are trusted, but the builder never trusts blindly).
//

const SAFE_KEY = /^[A-Za-z0-9_:]+$/
const SAFE_VALUE = /^[^"\\\n\r]+$/


export class OverpassQueryBuilder {
    static buildAround( { clauses, lat, lon, radiusMeters, timeoutSec = 30, maxSizeBytes = 0 } ) {
        OverpassQueryBuilder.#assertClauses( { clauses } )
        const geom = `around:${radiusMeters},${lat},${lon}`
        const body = clauses
            .map( ( clause ) => OverpassQueryBuilder.#renderClause( { clause, geom } ) )
            .join( '\n  ' )
        return { ql: OverpassQueryBuilder.#wrap( { body, timeoutSec, maxSizeBytes } ) }
    }


    static buildBbox( { clauses, minLon, minLat, maxLon, maxLat, timeoutSec = 30, maxSizeBytes = 0 } ) {
        OverpassQueryBuilder.#assertClauses( { clauses } )
        const geom = `${minLat},${minLon},${maxLat},${maxLon}`
        const body = clauses
            .map( ( clause ) => OverpassQueryBuilder.#renderClause( { clause, geom } ) )
            .join( '\n  ' )
        return { ql: OverpassQueryBuilder.#wrap( { body, timeoutSec, maxSizeBytes } ) }
    }


    static #wrap( { body, timeoutSec, maxSizeBytes } ) {
        const maxSizePart = maxSizeBytes > 0 ? `[maxsize:${maxSizeBytes}]` : ''
        const header = `[out:json][timeout:${timeoutSec}]${maxSizePart};`
        return `${header}\n(\n  ${body}\n);\nout tags center;`
    }


    static #renderClause( { clause, geom } ) {
        const { element, key, op, value } = clause
        const allowedElements = [ 'node', 'way', 'relation', 'nwr' ]
        if( !allowedElements.includes( element ) ) {
            throw new Error( `QB-001: invalid element '${element}'` )
        }
        if( op !== '=' && op !== '~' ) {
            throw new Error( `QB-002: invalid op '${op}' (allowed: = or ~)` )
        }
        if( typeof key !== 'string' || !SAFE_KEY.test( key ) ) {
            throw new Error( `QB-003: unsafe tag key '${key}'` )
        }
        if( typeof value !== 'string' || !SAFE_VALUE.test( value ) ) {
            throw new Error( `QB-004: unsafe tag value '${value}'` )
        }
        return `${element}["${key}"${op}"${value}"](${geom});`
    }


    static #assertClauses( { clauses } ) {
        if( !Array.isArray( clauses ) || clauses.length === 0 ) {
            throw new Error( 'QB-005: clauses must be a non-empty array' )
        }
        return { ok: true }
    }
}
