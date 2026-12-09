import { OsmRouteConverter } from '../../src/converters/osm-route/OsmRouteConverter.mjs'


const fakeConnection = () => {
    const seen = []
    const connection = {
        seen,
        run: async ( sql ) => { seen.push( sql ) }
    }

    return connection
}


describe( 'OsmRouteConverter', () => {

    describe( '.stageRegion()', () => {
        test( 'writes ways and nodes parquet files for one region via ST_ReadOSM', async () => {
            const connection = fakeConnection()
            const result = await OsmRouteConverter.stageRegion( { connection, pbfPath: '/data/berlin.osm.pbf', stageDir: '/stage', region: 'berlin' } )
            expect( result ).toEqual( { region: 'berlin', waysFile: '/stage/ways_berlin.parquet', nodesFile: '/stage/nodes_berlin.parquet' } )
            expect( connection.seen.length ).toBe( 2 )
            expect( connection.seen[ 0 ] ).toContain( "ST_ReadOSM( '/data/berlin.osm.pbf' )" )
            expect( connection.seen[ 0 ] ).toContain( "kind = 'way'" )
            expect( connection.seen[ 0 ] ).toContain( 'AS "oneway_bicycle"' )
            expect( connection.seen[ 1 ] ).toContain( "read_parquet( '/stage/ways_berlin.parquet' )" )
        } )

        test( 'quotes single quotes in paths', () => {
            const { waysSql } = OsmRouteConverter.stageSql( { pbfPath: "/d/o'neil.pbf", stageDir: '/s', region: 'x' } )
            expect( waysSql ).toContain( "'/d/o''neil.pbf'" )
        } )

        test( 'rejects a region name outside [a-z0-9-] (OSM-ROUTE-BUILD-003)', async () => {
            await expect( OsmRouteConverter.stageRegion( { connection: fakeConnection(), pbfPath: '/p', stageDir: '/s', region: 'Berlin/..' } ) )
                .rejects.toThrow( 'OSM-ROUTE-BUILD-003' )
        } )

        test( 'requires a connection and paths', async () => {
            await expect( OsmRouteConverter.stageRegion( { connection: null, pbfPath: '/p', stageDir: '/s', region: 'x' } ) )
                .rejects.toThrow( 'OSM-ROUTE-BUILD-001' )
            await expect( OsmRouteConverter.stageRegion( { connection: fakeConnection(), pbfPath: '', stageDir: '/s', region: 'x' } ) )
                .rejects.toThrow( 'OSM-ROUTE-BUILD-002' )
        } )
    } )

    describe( '.assemble()', () => {
        test( 'runs every step in order and reports timings', async () => {
            const connection = fakeConnection()
            const { timings } = await OsmRouteConverter.assemble( { connection, stageDir: '/s', buildDate: '2026-07-16', regions: [ 'berlin', 'brandenburg' ] } )
            const labels = timings.map( ( t ) => t.label )
            expect( labels ).toEqual( [ 'ways', 'coords', 'refs', 'incomplete', 'junctions', 'pieces', 'edges', 'nodes', 'rtree', 'meta', 'cleanup' ] )
            expect( connection.seen[ 0 ] ).toContain( "'/s/ways_berlin.parquet', '/s/ways_brandenburg.parquet'" )
            expect( connection.seen[ 0 ] ).toContain( 'PARTITION BY way_id' )
        } )

        test( 'requires a non-empty region list', async () => {
            await expect( OsmRouteConverter.assemble( { connection: fakeConnection(), stageDir: '/s', buildDate: 'd', regions: [] } ) )
                .rejects.toThrow( 'OSM-ROUTE-BUILD-004' )
        } )

        test( 'use_sidepath is not treated as a ban', () => {
            const { steps } = OsmRouteConverter.assembleSql( { stageDir: '/s', buildDate: 'd', regions: [ 'berlin' ] } )
            expect( steps[ 0 ].sql ).not.toContain( 'use_sidepath' )
            expect( steps[ 0 ].sql ).toContain( "'private'" )
        } )

        test( 'edges carry bbox columns, Hilbert order and per-direction flags', () => {
            const { steps } = OsmRouteConverter.assembleSql( { stageDir: '/s', buildDate: 'd', regions: [ 'berlin' ] } )
            const edges = steps.find( ( s ) => s.label === 'edges' ).sql
            expect( edges ).toContain( 'ST_Hilbert' )
            expect( edges ).toContain( 'AS min_lon' )
            expect( edges ).toContain( 'AS car_backward' )
        } )
    } )

    describe( 'SQL helpers', () => {
        test( 'maxspeedSql keeps unknown limits NULL (no invented speed)', () => {
            const { sql } = OsmRouteConverter.maxspeedSql( { column: 'm' } )
            expect( sql ).toContain( "m = 'DE:urban' THEN 50" )
            expect( sql ).toContain( 'ELSE NULL' )
            expect( sql ).not.toContain( "'none'" )
        } )

        test( 'haversineSql references both coordinates', () => {
            const { sql } = OsmRouteConverter.haversineSql( { lon1: 'a', lat1: 'b', lon2: 'c', lat2: 'd' } )
            expect( sql ).toContain( 'radians( d - b )' )
            expect( sql ).toContain( 'radians( c - a )' )
        } )
    } )
} )
