//
// OverpassClient
// --------------
// The Live-Query engine for the Overpass add-on. It encapsulates the four
// Memo-092 blockers that the geo provider must NOT carry itself:
//
//   1. Rate-Limit  -> a single-slot minimum interval between requests + one
//                     bounded retry on HTTP 429 / 504 (no busy loop).
//   2. Cache       -> in-memory response cache keyed by the exact query string
//                     with a TTL (repeated identical queries cost one slot).
//   3. ToS / ODbL  -> a descriptive User-Agent header is always sent (a missing
//                     or generic UA triggers HTTP 406 at overpass-api.de).
//   4. Keyless     -> no API key, no signup; the public endpoint is the default.
//
// Static class with module-level state (matches the add-on family style). For
// tests, `configure({ fetchImpl })` injects a fake fetch and `reset()` restores
// defaults and clears the cache. No silent defaults: configure only overrides
// the fields actually passed.
//

const DEFAULTS = {
    endpoint: 'https://overpass-api.de/api/interpreter',
    userAgent: 'geo-overpass-toolkit/0.1.0 (+https://github.com/FlowMCP/geo-overpass-toolkit)',
    minIntervalMs: 1000,
    cacheTtlMs: 300000,
    maxRetries: 1,
    retryDelayMs: 2000
}

const STATE = {
    config: { ...DEFAULTS },
    fetchImpl: null,
    cache: new Map(),
    lastRequestAt: 0,
    now: () => Date.now(),
    sleep: ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) )
}


export class OverpassClient {
    static configure( { endpoint, userAgent, minIntervalMs, cacheTtlMs, maxRetries, retryDelayMs, fetchImpl, now, sleep } = {} ) {
        if( endpoint !== undefined ) { STATE.config.endpoint = endpoint }
        if( userAgent !== undefined ) { STATE.config.userAgent = userAgent }
        if( minIntervalMs !== undefined ) { STATE.config.minIntervalMs = minIntervalMs }
        if( cacheTtlMs !== undefined ) { STATE.config.cacheTtlMs = cacheTtlMs }
        if( maxRetries !== undefined ) { STATE.config.maxRetries = maxRetries }
        if( retryDelayMs !== undefined ) { STATE.config.retryDelayMs = retryDelayMs }
        if( fetchImpl !== undefined ) { STATE.fetchImpl = fetchImpl }
        if( now !== undefined ) { STATE.now = now }
        if( sleep !== undefined ) { STATE.sleep = sleep }
        return { configured: true }
    }


    static reset() {
        STATE.config = { ...DEFAULTS }
        STATE.fetchImpl = null
        STATE.cache = new Map()
        STATE.lastRequestAt = 0
        STATE.now = () => Date.now()
        STATE.sleep = ( ms ) => new Promise( ( resolve ) => setTimeout( resolve, ms ) )
        return { reset: true }
    }


    static clearCache() {
        STATE.cache = new Map()
        return { cleared: true }
    }


    static getConfig() {
        return { ...STATE.config }
    }


    static async query( { ql } ) {
        if( typeof ql !== 'string' || ql.length === 0 ) {
            throw new Error( 'OVP-CLIENT-001: ql must be a non-empty string' )
        }

        const cached = OverpassClient.#readCache( { ql } )
        if( cached !== null ) {
            return { elements: cached.elements, meta: { ...cached.meta, fromCache: true } }
        }

        const result = await OverpassClient.#request( { ql, attempt: 0 } )
        OverpassClient.#writeCache( { ql, result } )
        return { elements: result.elements, meta: { ...result.meta, fromCache: false } }
    }


    static async #request( { ql, attempt } ) {
        await OverpassClient.#respectRateLimit()

        const fetchImpl = STATE.fetchImpl === null ? fetch : STATE.fetchImpl
        STATE.lastRequestAt = STATE.now()

        const response = await fetchImpl( STATE.config.endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': STATE.config.userAgent
            },
            body: new URLSearchParams( { data: ql } ).toString()
        } )

        const status = response.status
        if( status === 429 || status === 504 ) {
            if( attempt < STATE.config.maxRetries ) {
                await STATE.sleep( STATE.config.retryDelayMs )
                return OverpassClient.#request( { ql, attempt: attempt + 1 } )
            }
            throw new Error( `OVP-CLIENT-429: Overpass rate limit / gateway timeout (HTTP ${status}) after ${attempt + 1} attempt(s)` )
        }
        if( status === 406 ) {
            throw new Error( 'OVP-CLIENT-406: Overpass rejected the request (missing/invalid User-Agent)' )
        }
        if( status < 200 || status >= 300 ) {
            throw new Error( `OVP-CLIENT-HTTP: Overpass returned HTTP ${status}` )
        }

        const json = await response.json()
        const elements = Array.isArray( json.elements ) ? json.elements : []
        const remark = typeof json.remark === 'string' ? json.remark : null
        const meta = {
            generator: json.generator === undefined ? null : json.generator,
            attribution: OverpassClient.#attribution( { json } ),
            elementCount: elements.length,
            remark,
            isTruncated: remark !== null && /runtime error|out of memory|maxsize|timed out/i.test( remark )
        }
        return { elements, meta }
    }


    static async #respectRateLimit() {
        const elapsed = STATE.now() - STATE.lastRequestAt
        const wait = STATE.config.minIntervalMs - elapsed
        if( wait > 0 ) {
            await STATE.sleep( wait )
        }
        return { ok: true }
    }


    static #attribution( { json } ) {
        const fallback = 'Data © OpenStreetMap contributors, ODbL (overpass-api.de)'
        if( json.osm3s !== undefined && typeof json.osm3s.copyright === 'string' ) {
            return json.osm3s.copyright
        }
        return fallback
    }


    static #readCache( { ql } ) {
        const entry = STATE.cache.get( ql )
        if( entry === undefined ) { return null }
        if( STATE.now() - entry.storedAt > STATE.config.cacheTtlMs ) {
            STATE.cache.delete( ql )
            return null
        }
        return entry
    }


    static #writeCache( { ql, result } ) {
        STATE.cache.set( ql, { elements: result.elements, meta: result.meta, storedAt: STATE.now() } )
        return { stored: true }
    }
}
