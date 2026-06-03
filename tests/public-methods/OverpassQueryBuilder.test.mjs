import { OverpassQueryBuilder } from '../../src/converters/overpass/OverpassQueryBuilder.mjs'

import { testConfig } from '../helpers/config.mjs'


const { validLat, validLon, validRadius } = testConfig

const sampleClause = { element: 'nwr', key: 'amenity', op: '=', value: 'restaurant' }
const sampleClauses = [ sampleClause ]


describe( 'OverpassQueryBuilder', () => {

    // ------------------------------------------------------------------
    // buildAround()
    // ------------------------------------------------------------------
    describe( '.buildAround()', () => {
        test( 'returns an object with ql property', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( typeof ql ).toBe( 'string' )
            expect( ql.length ).toBeGreaterThan( 0 )
        } )


        test( 'ql starts with [out:json][timeout:30]', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( ql ).toMatch( /^\[out:json\]\[timeout:30\]/ )
        } )


        test( 'ql contains around:RADIUS,LAT,LON for the clause', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( ql ).toContain( `around:${validRadius},${validLat},${validLon}` )
        } )


        test( 'ql ends with out tags center;', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( ql.trim() ).toMatch( /out tags center;$/ )
        } )


        test( 'includes [maxsize:N] when maxSizeBytes > 0', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                maxSizeBytes: 1048576
            } )

            expect( ql ).toContain( '[maxsize:1048576]' )
        } )


        test( 'does NOT include [maxsize:] when maxSizeBytes is 0', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                maxSizeBytes: 0
            } )

            expect( ql ).not.toContain( '[maxsize:' )
        } )


        test( 'uses custom timeoutSec when provided', () => {
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: sampleClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                timeoutSec: 60
            } )

            expect( ql ).toContain( '[timeout:60]' )
        } )


        test( 'includes one line per clause in the union body', () => {
            const twoClauses = [
                { element: 'nwr', key: 'amenity', op: '=', value: 'cafe' },
                { element: 'node', key: 'shop', op: '=', value: 'bakery' }
            ]
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: twoClauses,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( ql ).toContain( 'nwr["amenity"="cafe"]' )
            expect( ql ).toContain( 'node["shop"="bakery"]' )
        } )


        test( 'accepts ~ op correctly', () => {
            const clause = { element: 'nwr', key: 'amenity', op: '~', value: '^(cafe|pub)$' }
            const { ql } = OverpassQueryBuilder.buildAround( {
                clauses: [ clause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( ql ).toContain( 'nwr["amenity"~"^(cafe|pub)$"]' )
        } )


        // --- error cases ---

        test( 'throws QB-005 for empty clauses array', () => {
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-005' )
        } )


        test( 'throws QB-005 when clauses is not an array', () => {
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: null,
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-005' )
        } )


        test( 'throws QB-001 for invalid element type', () => {
            const badClause = { element: 'blob', key: 'amenity', op: '=', value: 'cafe' }
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [ badClause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-001' )
        } )


        test( 'throws QB-002 for invalid op', () => {
            const badClause = { element: 'nwr', key: 'amenity', op: '!=', value: 'cafe' }
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [ badClause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-002' )
        } )


        test( 'throws QB-003 for unsafe key containing quote', () => {
            const badClause = { element: 'nwr', key: 'a"b', op: '=', value: 'cafe' }
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [ badClause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-003' )
        } )


        test( 'throws QB-004 for unsafe value containing newline', () => {
            const badClause = { element: 'nwr', key: 'amenity', op: '=', value: 'cafe\ninjected' }
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [ badClause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-004' )
        } )


        test( 'throws QB-004 for unsafe value containing double quote', () => {
            const badClause = { element: 'nwr', key: 'amenity', op: '=', value: 'caf"e' }
            expect( () => OverpassQueryBuilder.buildAround( {
                clauses: [ badClause ],
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).toThrow( 'QB-004' )
        } )
    } )


    // ------------------------------------------------------------------
    // buildBbox()
    // ------------------------------------------------------------------
    describe( '.buildBbox()', () => {
        const { validBbox } = testConfig
        const { minLon, minLat, maxLon, maxLat } = validBbox

        test( 'returns ql with bbox coordinates in (minLat,minLon,maxLat,maxLon) order', () => {
            const { ql } = OverpassQueryBuilder.buildBbox( {
                clauses: sampleClauses,
                minLon,
                minLat,
                maxLon,
                maxLat
            } )

            expect( ql ).toContain( `(${minLat},${minLon},${maxLat},${maxLon})` )
        } )


        test( 'ql starts with [out:json][timeout:30]', () => {
            const { ql } = OverpassQueryBuilder.buildBbox( {
                clauses: sampleClauses,
                minLon,
                minLat,
                maxLon,
                maxLat
            } )

            expect( ql ).toMatch( /^\[out:json\]\[timeout:30\]/ )
        } )


        test( 'ql ends with out tags center;', () => {
            const { ql } = OverpassQueryBuilder.buildBbox( {
                clauses: sampleClauses,
                minLon,
                minLat,
                maxLon,
                maxLat
            } )

            expect( ql.trim() ).toMatch( /out tags center;$/ )
        } )


        test( 'includes [maxsize:N] when maxSizeBytes > 0', () => {
            const { ql } = OverpassQueryBuilder.buildBbox( {
                clauses: sampleClauses,
                minLon,
                minLat,
                maxLon,
                maxLat,
                maxSizeBytes: 2048
            } )

            expect( ql ).toContain( '[maxsize:2048]' )
        } )


        test( 'throws QB-005 for empty clauses', () => {
            expect( () => OverpassQueryBuilder.buildBbox( {
                clauses: [],
                minLon,
                minLat,
                maxLon,
                maxLat
            } ) ).toThrow( 'QB-005' )
        } )


        test( 'accepts all four valid element types', () => {
            const elements = [ 'node', 'way', 'relation', 'nwr' ]
            elements.forEach( ( element ) => {
                const clause = { element, key: 'amenity', op: '=', value: 'cafe' }
                expect( () => OverpassQueryBuilder.buildBbox( {
                    clauses: [ clause ],
                    minLon,
                    minLat,
                    maxLon,
                    maxLat
                } ) ).not.toThrow()
            } )
        } )
    } )
} )
