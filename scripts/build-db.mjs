// Build the local OSM DuckDB (Backend B) from a Geofabrik .osm.pbf.
//
// Pipeline (Memo 155 Kap. 10/12): QuackOSM export (scripts/osm_export.py) ->
// GeoParquet (POI + admin boundaries) -> native .duckdb + persisted RTREE +
// meta.buildDate (OsmDuckConverter) -> atomic swap into place.
//
// Paths/config come from environment variables (project rule: never argv):
//   OSM_PBF          absolute path to the input .osm.pbf (required)
//   OSM_PY           absolute path to the QuackOSM venv python (required)
//   OSM_DB           output .duckdb path (default ~/.flowmcp/data/osm/osm-poi.duckdb)
//   OSM_SCRATCH      QuackOSM working dir + duckdb temp (default ~/.flowmcp/data/osm/scratch)
//   OSM_MEMORY_LIMIT duckdb memory_limit for the load (default 4GB)
//
// Atomic swap: the DB is built at <OSM_DB>.building then renamed onto OSM_DB, so
// live readers never observe a half-baked DB (Memo 155 Kap. 10).

import { spawnSync } from 'node:child_process'
import { renameSync, rmSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DuckDBInstance } from '@duckdb/node-api'
import { OsmDuckConverter } from '../src/index.mjs'


const HERE = dirname( fileURLToPath( import.meta.url ) )
const HOME = process.env.HOME


const requireEnv = ( { name } ) => {
    const value = process.env[ name ]
    if( value === undefined || value.length === 0 ) {
        console.error( `OSM-BUILD-001: ${name} is required` )
        process.exit( 1 )
    }
    return value
}


const runExport = ( { python, pbf, scratch, poiOut, bndOut } ) => {
    const script = resolve( HERE, 'osm_export.py' )
    const result = spawnSync( python, [ script ], {
        stdio: [ 'inherit', 'pipe', 'inherit' ],
        encoding: 'utf8',
        env: { ...process.env, OSM_PBF: pbf, OSM_SCRATCH: scratch, OSM_POI_OUT: poiOut, OSM_BND_OUT: bndOut }
    } )
    if( result.status !== 0 ) {
        console.error( `OSM-BUILD-002: QuackOSM export failed (exit ${result.status})` )
        process.exit( 1 )
    }
    const lastLine = result.stdout.trim().split( '\n' ).pop()
    return JSON.parse( lastLine )
}


const run = async () => {
    const pbf = requireEnv( { name: 'OSM_PBF' } )
    const python = requireEnv( { name: 'OSM_PY' } )
    const dbPath = process.env.OSM_DB === undefined || process.env.OSM_DB.length === 0
        ? `${HOME}/.flowmcp/data/osm/osm-poi.duckdb`
        : process.env.OSM_DB
    const scratch = process.env.OSM_SCRATCH === undefined || process.env.OSM_SCRATCH.length === 0
        ? `${HOME}/.flowmcp/data/osm/scratch`
        : process.env.OSM_SCRATCH
    const memoryLimit = process.env.OSM_MEMORY_LIMIT === undefined || process.env.OSM_MEMORY_LIMIT.length === 0
        ? '4GB'
        : process.env.OSM_MEMORY_LIMIT

    if( !existsSync( pbf ) ) { console.error( `OSM-BUILD-003: input pbf not found: ${pbf}` ); process.exit( 1 ) }
    if( !existsSync( dirname( dbPath ) ) ) { mkdirSync( dirname( dbPath ), { recursive: true } ) }
    if( !existsSync( scratch ) ) { mkdirSync( scratch, { recursive: true } ) }

    const poiOut = resolve( scratch, 'osm_poi.parquet' )
    const bndOut = resolve( scratch, 'osm_boundaries.parquet' )
    const building = `${dbPath}.building`

    console.log( `[1/3] QuackOSM export from ${pbf} …` )
    const exported = runExport( { python, pbf, scratch, poiOut, bndOut } )
    console.log( `      POI=${exported.poi}\n      boundaries=${exported.boundaries} (${exported.elapsedSeconds}s)` )

    console.log( `[2/3] Baking native .duckdb + RTREE at ${building} …` )
    if( existsSync( building ) ) { rmSync( building, { force: true } ) }
    if( existsSync( `${building}.wal` ) ) { rmSync( `${building}.wal`, { force: true } ) }
    const buildDate = new Date().toISOString()
    const counts = await OsmDuckConverter.build( {
        DuckDBInstance, dbPath: building, poiParquet: exported.poi, boundaryParquet: exported.boundaries,
        buildDate, sourcePbf: pbf, tempDir: scratch, memoryLimit
    } )
    console.log( `      poi=${counts.poiCount} boundaries=${counts.boundaryCount}` )

    console.log( `[3/3] Atomic swap -> ${dbPath}` )
    if( existsSync( `${dbPath}.wal` ) ) { rmSync( `${dbPath}.wal`, { force: true } ) }
    renameSync( building, dbPath )

    console.log( `Done: ${dbPath} (buildDate ${buildDate}, poi ${counts.poiCount}, boundaries ${counts.boundaryCount})` )
}


run()
    .catch( ( error ) => { console.error( `OSM-BUILD-000: ${error.message}` ); process.exit( 1 ) } )
