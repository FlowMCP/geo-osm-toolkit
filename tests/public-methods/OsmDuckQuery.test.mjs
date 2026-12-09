import { OsmDuckQuery } from '../../src/converters/osm-duck/OsmDuckQuery.mjs'


// A fake @duckdb/node-api connection: records every SQL string and answers
// with the rows given at construction time. No database is touched.
const fakeConnection = ( { rows } ) => {
    const seen = []
    const connection = {
        seen,
        runAndReadAll: async ( sql ) => {
            seen.push( sql )
            return { getRowObjects: () => rows }
        }
    }

    return connection
}

const BERLIN = { minLon: 13.088, minLat: 52.338, maxLon: 13.761, maxLat: 52.675 }
const SMALL = { minLon: 13.36, minLat: 52.52, maxLon: 13.37, maxLat: 52.53 }


describe( 'OsmDuckQuery', () => {

    describe( '.nearPoint() with selection / categories', () => {
        test( 'selection is translated into OR-ed tag predicates after the RTREE stage', async () => {
            const connection = fakeConnection( { rows: [] } )
            await OsmDuckQuery.nearPoint( { connection, lat: 52.5256, lon: 13.3695, radiusMeters: 400, selection: 'public_transport', limit: 20 } )
            const sql = connection.seen[ 0 ]
            expect( sql ).toContain( 'WITH candidates AS MATERIALIZED' )
            expect( sql ).toContain( 'ST_Intersects( geom, ST_MakeEnvelope(' )
            expect( sql ).toContain( "tags[ 'highway' ] = 'bus_stop'" )
            expect( sql ).toContain( "feature_id LIKE 'node/%'" )
            expect( sql ).toContain( ' OR ' )
        } )

        test( 'categories use regexp_matches for "~" clauses', async () => {
            const connection = fakeConnection( { rows: [] } )
            await OsmDuckQuery.nearPoint( { connection, lat: 52.52, lon: 13.41, radiusMeters: 800, categories: [ 'doener' ], limit: 10 } )
            expect( connection.seen[ 0 ] ).toContain( "regexp_matches( tags[ 'amenity' ], '^(fast_food|restaurant)$' )" )
        } )

        test( 'more than one filter is rejected (OSM-QUERY-009)', async () => {
            const connection = fakeConnection( { rows: [] } )
            await expect( OsmDuckQuery.nearPoint( { connection, lat: 52.5, lon: 13.4, radiusMeters: 100, selection: 'health', tagKey: 'amenity' } ) )
                .rejects.toThrow( 'OSM-QUERY-009' )
        } )

        test( 'unknown selection keeps the registry error (SEL-001)', async () => {
            const connection = fakeConnection( { rows: [] } )
            await expect( OsmDuckQuery.nearPoint( { connection, lat: 52.5, lon: 13.4, radiusMeters: 100, selection: 'nope' } ) )
                .rejects.toThrow( 'SEL-001' )
        } )

        test( 'maps rows to features with distance', async () => {
            const rows = [ { feature_id: 'node/1', lon: 13.37, lat: 52.52, name: 'Hauptbahnhof', tags: new Map( [ [ 'railway', 'station' ] ] ), distance_meters: 12.34 } ]
            const connection = fakeConnection( { rows } )
            const { results, metadata } = await OsmDuckQuery.nearPoint( { connection, lat: 52.52, lon: 13.37, radiusMeters: 100, selection: 'public_transport' } )
            expect( results[ 0 ] ).toEqual( { osm_id: 'node/1', name: 'Hauptbahnhof', lat: 52.52, lon: 13.37, distanceMeters: 12.3, tags: { railway: 'station' } } )
            expect( metadata.resultCount ).toBe( 1 )
        } )
    } )


    describe( 'tags conversion', () => {
        test( 'DuckDBMapValue { entries } becomes a plain object', async () => {
            const rows = [ { feature_id: 'node/5', lon: 10.7, lat: 47.57, name: 'Uhrenturm', tags: { entries: [ { key: 'man_made', value: 'tower' }, { key: 'name', value: 'Uhrenturm' } ] }, distance_meters: 3 } ]
            const connection = fakeConnection( { rows } )
            const { results } = await OsmDuckQuery.nearPoint( { connection, lat: 47.57, lon: 10.7, radiusMeters: 100 } )
            expect( results[ 0 ].tags ).toEqual( { man_made: 'tower', name: 'Uhrenturm' } )
        } )

        test( 'discoverCategories classifies DuckDBMapValue tags', async () => {
            const rows = [ { feature_id: 'node/6', lon: 10.7, lat: 47.57, name: 'X', tags: { entries: [ { key: 'amenity', value: 'pharmacy' } ] }, distance_meters: 1 } ]
            const connection = fakeConnection( { rows } )
            const { categories } = await OsmDuckQuery.discoverCategories( { connection, lat: 47.57, lon: 10.7, radiusMeters: 100 } )
            expect( categories ).toEqual( [ { id: 'pharmacy', count: 1 } ] )
        } )
    } )


    describe( '.inBoundingBox() / .countInBoundingBox()', () => {
        test( 'small bbox uses the RTREE stage', async () => {
            const connection = fakeConnection( { rows: [] } )
            await OsmDuckQuery.inBoundingBox( Object.assign( { connection, tagKey: 'amenity', tagValues: [ 'bench' ], limit: 10 }, SMALL ) )
            expect( connection.seen[ 0 ] ).toContain( 'AS MATERIALIZED' )
        } )

        test( 'large bbox filters by stored lon/lat instead of the RTREE', async () => {
            const connection = fakeConnection( { rows: [ { n: 4242 } ] } )
            const { count } = await OsmDuckQuery.countInBoundingBox( Object.assign( { connection, tagKey: 'amenity', tagValues: [ 'bench' ] }, BERLIN ) )
            expect( count ).toBe( 4242 )
            expect( connection.seen[ 0 ] ).toContain( 'lon BETWEEN 13.088 AND 13.761' )
            expect( connection.seen[ 0 ] ).not.toContain( 'MATERIALIZED' )
        } )

        test( 'inverted bbox is rejected (OSM-QUERY-011)', async () => {
            const connection = fakeConnection( { rows: [] } )
            await expect( OsmDuckQuery.countInBoundingBox( { connection, minLon: 14, minLat: 52, maxLon: 13, maxLat: 53 } ) )
                .rejects.toThrow( 'OSM-QUERY-011' )
        } )

        test( 'too large bbox is rejected (OSM-QUERY-012)', async () => {
            const connection = fakeConnection( { rows: [] } )
            await expect( OsmDuckQuery.countInBoundingBox( { connection, minLon: 10, minLat: 50, maxLon: 12, maxLat: 51 } ) )
                .rejects.toThrow( 'OSM-QUERY-012' )
        } )
    } )


    describe( '.discoverCategories()', () => {
        test( 'classifies rows and counts per category, sorted desc', async () => {
            const rows = [
                { feature_id: 'node/1', lon: 10.7, lat: 47.57, name: 'A', tags: { amenity: 'restaurant' }, distance_meters: 1 },
                { feature_id: 'node/2', lon: 10.7, lat: 47.57, name: 'B', tags: { amenity: 'restaurant' }, distance_meters: 2 },
                { feature_id: 'node/3', lon: 10.7, lat: 47.57, name: 'C', tags: { amenity: 'pharmacy' }, distance_meters: 3 },
                { feature_id: 'node/4', lon: 10.7, lat: 47.57, name: 'D', tags: { foo: 'bar' }, distance_meters: 4 }
            ]
            const connection = fakeConnection( { rows } )
            const { categories, metadata } = await OsmDuckQuery.discoverCategories( { connection, lat: 47.57, lon: 10.7, radiusMeters: 500 } )
            expect( categories[ 0 ] ).toEqual( { id: 'restaurant', count: 2 } )
            expect( categories.length ).toBe( 2 )
            expect( metadata.sampled ).toBe( 4 )
        } )
    } )


    describe( '.nearestAddress()', () => {
        test( 'returns null when nothing is in range', async () => {
            const connection = fakeConnection( { rows: [] } )
            const { address } = await OsmDuckQuery.nearestAddress( { connection, lat: 52.5, lon: 13.3, radiusMeters: 100 } )
            expect( address ).toBeNull()
        } )

        test( 'returns the closest address with rounded distance', async () => {
            const rows = [ { feature_id: 'node/9', street: 'Wilmersdorfer Straße', place: null, housenumber: '58', postcode: '10627', city: 'Berlin', lon: 13.3065, lat: 52.5085, distance_meters: 7.26 } ]
            const connection = fakeConnection( { rows } )
            const { address } = await OsmDuckQuery.nearestAddress( { connection, lat: 52.5085, lon: 13.3066, radiusMeters: 100 } )
            expect( address.street ).toBe( 'Wilmersdorfer Straße' )
            expect( address.distanceMeters ).toBe( 7.3 )
            expect( connection.seen[ 0 ] ).toContain( 'FROM addresses' )
        } )
    } )

    describe( 'ST_Distance_Sphere axis order (expects lat first)', () => {
        test( 'nearPoint builds both distance points as ST_Point( lat, lon )', async () => {
            const connection = fakeConnection( { rows: [] } )
            await OsmDuckQuery.nearPoint( { connection, lat: 52.49, lon: 13.29, radiusMeters: 200, tagKey: 'shop', tagValues: [ 'supermarket' ], limit: 5 } )
            const sql = connection.seen[ 0 ]
            expect( sql ).toContain( 'ST_Distance_Sphere( ST_Point( lat, lon ), ST_Point( 52.49, 13.29 ) )' )
            expect( sql ).not.toContain( 'ST_Point( 13.29, 52.49 )' )
        } )

        test( 'nearestAddress flips the stored lon/lat geometry', async () => {
            const connection = fakeConnection( { rows: [] } )
            await OsmDuckQuery.nearestAddress( { connection, lat: 52.5, lon: 13.3, radiusMeters: 100 } )
            expect( connection.seen[ 0 ] ).toContain( 'ST_Distance_Sphere( ST_FlipCoordinates( geom ), ST_Point( 52.5, 13.3 ) )' )
        } )
    } )
} )
