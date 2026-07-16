//
// OsmDuckConverter
// ----------------
// Backend B bake step: loads the two QuackOSM GeoParquet layers (POI + admin
// boundaries, see scripts/osm_export.py) into a native `.duckdb` with typed
// columns and a persisted RTREE index per geometry table. The RTREE only exists
// on native tables (never on read_parquet), and it is the whole reason to bake
// (Memo 155 F8=A): ~21x on selective spatial queries, not "smaller memory".
//
// Dependency-Injection: the caller owns the DuckDB driver (the @duckdb/node-api
// `DuckDBInstance` class) and every path; this class owns the SQL. It NEVER
// imports the driver itself (schema-style DI contract, mirrors geo-zhv).
//
// Meta: a `meta(key, value)` table records buildDate (canonical freshness, read
// by osm_health with no fs) plus source + row counts. `around`/point queries
// must be written index-first by the query layer; here we only bake + index.
//

const POI_TABLE = 'poi'
const BOUNDARY_TABLE = 'boundaries'


export class OsmDuckConverter {
    static async build( { DuckDBInstance, dbPath, poiParquet, boundaryParquet, buildDate, sourcePbf, tempDir, memoryLimit } ) {
        if( DuckDBInstance === undefined || DuckDBInstance === null ) { throw new Error( 'OSM-CONV-001: DuckDBInstance (@duckdb/node-api) must be injected' ) }
        if( typeof dbPath !== 'string' || dbPath.length === 0 ) { throw new Error( 'OSM-CONV-002: dbPath is required' ) }
        if( typeof poiParquet !== 'string' || poiParquet.length === 0 ) { throw new Error( 'OSM-CONV-003: poiParquet is required' ) }
        if( typeof boundaryParquet !== 'string' || boundaryParquet.length === 0 ) { throw new Error( 'OSM-CONV-004: boundaryParquet is required' ) }
        if( typeof buildDate !== 'string' || buildDate.length === 0 ) { throw new Error( 'OSM-CONV-005: buildDate (ISO string) is required' ) }

        const config = OsmDuckConverter.#config( { tempDir, memoryLimit } )
        const instance = await DuckDBInstance.create( dbPath, config )
        const connection = await instance.connect()

        try {
            await connection.run( 'INSTALL spatial' )
            await connection.run( 'LOAD spatial' )

            const poiCount = await OsmDuckConverter.#loadPoi( { connection, poiParquet } )
            const boundaryCount = await OsmDuckConverter.#loadBoundaries( { connection, boundaryParquet } )
            await OsmDuckConverter.#index( { connection } )
            await OsmDuckConverter.#writeMeta( { connection, buildDate, sourcePbf, poiCount, boundaryCount } )
            await connection.run( 'CHECKPOINT' )

            return { poiCount, boundaryCount, dbPath, buildDate }
        } finally {
            connection.closeSync()
        }
    }


    static #config( { tempDir, memoryLimit } ) {
        const config = {}
        if( typeof tempDir === 'string' && tempDir.length > 0 ) { config[ 'temp_directory' ] = tempDir }
        if( typeof memoryLimit === 'string' && memoryLimit.length > 0 ) { config[ 'memory_limit' ] = memoryLimit }
        return config
    }


    static async #loadPoi( { connection, poiParquet } ) {
        await connection.run( `DROP TABLE IF EXISTS ${POI_TABLE}` )
        await connection.run( [
            `CREATE TABLE ${POI_TABLE} AS`,
            'SELECT',
            '  feature_id,',
            '  tags,',
            '  CAST( geometry AS GEOMETRY ) AS geom,',
            '  ST_X( ST_Centroid( CAST( geometry AS GEOMETRY ) ) ) AS lon,',
            '  ST_Y( ST_Centroid( CAST( geometry AS GEOMETRY ) ) ) AS lat',
            `FROM read_parquet( '${OsmDuckConverter.#escape( { text: poiParquet } )}' )`,
            'WHERE geometry IS NOT NULL'
        ].join( '\n' ) )
        return await OsmDuckConverter.#count( { connection, table: POI_TABLE } )
    }


    static async #loadBoundaries( { connection, boundaryParquet } ) {
        await connection.run( `DROP TABLE IF EXISTS ${BOUNDARY_TABLE}` )
        await connection.run( [
            `CREATE TABLE ${BOUNDARY_TABLE} AS`,
            'SELECT',
            '  feature_id,',
            '  tags,',
            "  tags[ 'name' ] AS name,",
            "  TRY_CAST( tags[ 'admin_level' ] AS INTEGER ) AS admin_level,",
            '  CAST( geometry AS GEOMETRY ) AS geom',
            `FROM read_parquet( '${OsmDuckConverter.#escape( { text: boundaryParquet } )}' )`,
            "WHERE ST_GeometryType( CAST( geometry AS GEOMETRY ) ) IN ( 'POLYGON', 'MULTIPOLYGON' )"
        ].join( '\n' ) )
        return await OsmDuckConverter.#count( { connection, table: BOUNDARY_TABLE } )
    }


    static async #index( { connection } ) {
        await connection.run( `CREATE INDEX ${POI_TABLE}_geom_rtree ON ${POI_TABLE} USING RTREE ( geom )` )
        await connection.run( `CREATE INDEX ${BOUNDARY_TABLE}_geom_rtree ON ${BOUNDARY_TABLE} USING RTREE ( geom )` )
        return { ok: true }
    }


    static async #writeMeta( { connection, buildDate, sourcePbf, poiCount, boundaryCount } ) {
        await connection.run( 'DROP TABLE IF EXISTS meta' )
        await connection.run( 'CREATE TABLE meta ( key VARCHAR, value VARCHAR )' )
        const rows = [
            [ 'buildDate', buildDate ],
            [ 'sourcePbf', typeof sourcePbf === 'string' ? sourcePbf : '' ],
            [ 'poiCount', String( poiCount ) ],
            [ 'boundaryCount', String( boundaryCount ) ],
            [ 'schemaVersion', '1' ]
        ]
        const values = rows
            .map( ( pair ) => `( '${OsmDuckConverter.#escape( { text: pair[ 0 ] } )}', '${OsmDuckConverter.#escape( { text: pair[ 1 ] } )}' )` )
            .join( ', ' )
        await connection.run( `INSERT INTO meta ( key, value ) VALUES ${values}` )
        return { ok: true }
    }


    static async #count( { connection, table } ) {
        const reader = await connection.runAndReadAll( `SELECT count(*) AS n FROM ${table}` )
        const rows = reader.getRowObjects()
        return Number( rows[ 0 ][ 'n' ] )
    }


    static #escape( { text } ) {
        return String( text ).replace( /'/g, "''" )
    }
}
