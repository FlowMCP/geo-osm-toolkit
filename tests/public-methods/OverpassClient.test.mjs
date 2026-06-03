import { OverpassClient } from '../../src/converters/overpass/OverpassClient.mjs'

import { testConfig } from '../helpers/config.mjs'


const { sampleAttribution, sampleGenerator } = testConfig

const SAMPLE_QL = '[out:json][timeout:30];\n(\n  nwr["amenity"="cafe"](around:500,52.52,13.405);\n);\nout tags center;'

// Factory: create a fake fetch returning a configurable response
const createFakeFetch = ( { status = 200, elements = [], remark = undefined } = {} ) => {
    return async () => ( {
        status,
        json: async () => ( {
            generator: sampleGenerator,
            osm3s: { copyright: sampleAttribution },
            elements,
            ...(remark !== undefined ? { remark } : {})
        } )
    } )
}


describe( 'OverpassClient', () => {
    beforeEach( () => {
        OverpassClient.reset()
        OverpassClient.configure( { minIntervalMs: 0 } )
    } )

    afterAll( () => {
        OverpassClient.reset()
    } )


    // ------------------------------------------------------------------
    // configure() and getConfig()
    // ------------------------------------------------------------------
    describe( '.configure() / .getConfig()', () => {
        test( 'configure returns { configured: true }', () => {
            const result = OverpassClient.configure( { minIntervalMs: 0 } )

            expect( result ).toEqual( { configured: true } )
        } )


        test( 'getConfig returns a copy of current config', () => {
            OverpassClient.configure( { minIntervalMs: 0, cacheTtlMs: 1234 } )
            const cfg = OverpassClient.getConfig()

            expect( cfg.cacheTtlMs ).toBe( 1234 )
        } )


        test( 'getConfig does not return the internal state reference', () => {
            const a = OverpassClient.getConfig()
            const b = OverpassClient.getConfig()

            expect( a ).not.toBe( b )
        } )


        test( 'configure only overrides passed fields (no silent default wipe)', () => {
            OverpassClient.configure( { cacheTtlMs: 9999 } )
            const cfg = OverpassClient.getConfig()

            expect( cfg.cacheTtlMs ).toBe( 9999 )
            // minIntervalMs was set to 0 in beforeEach
            expect( cfg.minIntervalMs ).toBe( 0 )
        } )
    } )


    // ------------------------------------------------------------------
    // reset()
    // ------------------------------------------------------------------
    describe( '.reset()', () => {
        test( 'returns { reset: true }', () => {
            const result = OverpassClient.reset()

            expect( result ).toEqual( { reset: true } )
        } )


        test( 'restores default minIntervalMs of 1000 after reset', () => {
            OverpassClient.configure( { minIntervalMs: 0 } )
            OverpassClient.reset()
            const cfg = OverpassClient.getConfig()

            expect( cfg.minIntervalMs ).toBe( 1000 )
        } )
    } )


    // ------------------------------------------------------------------
    // clearCache()
    // ------------------------------------------------------------------
    describe( '.clearCache()', () => {
        test( 'returns { cleared: true }', () => {
            const result = OverpassClient.clearCache()

            expect( result ).toEqual( { cleared: true } )
        } )


        test( 'forces a fresh fetch after clearCache', async () => {
            let callCount = 0
            const countingFetch = async () => {
                callCount++
                return {
                    status: 200,
                    json: async () => ( {
                        generator: sampleGenerator,
                        osm3s: { copyright: sampleAttribution },
                        elements: []
                    } )
                }
            }

            OverpassClient.configure( { fetchImpl: countingFetch, minIntervalMs: 0 } )

            await OverpassClient.query( { ql: SAMPLE_QL } )
            OverpassClient.clearCache()
            await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( callCount ).toBe( 2 )
        } )
    } )


    // ------------------------------------------------------------------
    // query() — basic success path
    // ------------------------------------------------------------------
    describe( '.query()', () => {
        test( 'returns elements array and meta on success', async () => {
            const fakeElements = [ { type: 'node', id: 1, lat: 52.52, lon: 13.4, tags: { amenity: 'cafe' } } ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: fakeElements } ) } )

            const { elements, meta } = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( Array.isArray( elements ) ).toBe( true )
            expect( elements ).toHaveLength( 1 )
            expect( meta.attribution ).toBe( sampleAttribution )
            expect( meta.elementCount ).toBe( 1 )
        } )


        test( 'meta.fromCache is false on first call', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const { meta } = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( meta.fromCache ).toBe( false )
        } )


        test( 'meta.fromCache is true on second identical call', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            await OverpassClient.query( { ql: SAMPLE_QL } )
            const second = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( second.meta.fromCache ).toBe( true )
        } )


        test( 'second call does NOT invoke fetch again (cache hit)', async () => {
            let callCount = 0
            const countingFetch = async () => {
                callCount++
                return {
                    status: 200,
                    json: async () => ( {
                        generator: sampleGenerator,
                        osm3s: { copyright: sampleAttribution },
                        elements: []
                    } )
                }
            }

            OverpassClient.configure( { fetchImpl: countingFetch, minIntervalMs: 0 } )

            await OverpassClient.query( { ql: SAMPLE_QL } )
            await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( callCount ).toBe( 1 )
        } )


        test( 'different ql strings get separate cache entries', async () => {
            let callCount = 0
            const countingFetch = async () => {
                callCount++
                return {
                    status: 200,
                    json: async () => ( { generator: 'g', osm3s: { copyright: 'c' }, elements: [] } )
                }
            }

            OverpassClient.configure( { fetchImpl: countingFetch, minIntervalMs: 0 } )

            await OverpassClient.query( { ql: SAMPLE_QL } )
            await OverpassClient.query( { ql: SAMPLE_QL + 'X' } )

            expect( callCount ).toBe( 2 )
        } )


        test( 'meta.isTruncated is true when remark contains "maxsize"', async () => {
            OverpassClient.configure( {
                fetchImpl: createFakeFetch( { remark: 'runtime error: maxsize exceeded' } )
            } )

            const { meta } = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( meta.isTruncated ).toBe( true )
        } )


        test( 'meta.isTruncated is false when no remark', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const { meta } = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( meta.isTruncated ).toBe( false )
        } )


        test( 'uses fallback attribution when osm3s is missing', async () => {
            OverpassClient.configure( {
                fetchImpl: async () => ( {
                    status: 200,
                    json: async () => ( { generator: 'g', elements: [] } )
                } )
            } )

            const { meta } = await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( typeof meta.attribution ).toBe( 'string' )
            expect( meta.attribution.length ).toBeGreaterThan( 0 )
        } )


        // --- error / guard cases ---

        test( 'throws OVP-CLIENT-001 for empty ql string', async () => {
            await expect( OverpassClient.query( { ql: '' } ) ).rejects.toThrow( 'OVP-CLIENT-001' )
        } )


        test( 'throws OVP-CLIENT-001 for non-string ql', async () => {
            await expect( OverpassClient.query( { ql: null } ) ).rejects.toThrow( 'OVP-CLIENT-001' )
        } )


        test( 'throws OVP-CLIENT-406 on HTTP 406', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { status: 406 } ) } )

            await expect( OverpassClient.query( { ql: SAMPLE_QL } ) ).rejects.toThrow( 'OVP-CLIENT-406' )
        } )


        test( 'throws OVP-CLIENT-HTTP on HTTP 500', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { status: 500 } ) } )

            await expect( OverpassClient.query( { ql: SAMPLE_QL } ) ).rejects.toThrow( 'OVP-CLIENT-HTTP' )
        } )


        test( 'throws OVP-CLIENT-429 after exhausting retries on 429', async () => {
            const sleepCalls = []
            const fakeSleep = async ( ms ) => { sleepCalls.push( ms ) }

            OverpassClient.configure( {
                fetchImpl: createFakeFetch( { status: 429 } ),
                maxRetries: 1,
                retryDelayMs: 0,
                sleep: fakeSleep,
                minIntervalMs: 0
            } )

            await expect( OverpassClient.query( { ql: SAMPLE_QL } ) ).rejects.toThrow( 'OVP-CLIENT-429' )
            expect( sleepCalls ).toHaveLength( 1 )
        } )


        test( 'retries once on 429 before failing (sleep called)', async () => {
            const sleepCalls = []
            const fakeSleep = async ( ms ) => { sleepCalls.push( ms ) }

            OverpassClient.configure( {
                fetchImpl: createFakeFetch( { status: 429 } ),
                maxRetries: 1,
                retryDelayMs: 5,
                sleep: fakeSleep,
                minIntervalMs: 0
            } )

            await OverpassClient.query( { ql: SAMPLE_QL } ).catch( () => {} )

            expect( sleepCalls.length ).toBeGreaterThanOrEqual( 1 )
        } )
    } )


    // ------------------------------------------------------------------
    // rate-limit: positive wait path
    // ------------------------------------------------------------------
    describe( 'rate-limit sleep', () => {
        test( 'sleeps when minIntervalMs has not elapsed yet', async () => {
            const sleepCalls = []
            const fakeSleep = async ( ms ) => { sleepCalls.push( ms ) }

            // Use a frozen clock so elapsed is always 0 (< minIntervalMs=500)
            let fakeNow = 1000
            OverpassClient.reset()
            OverpassClient.configure( {
                fetchImpl: createFakeFetch(),
                minIntervalMs: 500,
                now: () => fakeNow,
                sleep: fakeSleep
            } )

            // First call: lastRequestAt=0, now=1000 -> elapsed=1000 >= 500 -> no sleep
            await OverpassClient.query( { ql: SAMPLE_QL } )

            // Freeze clock: now stays at 1000 -> elapsed=0 < 500 -> sleep triggered
            const secondQl = SAMPLE_QL + ' '
            await OverpassClient.query( { ql: secondQl } )

            expect( sleepCalls.length ).toBeGreaterThanOrEqual( 1 )
            expect( sleepCalls[ 0 ] ).toBeGreaterThan( 0 )
        } )
    } )


    // ------------------------------------------------------------------
    // cache TTL expiry
    // ------------------------------------------------------------------
    describe( 'cache TTL', () => {
        test( 'expired cache entry triggers a new fetch', async () => {
            let callCount = 0
            let fakeNow = 0

            const countingFetch = async () => {
                callCount++
                return {
                    status: 200,
                    json: async () => ( { generator: 'g', osm3s: { copyright: 'c' }, elements: [] } )
                }
            }

            OverpassClient.configure( {
                fetchImpl: countingFetch,
                minIntervalMs: 0,
                cacheTtlMs: 100,
                now: () => fakeNow
            } )

            fakeNow = 0
            await OverpassClient.query( { ql: SAMPLE_QL } )

            // Advance clock past TTL
            fakeNow = 200
            await OverpassClient.query( { ql: SAMPLE_QL } )

            expect( callCount ).toBe( 2 )
        } )
    } )
} )
