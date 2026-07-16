// Integration test for Backend B (Memo 155): OsmDuckConverter + OsmDuckQuery.
//
// Builds a tiny GeoParquet fixture (a handful of POI points + one admin polygon)
// exactly the way QuackOSM emits it (native GEOMETRY column), bakes it via
// OsmDuckConverter, then exercises every public OsmDuckQuery method against the
// baked DB. No network, no QuackOSM — the fixture is generated with DuckDB so the
// test is hermetic. Run: `npm run test:osm` (needs @duckdb/node-api installed).
//
// Not a jest suite: the DuckDB driver is a native peerDependency and the methods
// are DI-only (they take an injected connection), so an integration script that
// provides a real tiny DB is the honest test — same pattern as live-overpass.mjs.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DuckDBInstance } from '@duckdb/node-api'
import { OsmDuckConverter, OsmDuckQuery } from '../../src/index.mjs'


let passed = 0
let failed = 0

const check = ( { name, condition } ) => {
    if( condition === true ) { passed += 1; console.log( `  ok   ${name}` ) }
    else { failed += 1; console.log( `  FAIL ${name}` ) }
}


const writeFixture = async ( { parquetPath, connection } ) => {
    await connection.run( 'INSTALL spatial' )
    await connection.run( 'LOAD spatial' )
    await connection.run( [
        'CREATE TABLE src AS SELECT * FROM ( VALUES',
        "  ( 'n1', MAP( [ 'name', 'amenity' ], [ 'Cafe Near', 'cafe' ] ), ST_Point( 13.4050, 52.5201 ) ),",
        "  ( 'n2', MAP( [ 'name', 'amenity' ], [ 'Pharmacy Mid', 'pharmacy' ] ), ST_Point( 13.4060, 52.5205 ) ),",
        "  ( 'n3', MAP( [ 'name', 'amenity' ], [ 'Cafe Far', 'cafe' ] ), ST_Point( 13.4200, 52.5250 ) ),",
        "  ( 'w1', MAP( [ 'name', 'building' ], [ 'Mapped Hall', 'yes' ] ), ST_GeomFromText( 'POLYGON((13.4045 52.5199, 13.4048 52.5199, 13.4048 52.5202, 13.4045 52.5202, 13.4045 52.5199))' ) )",
        ') t( feature_id, tags, geometry )'
    ].join( '\n' ) )
    await connection.run( `COPY src TO '${parquetPath}' ( FORMAT parquet )` )
    await connection.run( 'DROP TABLE src' )
}


const writeBoundaryFixture = async ( { parquetPath, connection } ) => {
    await connection.run( [
        'CREATE TABLE bnd AS SELECT * FROM ( VALUES',
        "  ( 'r1', MAP( [ 'name', 'admin_level', 'boundary' ], [ 'TestBezirk', '9', 'administrative' ] ), ST_GeomFromText( 'POLYGON((13.40 52.51, 13.42 52.51, 13.42 52.53, 13.40 52.53, 13.40 52.51))' ) )",
        ') t( feature_id, tags, geometry )'
    ].join( '\n' ) )
    await connection.run( `COPY bnd TO '${parquetPath}' ( FORMAT parquet )` )
    await connection.run( 'DROP TABLE bnd' )
}


const run = async () => {
    const dir = mkdtempSync( join( tmpdir(), 'osm-duck-test-' ) )
    const poiParquet = join( dir, 'poi.parquet' )
    const boundaryParquet = join( dir, 'boundaries.parquet' )
    const dbPath = join( dir, 'osm-test.duckdb' )

    const fixtureInstance = await DuckDBInstance.create( ':memory:' )
    const fixtureConnection = await fixtureInstance.connect()
    await writeFixture( { parquetPath: poiParquet, connection: fixtureConnection } )
    await writeBoundaryFixture( { parquetPath: boundaryParquet, connection: fixtureConnection } )
    fixtureConnection.closeSync()

    // 1. Bake
    const buildDate = new Date( 0 ).toISOString()
    const counts = await OsmDuckConverter.build( {
        DuckDBInstance, dbPath, poiParquet, boundaryParquet, buildDate, sourcePbf: 'fixture', tempDir: dir, memoryLimit: '1GB'
    } )
    check( { name: 'converter: poiCount === 4', condition: counts.poiCount === 4 } )
    check( { name: 'converter: boundaryCount === 1', condition: counts.boundaryCount === 1 } )

    // 2. Query
    const instance = await DuckDBInstance.create( dbPath, { access_mode: 'READ_ONLY' } )
    const connection = await instance.connect()
    await connection.run( 'LOAD spatial' )

    const near = await OsmDuckQuery.nearPoint( { connection, lat: 52.5201, lon: 13.4050, radiusMeters: 300, limit: 10 } )
    check( { name: 'nearPoint: finds the near points (>=2, excludes the far one)', condition: near.results.length >= 2 && near.results.length <= 3 } )
    const sorted = near.results.every( ( row, index, all ) => index === 0 || all[ index - 1 ].distanceMeters <= row.distanceMeters )
    check( { name: 'nearPoint: distance-sorted', condition: sorted } )
    check( { name: 'nearPoint: nearest is Cafe Near', condition: near.results[ 0 ].name === 'Cafe Near' } )

    const cafes = await OsmDuckQuery.byType( { connection, lat: 52.5201, lon: 13.4050, radiusMeters: 5000, key: 'amenity', value: 'cafe' } )
    check( { name: 'byType: amenity=cafe returns exactly the 2 cafes', condition: cafes.results.length === 2 } )

    const isin = await OsmDuckQuery.isIn( { connection, lat: 52.5201, lon: 13.4050 } )
    check( { name: 'isIn: point falls inside TestBezirk', condition: isin.areas.length === 1 && isin.areas[ 0 ].name === 'TestBezirk' && isin.areas[ 0 ].adminLevel === 9 } )

    const isinOutside = await OsmDuckQuery.isIn( { connection, lat: 0, lon: 0 } )
    check( { name: 'isIn: far point falls in no boundary', condition: isinOutside.areas.length === 0 } )

    const health = await OsmDuckQuery.health( { connection } )
    check( { name: 'health: poiCount/boundaryCount/spatialSql/buildDate', condition: health.poiCount === 4 && health.boundaryCount === 1 && health.spatialSql === true && health.buildDate === buildDate } )

    // 3. Validation (no silent defaults)
    const threw = await ( async () => {
        try { await OsmDuckQuery.nearPoint( { connection, lat: 52.5, lon: 13.4 } ); return false }
        catch( error ) { return error.message.includes( 'OSM-QUERY-004' ) }
    } )()
    check( { name: 'nearPoint: missing radius throws OSM-QUERY-004 (no silent default)', condition: threw } )

    connection.closeSync()
    rmSync( dir, { recursive: true, force: true } )

    console.log( `\n${passed} passed, ${failed} failed` )
    if( failed > 0 ) { process.exit( 1 ) }
}


run()
    .catch( ( error ) => { console.error( `osm-duck test error: ${error.message}` ); process.exit( 1 ) } )
