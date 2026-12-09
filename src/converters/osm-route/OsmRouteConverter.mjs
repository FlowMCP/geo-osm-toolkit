//
// OsmRouteConverter
// -----------------
// Builds the local routing network `osm-route.duckdb` from Geofabrik .osm.pbf
// extracts with DuckDB alone (spatial ST_ReadOSM, no external tool).
//
// Two steps, so regions can be added later without redoing earlier work:
//
//   1. stageRegion — read ONE extract and write two parquet files into the
//      stage folder: `ways_<region>.parquet` (routable ways with their raw
//      access tags and ordered node refs) and `nodes_<region>.parquet`
//      (coordinates of exactly the nodes those ways reference).
//   2. assemble   — read EVERY staged region, deduplicate by OSM id (ids are
//      global, so ways crossing a region border join seamlessly), derive the
//      per-mode access flags, split ways at junctions and write the tables
//      `edges`, `nodes` and `meta`. No RTREE: building one for Germany needs
//      more than 2 GB (it cannot spill); edges carry min/max columns in Hilbert
//      order instead, which prune by zonemap just as fast.
//
// Access rules live only in assemble, so a rule change needs a re-assemble,
// never a re-stage. Speeds are NOT stored as defaults: `maxspeed_kmh` is the
// parsed OSM limit or NULL when absent/unparseable ("none", "signals", ...).
//

const ROUTABLE_HIGHWAYS = [
    'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
    'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
    'residential', 'living_street', 'service', 'road', 'track', 'pedestrian',
    'footway', 'path', 'cycleway', 'bridleway', 'steps'
]
const CAR_HIGHWAYS = [
    'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link',
    'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified',
    'residential', 'living_street', 'service', 'road'
]
const NO_FOOT_HIGHWAYS = [ 'motorway', 'motorway_link' ]
const NO_BIKE_HIGHWAYS = [ 'motorway', 'motorway_link', 'footway', 'pedestrian', 'steps', 'bridleway' ]
const ALLOW_VALUES = [ 'yes', 'designated', 'permissive', 'destination', 'customers', 'delivery' ]
// 'use_sidepath' is NOT a ban: it only says a parallel way is mapped separately
// (same distance), and those parallel ways are often not joined at crossings.
const DENY_VALUES = [ 'no', 'private', 'agricultural', 'forestry', 'agricultural;forestry' ]
const STAGED_TAGS = [
    'highway', 'access', 'foot', 'bicycle', 'vehicle', 'motor_vehicle', 'motorcar',
    'oneway', 'oneway:bicycle', 'junction', 'maxspeed', 'motorroad', 'name'
]
const REGION_PATTERN = /^[a-z0-9-]+$/
// Edges are stored in Hilbert order over a Europe-wide box, so a corridor read
// by the stored min/max columns touches only a few row groups (zonemaps).
const HILBERT_BOUNDS = "{ min_x: -25.0, min_y: 34.0, max_x: 45.0, max_y: 72.0 }::BOX_2D"
const EARTH_RADIUS_METERS = 6371008.8
const MAX_PARTITIONS = 256


export class OsmRouteConverter {
    static async stageRegion( { connection, pbfPath, stageDir, region } ) {
        OsmRouteConverter.#assertConnection( { connection } )
        OsmRouteConverter.#assertText( { name: 'pbfPath', value: pbfPath } )
        OsmRouteConverter.#assertText( { name: 'stageDir', value: stageDir } )
        OsmRouteConverter.#assertRegion( { region } )

        const { waysSql, nodesSql, waysFile, nodesFile } = OsmRouteConverter.stageSql( { pbfPath, stageDir, region } )
        await connection.run( waysSql )
        await connection.run( nodesSql )

        return { region, waysFile, nodesFile }
    }


    static stageSql( { pbfPath, stageDir, region } ) {
        const pbf = OsmRouteConverter.#quote( { value: pbfPath } )
        const waysFile = `${stageDir}/ways_${region}.parquet`
        const nodesFile = `${stageDir}/nodes_${region}.parquet`
        const tagColumns = STAGED_TAGS
            .map( ( tag ) => `tags[ '${tag}' ] AS "${tag.replace( ':', '_' )}"` )
            .join( ', ' )
        const highways = OsmRouteConverter.#list( { values: ROUTABLE_HIGHWAYS } )

        const waysSql = `COPY (
    SELECT id AS way_id, ${tagColumns}, refs
    FROM ST_ReadOSM( ${pbf} )
    WHERE kind = 'way' AND tags[ 'highway' ] IN ( ${highways} ) AND len( refs ) >= 2
) TO ${OsmRouteConverter.#quote( { value: waysFile } )} ( FORMAT parquet )`

        const nodesSql = `COPY (
    SELECT id AS node_id, lon, lat
    FROM ST_ReadOSM( ${pbf} )
    WHERE kind = 'node' AND id IN ( SELECT DISTINCT unnest( refs ) FROM read_parquet( ${OsmRouteConverter.#quote( { value: waysFile } )} ) )
) TO ${OsmRouteConverter.#quote( { value: nodesFile } )} ( FORMAT parquet )`

        return { waysSql, nodesSql, waysFile, nodesFile }
    }


    static async assemble( { connection, stageDir, buildDate, regions, partitions, onStep } ) {
        OsmRouteConverter.#assertConnection( { connection } )
        if( typeof onStep !== 'function' ) {
            throw new Error( 'OSM-ROUTE-BUILD-006: onStep must be a function ( { label, seconds } ) => {} (progress report)' )
        }

        const { steps } = OsmRouteConverter.assembleSql( { stageDir, buildDate, regions, partitions } )
        const timings = []
        await steps
            .reduce( ( promise, { label, sql } ) => promise.then( async () => {
                const started = Date.now()
                await connection.run( sql )
                const timing = { label, seconds: Math.round( ( Date.now() - started ) / 1000 ) }
                timings.push( timing )
                onStep( timing )
            } ), Promise.resolve() )

        return { timings }
    }


    // Memory-bounded plan (Germany-scale with a 2 GB cap):
    //   - joins and sorts run over narrow rows, which DuckDB can spill to disk;
    //   - the list aggregation that builds each edge geometry cannot spill, so it
    //     runs once per partition (`way_id % partitions`) over `route_points`,
    //     which is stored sorted by partition so each pass reads only its blocks.
    static assembleSql( { stageDir, buildDate, regions, partitions } ) {
        OsmRouteConverter.#assertText( { name: 'stageDir', value: stageDir } )
        OsmRouteConverter.#assertText( { name: 'buildDate', value: buildDate } )
        if( !Array.isArray( regions ) || regions.length === 0 ) {
            throw new Error( 'OSM-ROUTE-BUILD-004: regions must be a non-empty array of staged region names' )
        }
        regions.forEach( ( region ) => OsmRouteConverter.#assertRegion( { region } ) )
        if( !Number.isInteger( partitions ) || partitions < 1 || partitions > MAX_PARTITIONS ) {
            throw new Error( `OSM-ROUTE-BUILD-005: partitions must be an integer 1..${MAX_PARTITIONS} (e.g. 1 for a city, 32 for Germany)` )
        }

        const waysFiles = OsmRouteConverter.#list( { values: regions.map( ( r ) => `${stageDir}/ways_${r}.parquet` ) } )
        const nodesFiles = OsmRouteConverter.#list( { values: regions.map( ( r ) => `${stageDir}/nodes_${r}.parquet` ) } )
        // Several regions overlap at their borders; one region needs no dedupe.
        const dedupe = regions.length > 1
        const allow = OsmRouteConverter.#list( { values: ALLOW_VALUES } )
        const deny = OsmRouteConverter.#list( { values: DENY_VALUES } )
        const car = OsmRouteConverter.#list( { values: CAR_HIGHWAYS } )
        const noFoot = OsmRouteConverter.#list( { values: NO_FOOT_HIGHWAYS } )
        const noBike = OsmRouteConverter.#list( { values: NO_BIKE_HIGHWAYS } )
        const { sql: meters } = OsmRouteConverter.haversineSql( { lon1: 'lon', lat1: 'lat', lon2: 'next_lon', lat2: 'next_lat' } )
        const { sql: maxspeed } = OsmRouteConverter.maxspeedSql( { column: 'maxspeed' } )

        const prepare = [
            { label: 'ways', sql: `CREATE TEMP TABLE route_ways AS
    WITH raw AS (
        SELECT * EXCLUDE ( refs ) FROM read_parquet( [ ${waysFiles} ] )
        ${dedupe ? 'QUALIFY row_number() OVER ( PARTITION BY way_id ) = 1' : ''}
    ), flags AS (
        SELECT way_id, highway, name,
            CASE
                WHEN foot IN ( ${allow} ) THEN true
                WHEN foot IN ( ${deny} ) THEN false
                WHEN access IN ( ${deny} ) THEN false
                WHEN motorroad = 'yes' THEN false
                ELSE highway NOT IN ( ${noFoot} )
            END AS foot_ok,
            CASE
                WHEN bicycle IN ( ${allow} ) THEN true
                WHEN bicycle IN ( ${deny} ) THEN false
                WHEN vehicle IN ( ${deny} ) THEN false
                WHEN access IN ( ${deny} ) THEN false
                WHEN motorroad = 'yes' THEN false
                ELSE highway NOT IN ( ${noBike} )
            END AS bike_ok,
            CASE
                WHEN coalesce( motorcar, motor_vehicle ) IN ( ${allow} ) THEN highway IN ( ${car} ) OR highway = 'track'
                WHEN coalesce( motorcar, motor_vehicle, vehicle ) IN ( ${deny} ) THEN false
                WHEN access IN ( ${deny} ) THEN false
                ELSE highway IN ( ${car} )
            END AS car_ok,
            CASE
                WHEN oneway IN ( 'yes', 'true', '1' ) THEN 1
                WHEN oneway IN ( '-1', 'reverse' ) THEN -1
                WHEN oneway = 'no' THEN 0
                WHEN junction IN ( 'roundabout', 'circular' ) OR highway IN ( 'motorway', 'motorway_link' ) THEN 1
                ELSE 0
            END AS car_dir,
            CASE
                WHEN oneway_bicycle = 'no' THEN 0
                WHEN oneway_bicycle IN ( 'yes', 'true', '1' ) THEN 1
                WHEN oneway_bicycle = '-1' THEN -1
                WHEN oneway IN ( 'yes', 'true', '1' ) THEN 1
                WHEN oneway IN ( '-1', 'reverse' ) THEN -1
                WHEN junction IN ( 'roundabout', 'circular' ) THEN 1
                ELSE 0
            END AS bike_dir,
            ${maxspeed} AS maxspeed_kmh
        FROM raw
    )
    SELECT * FROM flags WHERE foot_ok OR bike_ok OR car_ok` },
            { label: 'refs', sql: `CREATE TEMP TABLE route_refs AS
    SELECT ${dedupe ? 'DISTINCT ' : ''}r.way_id, r.node_id, r.pos, r.n
    FROM (
        SELECT way_id, unnest( refs ) AS node_id, unnest( range( 1, len( refs ) + 1 ) ) AS pos, len( refs ) AS n
        FROM read_parquet( [ ${waysFiles} ] )
    ) r
    SEMI JOIN route_ways w ON r.way_id = w.way_id` },
            { label: 'junctions', sql: `CREATE TEMP TABLE route_junctions AS
    SELECT node_id FROM route_refs GROUP BY node_id HAVING count(*) >= 2` },
            { label: 'points', sql: `CREATE TEMP TABLE route_points AS
    SELECT r.way_id % ${partitions} AS part, r.way_id, r.pos, r.n, r.node_id, c.lon, c.lat,
        ( r.pos = 1 OR r.pos = r.n OR j.node_id IS NOT NULL ) AS is_split
    FROM route_refs r
    JOIN ( SELECT ${dedupe ? 'DISTINCT ' : ''}node_id, lon, lat FROM read_parquet( [ ${nodesFiles} ] ) ) c ON r.node_id = c.node_id
    LEFT JOIN route_junctions j ON r.node_id = j.node_id
    ORDER BY part` },
            { label: 'free-refs', sql: 'DROP TABLE route_refs; DROP TABLE route_junctions' },
            { label: 'edge-table', sql: 'CREATE TEMP TABLE route_edges ( way_id BIGINT, from_node BIGINT, to_node BIGINT, meters DOUBLE, geom GEOMETRY )' }
        ]

        const perPartition = Array.from( { length: partitions }, ( _, k ) => ( {
            label: `edges-${k + 1}/${partitions}`,
            sql: `INSERT INTO route_edges
    WITH complete AS (
        SELECT * FROM route_points WHERE part = ${k}
        QUALIFY count(*) OVER ( PARTITION BY way_id ) = n
    ), stepped AS (
        SELECT way_id, pos, node_id, lon, lat,
            lead( node_id ) OVER w AS next_node, lead( lon ) OVER w AS next_lon, lead( lat ) OVER w AS next_lat,
            sum( CASE WHEN is_split THEN 1 ELSE 0 END ) OVER ( w ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW ) AS seg
        FROM complete
        WINDOW w AS ( PARTITION BY way_id ORDER BY pos )
    ), pieces AS (
        SELECT way_id, seg, pos, node_id, lon, lat, next_node, next_lon, next_lat, ${meters} AS meters
        FROM stepped WHERE next_node IS NOT NULL
    )
    SELECT way_id,
        arg_min( node_id, pos ) AS from_node, arg_max( next_node, pos ) AS to_node,
        sum( meters ) AS meters,
        ST_MakeLine( list_append( list( ST_Point( lon, lat ) ORDER BY pos ), ST_Point( arg_max( next_lon, pos ), arg_max( next_lat, pos ) ) ) ) AS geom
    FROM pieces
    GROUP BY way_id, seg`
        } ) )

        const finish = [
            { label: 'edges', sql: `CREATE TABLE edges AS
    SELECT row_number() OVER ( ORDER BY ST_Hilbert( ( e.min_lon + e.max_lon ) / 2, ( e.min_lat + e.max_lat ) / 2, ${HILBERT_BOUNDS} ) ) AS edge_id,
        e.way_id, e.from_node, e.to_node, e.meters,
        w.highway, w.name, w.foot_ok AS foot,
        w.bike_ok AND w.bike_dir >= 0 AS bike_forward, w.bike_ok AND w.bike_dir <= 0 AS bike_backward,
        w.car_ok AND w.car_dir >= 0 AS car_forward, w.car_ok AND w.car_dir <= 0 AS car_backward,
        w.maxspeed_kmh, e.min_lon, e.min_lat, e.max_lon, e.max_lat, e.geom
    FROM (
        SELECT *, ST_XMin( geom ) AS min_lon, ST_YMin( geom ) AS min_lat, ST_XMax( geom ) AS max_lon, ST_YMax( geom ) AS max_lat
        FROM route_edges
    ) e
    JOIN route_ways w ON e.way_id = w.way_id
    ORDER BY edge_id` },
            { label: 'nodes', sql: `CREATE TABLE nodes AS
    SELECT p.node_id, any_value( p.lon ) AS lon, any_value( p.lat ) AS lat
    FROM route_points p
    SEMI JOIN ( SELECT from_node AS node_id FROM edges UNION SELECT to_node FROM edges ) used ON p.node_id = used.node_id
    WHERE p.is_split
    GROUP BY p.node_id` },
            { label: 'meta', sql: `CREATE TABLE meta AS SELECT
    ${OsmRouteConverter.#quote( { value: buildDate } )} AS build_date,
    ${OsmRouteConverter.#quote( { value: regions.join( ',' ) } )} AS regions,
    ( SELECT count(*) FROM edges ) AS edge_count,
    ( SELECT count(*) FROM nodes ) AS node_count,
    'OpenStreetMap contributors (ODbL)' AS licence` },
            { label: 'cleanup', sql: 'DROP TABLE route_edges; DROP TABLE route_points; DROP TABLE route_ways' }
        ]

        return { steps: [ ...prepare, ...perPartition, ...finish ] }
    }


    static maxspeedSql( { column } ) {
        const sql = `CASE
                WHEN regexp_full_match( ${column}, '[0-9]+(\\.[0-9]+)?' ) THEN TRY_CAST( ${column} AS DOUBLE )
                WHEN regexp_full_match( ${column}, '[0-9]+ ?mph' ) THEN TRY_CAST( regexp_extract( ${column}, '[0-9]+' ) AS DOUBLE ) * 1.609344
                WHEN ${column} = 'DE:urban' THEN 50
                WHEN ${column} = 'DE:rural' THEN 100
                WHEN ${column} IN ( 'walk', 'DE:walk', 'DE:living_street' ) THEN 7
                WHEN regexp_full_match( ${column}, 'DE:zone:?[0-9]+' ) THEN TRY_CAST( regexp_extract( ${column}, '[0-9]+' ) AS DOUBLE )
                ELSE NULL
            END`

        return { sql }
    }


    static haversineSql( { lon1, lat1, lon2, lat2 } ) {
        const sql = `2 * ${EARTH_RADIUS_METERS} * asin( sqrt(
        pow( sin( radians( ${lat2} - ${lat1} ) / 2 ), 2 ) +
        cos( radians( ${lat1} ) ) * cos( radians( ${lat2} ) ) * pow( sin( radians( ${lon2} - ${lon1} ) / 2 ), 2 )
    ) )`

        return { sql }
    }


    static #list( { values } ) {
        const list = values
            .map( ( value ) => OsmRouteConverter.#quote( { value } ) )
            .join( ', ' )

        return list
    }


    static #quote( { value } ) {
        const quoted = `'${String( value ).replace( /'/g, "''" )}'`

        return quoted
    }


    static #assertConnection( { connection } ) {
        if( connection === undefined || connection === null || typeof connection.run !== 'function' ) {
            throw new Error( 'OSM-ROUTE-BUILD-001: connection with run() required (open @duckdb/node-api connection, spatial loaded)' )
        }
    }


    static #assertText( { name, value } ) {
        if( typeof value !== 'string' || value.length === 0 ) {
            throw new Error( `OSM-ROUTE-BUILD-002: ${name} must be a non-empty string` )
        }
    }


    static #assertRegion( { region } ) {
        if( typeof region !== 'string' || !REGION_PATTERN.test( region ) ) {
            throw new Error( `OSM-ROUTE-BUILD-003: region "${region}" must match ${REGION_PATTERN} (e.g. "berlin")` )
        }
    }
}
