// Build the local routing network osm-route.duckdb (see OsmRouteConverter).
//
// Two steps, chosen with OSM_ROUTE_STEP:
//
//   stage     read ONE Geofabrik extract, write ways_<region>.parquet and
//             nodes_<region>.parquet into OSM_ROUTE_STAGE. Run once per region.
//   assemble  build the routing DB from every region listed in
//             OSM_ROUTE_REGIONS, at <OSM_ROUTE_DB>.building, then swap it into
//             place. An existing DB is moved to <OSM_ROUTE_DB>.previous, never
//             deleted. Adding a region later = stage it + assemble again.
//
// Every value comes from the environment and is required (no silent default):
//   OSM_DUCK_MODULE   absolute path to the @duckdb/node-api entry file
//   OSM_ROUTE_STEP    stage | assemble
//   OSM_ROUTE_STAGE   folder for the parquet stage files
//   OSM_TEMP          duckdb spill folder
//   OSM_MEMORY_LIMIT  duckdb memory_limit, e.g. 2GB
//   OSM_THREADS       duckdb threads, e.g. 2
//   stage:    OSM_PBF (input .osm.pbf), OSM_ROUTE_REGION (e.g. berlin)
//   assemble: OSM_ROUTE_REGIONS (comma list), OSM_ROUTE_DB, OSM_BUILD_DATE,
//             OSM_ROUTE_PARTITIONS (1 for a city, 32 for Germany: bounds memory)

import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { OsmRouteConverter } from '../src/converters/osm-route/OsmRouteConverter.mjs'


const requireEnv = ( { name } ) => {
    const value = process.env[ name ]
    if( value === undefined || value.length === 0 ) {
        throw new Error( `OSM-ROUTE-SCRIPT-001: environment variable ${name} is required` )
    }

    return { value }
}


const openConnection = async () => {
    const { value: modulePath } = requireEnv( { name: 'OSM_DUCK_MODULE' } )
    const { value: temp } = requireEnv( { name: 'OSM_TEMP' } )
    const { value: memoryLimit } = requireEnv( { name: 'OSM_MEMORY_LIMIT' } )
    const { value: threads } = requireEnv( { name: 'OSM_THREADS' } )
    const { DuckDBInstance } = await import( modulePath )
    if( !existsSync( temp ) ) { mkdirSync( temp, { recursive: true } ) }

    return { DuckDBInstance, settings: `LOAD spatial; SET memory_limit='${memoryLimit}'; SET threads=${Number( threads )}; SET preserve_insertion_order=false; SET temp_directory='${temp}'` }
}


const stage = async () => {
    const { value: pbfPath } = requireEnv( { name: 'OSM_PBF' } )
    const { value: region } = requireEnv( { name: 'OSM_ROUTE_REGION' } )
    const { value: stageDir } = requireEnv( { name: 'OSM_ROUTE_STAGE' } )
    if( !existsSync( pbfPath ) ) { throw new Error( `OSM-ROUTE-SCRIPT-002: input pbf not found: ${pbfPath}` ) }
    if( !existsSync( stageDir ) ) { mkdirSync( stageDir, { recursive: true } ) }

    const { DuckDBInstance, settings } = await openConnection()
    const instance = await DuckDBInstance.create( ':memory:' )
    const connection = await instance.connect()
    await connection.run( settings )

    const started = Date.now()
    const { waysFile, nodesFile } = await OsmRouteConverter.stageRegion( { connection, pbfPath, stageDir, region } )
    console.log( `STAGED ${region} in ${Math.round( ( Date.now() - started ) / 1000 )}s -> ${waysFile}, ${nodesFile}` )
}


const assemble = async () => {
    const { value: stageDir } = requireEnv( { name: 'OSM_ROUTE_STAGE' } )
    const { value: regionList } = requireEnv( { name: 'OSM_ROUTE_REGIONS' } )
    const { value: target } = requireEnv( { name: 'OSM_ROUTE_DB' } )
    const { value: buildDate } = requireEnv( { name: 'OSM_BUILD_DATE' } )
    const { value: partitionText } = requireEnv( { name: 'OSM_ROUTE_PARTITIONS' } )
    const partitions = Number( partitionText )
    const regions = regionList.split( ',' ).map( ( r ) => r.trim() ).filter( ( r ) => r.length > 0 )
    const missing = regions
        .flatMap( ( r ) => [ `${stageDir}/ways_${r}.parquet`, `${stageDir}/nodes_${r}.parquet` ] )
        .filter( ( file ) => !existsSync( file ) )
    if( missing.length > 0 ) { throw new Error( `OSM-ROUTE-SCRIPT-003: stage files missing (run step "stage" first): ${missing.join( ', ' )}` ) }

    const building = `${target}.building`
    if( existsSync( building ) ) { throw new Error( `OSM-ROUTE-SCRIPT-004: ${building} exists (stale build), move it away first` ) }
    if( !existsSync( dirname( target ) ) ) { mkdirSync( dirname( target ), { recursive: true } ) }

    const { DuckDBInstance, settings } = await openConnection()
    const instance = await DuckDBInstance.create( building )
    const connection = await instance.connect()
    await connection.run( settings )

    const onStep = ( { label, seconds } ) => console.log( `STEP ${label} ${seconds}s` )
    await OsmRouteConverter.assemble( { connection, stageDir, buildDate, regions, partitions, onStep } )
    const reader = await connection.runAndReadAll( 'SELECT * FROM meta' )
    console.log( 'META', JSON.stringify( reader.getRowObjectsJson()[ 0 ] ) )
    connection.closeSync()
    instance.closeSync()

    if( existsSync( target ) ) {
        renameSync( target, `${target}.previous` )
        console.log( `MOVED previous DB to ${target}.previous` )
    }
    renameSync( building, target )
    console.log( `READY ${target}` )
}


const { value: step } = requireEnv( { name: 'OSM_ROUTE_STEP' } )
const steps = { stage, assemble }
if( steps[ step ] === undefined ) {
    throw new Error( `OSM-ROUTE-SCRIPT-005: OSM_ROUTE_STEP must be one of ${Object.keys( steps ).join( ', ' )} (got "${step}")` )
}
await steps[ step ]()
