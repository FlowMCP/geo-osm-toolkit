//
// OsmRouteQuery
// -------------
// Network travel distance and time over the local routing DB `osm-route.duckdb`
// (see OsmRouteConverter). One origin, one or more targets, one mode.
//
//   1. Snap the origin and every target onto the nearest edge the mode may use
//      (bbox-column prefilter in Hilbert order, exact distance in JS).
//   2. Load only the edges inside the bounding box of all points plus padding.
//   3. One Dijkstra run from the origin, minimising time, until every target is
//      settled. Time per edge = meters / speed.
//
// Speed is never invented: `speedKmh` is required and is the upper bound. For
// mode `car` an edge uses its OSM limit when one is stored and it is lower;
// an edge without a stored limit ("none", missing) uses `speedKmh`.
//

const MODES = {
    foot: { forward: 'foot', backward: 'foot' },
    bike: { forward: 'bike_forward', backward: 'bike_backward' },
    car: { forward: 'car_forward', backward: 'car_backward' }
}
const MAX_TARGETS = 50
const MAX_SPAN_DEG = 0.5
const MIN_PAD_DEG = 0.01
const PAD_FACTOR = 0.2
const SNAP_LAT_DEG = 0.003
const SNAP_CANDIDATES = 12
const SNAP_KEEP = 12
const SNAP_SLACK_METERS = 50
const MIN_SPEED_KMH = 1
const MAX_SPEED_KMH = 200
const EARTH_RADIUS_METERS = 6371008.8
const LICENCE = 'OpenStreetMap contributors (ODbL) — local routing network via DuckDB'


export class OsmRouteQuery {
    static async travelTime( { connection, from, to, mode, speedKmh, includeGeometry } ) {
        OsmRouteQuery.#assertConnection( { connection } )
        OsmRouteQuery.#assertPoint( { name: 'from', point: from } )
        OsmRouteQuery.#assertTargets( { to } )
        OsmRouteQuery.#assertMode( { mode } )
        OsmRouteQuery.#assertSpeed( { speedKmh } )
        if( typeof includeGeometry !== 'boolean' ) {
            throw new Error( 'OSM-ROUTE-007: includeGeometry must be true or false' )
        }

        const { bbox } = OsmRouteQuery.#corridor( { points: [ from, ...to ] } )
        const columns = MODES[ mode ]
        const origin = await OsmRouteQuery.#snap( { connection, point: from, columns } )
        if( origin === null ) {
            throw new Error( `OSM-ROUTE-008: no ${mode} way within ~300 m of the origin ${from.lat},${from.lon}` )
        }
        // origin / snappedTargets hold candidate lists: the nearest edge can be a
        // dead end (driveway, one-way service road), so every point is attached
        // to all edges within SNAP_SLACK_METERS of the nearest one and Dijkstra
        // picks the one that actually leads somewhere.
        const snappedTargets = await to
            .reduce( ( promise, point ) => promise.then( async ( list ) => {
                const snapped = await OsmRouteQuery.#snap( { connection, point, columns } )
                list.push( snapped )

                return list
            } ), Promise.resolve( [] ) )

        const { edges } = await OsmRouteQuery.#loadEdges( { connection, bbox, columns } )
        const { graph } = OsmRouteQuery.#buildGraph( { edges, mode, speedKmh, origin, targets: snappedTargets } )
        const { settled } = OsmRouteQuery.#dijkstra( { graph } )

        const results = to
            .map( ( point, index ) => OsmRouteQuery.#result( { point, index, from, snapped: snappedTargets[ index ], graph, settled } ) )

        if( includeGeometry ) {
            await OsmRouteQuery.#attachGeometry( { connection, results } )
        }
        results.forEach( ( result ) => { delete result.pieces } )

        return {
            mode,
            speedKmh,
            from: { lat: from.lat, lon: from.lon, nearestWayMeters: OsmRouteQuery.#round( { value: origin[ 0 ].snapMeters } ) },
            results,
            network: { edges: edges.length, bbox },
            licence: LICENCE
        }
    }


    static haversine( { lat1, lon1, lat2, lon2 } ) {
        const toRad = ( deg ) => deg * Math.PI / 180
        const dLat = toRad( lat2 - lat1 )
        const dLon = toRad( lon2 - lon1 )
        const a = Math.sin( dLat / 2 ) ** 2 + Math.cos( toRad( lat1 ) ) * Math.cos( toRad( lat2 ) ) * Math.sin( dLon / 2 ) ** 2
        const meters = 2 * EARTH_RADIUS_METERS * Math.asin( Math.sqrt( a ) )

        return { meters }
    }


    static #corridor( { points } ) {
        const lats = points.map( ( p ) => p.lat )
        const lons = points.map( ( p ) => p.lon )
        const minLat = Math.min( ...lats )
        const maxLat = Math.max( ...lats )
        const minLon = Math.min( ...lons )
        const maxLon = Math.max( ...lons )
        const span = Math.max( maxLat - minLat, maxLon - minLon )
        if( span > MAX_SPAN_DEG ) {
            throw new Error( `OSM-ROUTE-009: points span ${span.toFixed( 3 )}° — at most ${MAX_SPAN_DEG}° (~50 km) per call` )
        }
        const pad = Math.max( MIN_PAD_DEG, span * PAD_FACTOR )
        const bbox = [ minLon - pad, minLat - pad, maxLon + pad, maxLat + pad ]
            .map( ( v ) => Number( v.toFixed( 6 ) ) )

        return { bbox }
    }


    static async #snap( { connection, point, columns } ) {
        const dLat = SNAP_LAT_DEG
        const dLon = SNAP_LAT_DEG / Math.cos( point.lat * Math.PI / 180 )
        const sql = `WITH near AS MATERIALIZED (
    SELECT edge_id, way_id, from_node, to_node, meters, ${columns.forward} AS fwd, ${columns.backward} AS bwd, geom
    FROM edges
    WHERE max_lon >= ${point.lon - dLon} AND min_lon <= ${point.lon + dLon} AND max_lat >= ${point.lat - dLat} AND min_lat <= ${point.lat + dLat}
        AND ( ${columns.forward} OR ${columns.backward} )
)
SELECT edge_id, way_id, from_node, to_node, meters, fwd, bwd,
    ST_LineLocatePoint( geom, ST_Point( ${point.lon}, ${point.lat} ) ) AS fraction,
    ST_X( ST_ClosestPoint( geom, ST_Point( ${point.lon}, ${point.lat} ) ) ) AS snap_lon,
    ST_Y( ST_ClosestPoint( geom, ST_Point( ${point.lon}, ${point.lat} ) ) ) AS snap_lat
FROM near
ORDER BY ST_Distance( geom, ST_Point( ${point.lon}, ${point.lat} ) )
LIMIT ${SNAP_CANDIDATES}`
        const reader = await connection.runAndReadAll( sql )
        const rows = reader.getRowObjects()
        if( rows.length === 0 ) {
            return null
        }
        const scored = rows
            .map( ( row ) => {
                const { meters: snapMeters } = OsmRouteQuery.haversine( { lat1: point.lat, lon1: point.lon, lat2: row.snap_lat, lon2: row.snap_lon } )

                return {
                    edgeId: Number( row.edge_id ),
                    wayId: Number( row.way_id ),
                    fromNode: Number( row.from_node ),
                    toNode: Number( row.to_node ),
                    meters: row.meters,
                    fwd: row.fwd,
                    bwd: row.bwd,
                    fraction: row.fraction,
                    snapMeters
                }
            } )
            .sort( ( a, b ) => ( a.snapMeters - b.snapMeters ) || ( a.edgeId - b.edgeId ) )
        const limit = scored[ 0 ].snapMeters + SNAP_SLACK_METERS
        const candidates = scored
            .filter( ( c ) => c.snapMeters <= limit )
            .slice( 0, SNAP_KEEP )

        return candidates
    }


    static async #loadEdges( { connection, bbox, columns } ) {
        const [ minLon, minLat, maxLon, maxLat ] = bbox
        const sql = `SELECT edge_id, way_id, from_node, to_node, meters, ${columns.forward} AS fwd, ${columns.backward} AS bwd, maxspeed_kmh
FROM edges
WHERE max_lon >= ${minLon} AND min_lon <= ${maxLon} AND max_lat >= ${minLat} AND min_lat <= ${maxLat}
    AND ( ${columns.forward} OR ${columns.backward} )`
        const reader = await connection.runAndReadAll( sql )
        const edges = reader.getRows()
            .map( ( [ edgeId, wayId, fromNode, toNode, meters, fwd, bwd, maxspeed ] ) => ( {
                edgeId: Number( edgeId ),
                wayId: Number( wayId ),
                fromNode: Number( fromNode ),
                toNode: Number( toNode ),
                meters,
                fwd,
                bwd,
                maxspeed: maxspeed === null ? null : Number( maxspeed )
            } ) )

        return { edges }
    }


    static #speedOf( { mode, speedKmh, maxspeed } ) {
        const kmh = mode === 'car' && maxspeed !== null && maxspeed > 0 && maxspeed < speedKmh
            ? maxspeed
            : speedKmh

        return { metersPerSecond: kmh / 3.6 }
    }


    static #buildGraph( { edges, mode, speedKmh, origin, targets } ) {
        const index = new Map()
        const nodeIndex = ( id ) => {
            if( !index.has( id ) ) { index.set( id, index.size ) }

            return index.get( id )
        }
        const adjacency = []
        const link = ( from, to, seconds, meters, step ) => {
            if( adjacency[ from ] === undefined ) { adjacency[ from ] = [] }
            adjacency[ from ].push( { to, seconds, meters, step } )
        }
        const speedById = new Map()

        edges
            .forEach( ( edge ) => {
                const a = nodeIndex( edge.fromNode )
                const b = nodeIndex( edge.toNode )
                const { metersPerSecond } = OsmRouteQuery.#speedOf( { mode, speedKmh, maxspeed: edge.maxspeed } )
                speedById.set( edge.edgeId, metersPerSecond )
                const seconds = edge.meters / metersPerSecond
                if( edge.fwd ) { link( a, b, seconds, edge.meters, { edgeId: edge.edgeId, wayId: edge.wayId, lo: 0, hi: 1 } ) }
                if( edge.bwd ) { link( b, a, seconds, edge.meters, { edgeId: edge.edgeId, wayId: edge.wayId, lo: 0, hi: 1 } ) }
            } )

        const source = nodeIndex( 'origin' )
        const offRoadMetersPerSecond = speedKmh / 3.6
        // A virtual link = the off-road snap distance (at speedKmh) plus the part
        // of the snapped edge between the snap point and one of its ends.
        const partial = ( { snap, lo, hi, extraSnapMeters } ) => {
            const edgeMeters = snap.meters * ( hi - lo )
            const metersPerSecond = speedById.has( snap.edgeId ) ? speedById.get( snap.edgeId ) : offRoadMetersPerSecond
            const offRoad = snap.snapMeters + extraSnapMeters

            return {
                meters: edgeMeters + offRoad,
                seconds: edgeMeters / metersPerSecond + offRoad / offRoadMetersPerSecond,
                step: { edgeId: snap.edgeId, wayId: snap.wayId, lo, hi, snapMeters: snap.snapMeters }
            }
        }

        origin
            .forEach( ( snap ) => {
                if( snap.bwd ) {
                    const p = partial( { snap, lo: 0, hi: snap.fraction, extraSnapMeters: 0 } )
                    link( source, nodeIndex( snap.fromNode ), p.seconds, p.meters, p.step )
                }
                if( snap.fwd ) {
                    const p = partial( { snap, lo: snap.fraction, hi: 1, extraSnapMeters: 0 } )
                    link( source, nodeIndex( snap.toNode ), p.seconds, p.meters, p.step )
                }
            } )

        const targetNodes = targets
            .map( ( candidates, i ) => {
                if( candidates === null ) { return null }
                const node = nodeIndex( `target-${i}` )
                candidates
                    .forEach( ( snap ) => {
                        if( snap.fwd ) {
                            const p = partial( { snap, lo: 0, hi: snap.fraction, extraSnapMeters: 0 } )
                            link( nodeIndex( snap.fromNode ), node, p.seconds, p.meters, p.step )
                        }
                        if( snap.bwd ) {
                            const p = partial( { snap, lo: snap.fraction, hi: 1, extraSnapMeters: 0 } )
                            link( nodeIndex( snap.toNode ), node, p.seconds, p.meters, p.step )
                        }
                        origin
                            .filter( ( start ) => start.edgeId === snap.edgeId )
                            .forEach( ( start ) => {
                                const forward = snap.fraction >= start.fraction
                                if( ( forward && snap.fwd ) || ( !forward && snap.bwd ) ) {
                                    const lo = Math.min( snap.fraction, start.fraction )
                                    const hi = Math.max( snap.fraction, start.fraction )
                                    const p = partial( { snap, lo, hi, extraSnapMeters: start.snapMeters } )
                                    p.step.originSnapMeters = start.snapMeters
                                    link( source, node, p.seconds, p.meters, p.step )
                                }
                            } )
                    } )

                return node
            } )

        return { graph: { adjacency, size: index.size, source, targetNodes } }
    }


    static #dijkstra( { graph } ) {
        const { adjacency, size, source, targetNodes } = graph
        const seconds = new Float64Array( size ).fill( Infinity )
        const meters = new Float64Array( size )
        const previous = new Array( size )
        const done = new Uint8Array( size )
        const open = new Set( targetNodes.filter( ( n ) => n !== null ) )
        const heap = []
        const push = ( node, cost ) => {
            heap.push( [ cost, node ] )
            let i = heap.length - 1
            while( i > 0 ) {
                const parent = ( i - 1 ) >> 1
                if( heap[ parent ][ 0 ] <= heap[ i ][ 0 ] ) { break }
                const swap = heap[ parent ]
                heap[ parent ] = heap[ i ]
                heap[ i ] = swap
                i = parent
            }
        }
        const pop = () => {
            const top = heap[ 0 ]
            const last = heap.pop()
            if( heap.length > 0 ) {
                heap[ 0 ] = last
                let i = 0
                while( true ) {
                    const l = 2 * i + 1
                    const r = l + 1
                    let m = i
                    if( l < heap.length && heap[ l ][ 0 ] < heap[ m ][ 0 ] ) { m = l }
                    if( r < heap.length && heap[ r ][ 0 ] < heap[ m ][ 0 ] ) { m = r }
                    if( m === i ) { break }
                    const swap = heap[ m ]
                    heap[ m ] = heap[ i ]
                    heap[ i ] = swap
                    i = m
                }
            }

            return top
        }

        seconds[ source ] = 0
        push( source, 0 )
        while( heap.length > 0 && open.size > 0 ) {
            const [ cost, node ] = pop()
            if( done[ node ] === 1 || cost > seconds[ node ] ) { continue }
            done[ node ] = 1
            open.delete( node )
            const out = adjacency[ node ]
            if( out === undefined ) { continue }
            out.forEach( ( { to, seconds: s, meters: m, step } ) => {
                const next = cost + s
                if( next < seconds[ to ] ) {
                    seconds[ to ] = next
                    meters[ to ] = meters[ node ] + m
                    previous[ to ] = { node, step }
                    push( to, next )
                }
            } )
        }

        return { settled: { seconds, meters, previous, done } }
    }


    static #result( { point, index, from, snapped, graph, settled } ) {
        const { meters: straight } = OsmRouteQuery.haversine( { lat1: from.lat, lon1: from.lon, lat2: point.lat, lon2: point.lon } )
        const base = { index, lat: point.lat, lon: point.lon, straightMeters: OsmRouteQuery.#round( { value: straight } ) }
        if( snapped === null ) {
            return { ...base, reachable: false, reason: 'no matching way within ~300 m of this target' }
        }
        const node = graph.targetNodes[ index ]
        if( settled.done[ node ] !== 1 ) {
            return { ...base, reachable: false, reason: 'not connected to the origin inside the loaded corridor' }
        }

        const pieces = []
        let cursor = node
        while( settled.previous[ cursor ] !== undefined ) {
            pieces.unshift( settled.previous[ cursor ].step )
            cursor = settled.previous[ cursor ].node
        }
        const totalMeters = settled.meters[ node ]
        const totalSeconds = settled.seconds[ node ]
        const wayIds = pieces
            .map( ( p ) => p.wayId )
            .filter( ( id, i, list ) => id !== null && list.indexOf( id ) === i )

        return {
            ...base,
            reachable: true,
            meters: OsmRouteQuery.#round( { value: totalMeters } ),
            minutes: Math.round( totalSeconds / 6 ) / 10,
            originSnapMeters: OsmRouteQuery.#round( { value: pieces[ 0 ].originSnapMeters === undefined ? pieces[ 0 ].snapMeters : pieces[ 0 ].originSnapMeters } ),
            targetSnapMeters: OsmRouteQuery.#round( { value: pieces[ pieces.length - 1 ].snapMeters } ),
            wayIds,
            pieces
        }
    }


    static async #attachGeometry( { connection, results } ) {
        const rows = results
            .filter( ( r ) => r.reachable )
            .flatMap( ( r ) => r.pieces.map( ( p ) => `( ${r.index}, ${p.edgeId}, ${p.lo}, ${p.hi} )` ) )
        if( rows.length === 0 ) { return }

        const sql = `WITH pieces( target, edge_id, lo, hi ) AS ( VALUES ${rows.join( ', ' )} )
SELECT p.target, ST_AsGeoJSON( CASE WHEN p.lo = 0 AND p.hi = 1 THEN e.geom ELSE ST_LineSubstring( e.geom, p.lo, p.hi ) END ) AS json
FROM pieces p JOIN edges e ON e.edge_id = p.edge_id`
        const reader = await connection.runAndReadAll( sql )
        const byTarget = new Map()
        reader.getRowObjects()
            .forEach( ( row ) => {
                const target = Number( row.target )
                if( !byTarget.has( target ) ) { byTarget.set( target, [] ) }
                byTarget.get( target ).push( JSON.parse( row.json ).coordinates )
            } )
        results
            .filter( ( r ) => r.reachable )
            .forEach( ( r ) => {
                r.geometry = { type: 'MultiLineString', coordinates: byTarget.has( r.index ) ? byTarget.get( r.index ) : [] }
            } )
    }


    static #round( { value } ) {
        return Math.round( value )
    }


    static #assertConnection( { connection } ) {
        if( connection === undefined || connection === null || typeof connection.runAndReadAll !== 'function' ) {
            throw new Error( 'OSM-ROUTE-001: connection with runAndReadAll() required (open osm-route.duckdb, spatial loaded)' )
        }
    }


    static #assertPoint( { name, point } ) {
        const valid = point !== null && typeof point === 'object'
            && typeof point.lat === 'number' && Number.isFinite( point.lat ) && point.lat >= -90 && point.lat <= 90
            && typeof point.lon === 'number' && Number.isFinite( point.lon ) && point.lon >= -180 && point.lon <= 180
        if( !valid ) {
            throw new Error( `OSM-ROUTE-002: ${name} must be { lat, lon } with lat -90..90 and lon -180..180` )
        }
    }


    static #assertTargets( { to } ) {
        if( !Array.isArray( to ) || to.length === 0 || to.length > MAX_TARGETS ) {
            throw new Error( `OSM-ROUTE-003: to must be an array of 1..${MAX_TARGETS} points` )
        }
        to.forEach( ( point, i ) => OsmRouteQuery.#assertPoint( { name: `to[${i}]`, point } ) )
    }


    static #assertMode( { mode } ) {
        if( !Object.keys( MODES ).includes( mode ) ) {
            throw new Error( `OSM-ROUTE-004: mode must be one of ${Object.keys( MODES ).join( ', ' )}` )
        }
    }


    static #assertSpeed( { speedKmh } ) {
        if( typeof speedKmh !== 'number' || !Number.isFinite( speedKmh ) || speedKmh < MIN_SPEED_KMH || speedKmh > MAX_SPEED_KMH ) {
            throw new Error( `OSM-ROUTE-005: speedKmh is required, ${MIN_SPEED_KMH}..${MAX_SPEED_KMH}` )
        }
    }
}
