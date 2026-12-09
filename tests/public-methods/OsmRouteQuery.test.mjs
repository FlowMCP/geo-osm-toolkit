import { OsmRouteQuery } from '../../src/converters/osm-route/OsmRouteQuery.mjs'


// A tiny east-west network at lat 52.5, ~68 m per 0.001° lon:
//
//   node 1 (13.400) --edge 10--> node 2 (13.401) --edge 20--> node 3 (13.402)
//                                    \--edge 30--> node 4 (13.401, 52.501)
//   node 8 (13.500) --edge 80--> node 9 (13.501)   (disconnected island)
//
// Edge 20 is one-way (forward only) for every mode in this fixture.
const EDGES = [
    { edgeId: 10, wayId: 100, from: 1, to: 2, meters: 100, fwd: true, bwd: true, maxspeed: 30 },
    { edgeId: 20, wayId: 200, from: 2, to: 3, meters: 100, fwd: true, bwd: false, maxspeed: 120 },
    { edgeId: 30, wayId: 300, from: 2, to: 4, meters: 50, fwd: true, bwd: true, maxspeed: null },
    { edgeId: 80, wayId: 800, from: 8, to: 9, meters: 70, fwd: true, bwd: true, maxspeed: null }
]


// Snap answers keyed by the point longitude written into the SQL.
const SNAPS = {
    '13.4005': { edge: 10, fraction: 0.5 },
    '13.4015': { edge: 20, fraction: 0.5 },
    '13.4012': { edge: 10, fraction: 0.9 },
    '13.4001': { edge: 10, fraction: 0.1 },
    '13.5005': { edge: 80, fraction: 0.5 },
    '13.401': { edge: 30, fraction: 1 }
}


const fakeConnection = ( { snaps = SNAPS, edges = EDGES } = {} ) => {
    const seen = []
    const connection = {
        seen,
        runAndReadAll: async ( sql ) => {
            seen.push( sql )
            if( sql.startsWith( 'WITH near' ) ) {
                const lon = sql.match( /ST_Point\( ([0-9.]+), / )[ 1 ]
                const hit = snaps[ lon ]
                const hits = hit === undefined ? [] : ( Array.isArray( hit ) ? hit : [ hit ] )
                const rows = hits
                    .flatMap( ( h ) => edges
                        .filter( ( e ) => e.edgeId === h.edge )
                        .map( ( e ) => ( {
                            edge_id: BigInt( e.edgeId ), way_id: BigInt( e.wayId ), from_node: BigInt( e.from ), to_node: BigInt( e.to ),
                            meters: e.meters, fwd: e.fwd, bwd: e.bwd, fraction: h.fraction,
                            snap_lon: Number( lon ), snap_lat: h.snapLat === undefined ? 52.5 : h.snapLat
                        } ) ) )

                return { getRowObjects: () => rows }
            }
            if( sql.startsWith( 'WITH pieces' ) ) {
                const targets = [ ...sql.matchAll( /\( (\d+), (\d+), /g ) ].map( ( m ) => m[ 1 ] )
                const rows = targets.map( ( t ) => ( { target: BigInt( t ), json: '{"type":"LineString","coordinates":[[13.4,52.5],[13.401,52.5]]}' } ) )

                return { getRowObjects: () => rows }
            }
            const rows = edges
                .map( ( e ) => [ BigInt( e.edgeId ), BigInt( e.wayId ), BigInt( e.from ), BigInt( e.to ), e.meters, e.fwd, e.bwd, e.maxspeed ] )

            return { getRows: () => rows }
        }
    }

    return connection
}

const FROM = { lat: 52.5, lon: 13.4005 }
const ON_20 = { lat: 52.5, lon: 13.4015 }
const base = { mode: 'foot', speedKmh: 3.6, includeGeometry: false }


describe( 'OsmRouteQuery', () => {

    describe( '.travelTime() routing', () => {
        test( 'sums partial edges across a junction and reports way ids in order', async () => {
            const connection = fakeConnection()
            const result = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base } )
            const [ hit ] = result.results
            expect( hit.reachable ).toBe( true )
            expect( hit.meters ).toBe( 100 )
            expect( hit.minutes ).toBeCloseTo( 1.7, 1 )
            expect( hit.wayIds ).toEqual( [ 100, 200 ] )
            expect( hit.straightMeters ).toBeGreaterThan( 60 )
            expect( result.network.edges ).toBe( 4 )
            expect( result.licence ).toContain( 'ODbL' )
            expect( hit.pieces ).toBeUndefined()
        } )

        test( 'origin and target on the same edge connect directly', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ { lat: 52.5, lon: 13.4012 } ], ...base } )
            expect( results[ 0 ].meters ).toBe( 40 )
        } )

        test( 'same edge against a one-way is not taken directly', async () => {
            const snaps = { ...SNAPS, '13.4005': { edge: 20, fraction: 0.8 }, '13.4015': { edge: 20, fraction: 0.2 } }
            const connection = fakeConnection( { snaps } )
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base } )
            expect( results[ 0 ].reachable ).toBe( false )
        } )

        test( 'a one-way edge cannot be used backwards', async () => {
            const snaps = { ...SNAPS, '13.4005': { edge: 20, fraction: 0.5 }, '13.4015': { edge: 10, fraction: 0.5 } }
            const connection = fakeConnection( { snaps } )
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base } )
            expect( results[ 0 ].reachable ).toBe( false )
            expect( results[ 0 ].reason ).toContain( 'not connected' )
        } )

        test( 'disconnected target is reported, not thrown', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ { lat: 52.5, lon: 13.5005 } ], ...base } )
            expect( results[ 0 ].reachable ).toBe( false )
        } )

        test( 'target without a way nearby is reported per target', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20, { lat: 52.5, lon: 13.4099 } ], ...base } )
            expect( results[ 0 ].reachable ).toBe( true )
            expect( results[ 1 ].reachable ).toBe( false )
            expect( results[ 1 ].reason ).toContain( 'no matching way' )
        } )

        test( 'a dead-end nearest edge falls back to the next candidate within the slack', async () => {
            // nearest: island edge 80 (0 m off), second: edge 10 about 22 m off
            const snaps = { ...SNAPS, '13.4005': [ { edge: 80, fraction: 0.5 }, { edge: 10, fraction: 0.5, snapLat: 52.5002 } ] }
            const connection = fakeConnection( { snaps } )
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base } )
            expect( results[ 0 ].reachable ).toBe( true )
            expect( results[ 0 ].originSnapMeters ).toBe( 22 )
            expect( results[ 0 ].meters ).toBe( 122 )
        } )

        test( 'candidates beyond the slack are dropped', async () => {
            const snaps = { ...SNAPS, '13.4005': [ { edge: 80, fraction: 0.5 }, { edge: 10, fraction: 0.5, snapLat: 52.501 } ] }
            const connection = fakeConnection( { snaps } )
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base } )
            expect( results[ 0 ].reachable ).toBe( false )
        } )

        test( 'origin without a way nearby throws OSM-ROUTE-008', async () => {
            const connection = fakeConnection()
            await expect( OsmRouteQuery.travelTime( { connection, from: { lat: 52.5, lon: 13.4099 }, to: [ ON_20 ], ...base } ) )
                .rejects.toThrow( 'OSM-ROUTE-008' )
        } )

        test( 'includeGeometry attaches a MultiLineString per reachable target', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base, includeGeometry: true } )
            expect( results[ 0 ].geometry.type ).toBe( 'MultiLineString' )
            expect( results[ 0 ].geometry.coordinates.length ).toBe( 2 )
            expect( connection.seen.some( ( sql ) => sql.includes( 'ST_LineSubstring' ) ) ).toBe( true )
        } )

        test( 'corridor load uses the stored min/max columns and the mode columns', async () => {
            const connection = fakeConnection()
            await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base, mode: 'bike' } )
            const load = connection.seen.find( ( sql ) => sql.startsWith( 'SELECT edge_id, way_id' ) )
            expect( load ).toContain( 'max_lon >=' )
            expect( load ).toContain( 'bike_forward AS fwd' )
        } )
    } )

    describe( '.travelTime() speed rule', () => {
        test( 'car uses a lower OSM limit, ignores a higher one', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], mode: 'car', speedKmh: 60, includeGeometry: false } )
            // 50 m at 30 km/h (edge 10 limit) + 50 m at 60 km/h (edge 20 limit 120 is capped) = 6 s + 3 s
            expect( results[ 0 ].minutes ).toBeCloseTo( 0.2, 1 )
            expect( results[ 0 ].meters ).toBe( 100 )
        } )

        test( 'foot ignores OSM limits entirely', async () => {
            const connection = fakeConnection()
            const { results } = await OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], mode: 'foot', speedKmh: 6, includeGeometry: false } )
            expect( results[ 0 ].minutes ).toBe( 1 )
        } )
    } )

    describe( '.travelTime() validation', () => {
        const connection = fakeConnection()
        const call = ( over ) => OsmRouteQuery.travelTime( { connection, from: FROM, to: [ ON_20 ], ...base, ...over } )

        test( 'missing connection -> OSM-ROUTE-001', async () => {
            await expect( call( { connection: null } ) ).rejects.toThrow( 'OSM-ROUTE-001' )
        } )
        test( 'bad origin -> OSM-ROUTE-002', async () => {
            await expect( call( { from: { lat: 99, lon: 13 } } ) ).rejects.toThrow( 'OSM-ROUTE-002' )
        } )
        test( 'empty or oversized target list -> OSM-ROUTE-003', async () => {
            await expect( call( { to: [] } ) ).rejects.toThrow( 'OSM-ROUTE-003' )
            await expect( call( { to: Array.from( { length: 51 }, () => ON_20 ) } ) ).rejects.toThrow( 'OSM-ROUTE-003' )
        } )
        test( 'unknown mode -> OSM-ROUTE-004', async () => {
            await expect( call( { mode: 'train' } ) ).rejects.toThrow( 'OSM-ROUTE-004' )
        } )
        test( 'speed is required and bounded -> OSM-ROUTE-005', async () => {
            await expect( call( { speedKmh: undefined } ) ).rejects.toThrow( 'OSM-ROUTE-005' )
            await expect( call( { speedKmh: 300 } ) ).rejects.toThrow( 'OSM-ROUTE-005' )
        } )
        test( 'includeGeometry must be boolean -> OSM-ROUTE-007', async () => {
            await expect( call( { includeGeometry: 'yes' } ) ).rejects.toThrow( 'OSM-ROUTE-007' )
        } )
        test( 'points too far apart -> OSM-ROUTE-009', async () => {
            await expect( call( { to: [ { lat: 53.5, lon: 13.4 } ] } ) ).rejects.toThrow( 'OSM-ROUTE-009' )
        } )
    } )

    describe( '.haversine()', () => {
        test( 'one degree of latitude is about 111 km', () => {
            const { meters } = OsmRouteQuery.haversine( { lat1: 52, lon1: 13, lat2: 53, lon2: 13 } )
            expect( Math.round( meters / 1000 ) ).toBe( 111 )
        } )
    } )
} )
