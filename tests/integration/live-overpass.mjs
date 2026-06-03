//
// Live integration check against overpass-api.de (NOT a jest test — run via
// `npm run test:live`). Hits the real API with a descriptive User-Agent, a
// small radius and a tight timeout. Verifies the end-to-end Live-Query path:
// selection -> union query -> normalized FeatureCollection with ODbL licence.
//
import { OverpassDefaultMethods, OverpassClient } from '../../src/index.mjs'


const fail = ( message ) => {
    console.error( `LIVE FAIL: ${message}` )
    process.exitCode = 1
}


const main = async () => {
    OverpassClient.reset()
    OverpassClient.configure( { minIntervalMs: 1000 } )

    // Berlin Hauptbahnhof — dense ÖPNV area.
    const fc = await OverpassDefaultMethods.nearPoint( {
        lat: 52.5251, lon: 13.3694, selection: 'public_transport', radiusMeters: 400, limit: 20
    } )

    console.log( `nearPoint(public_transport): ${fc.meta.count} features` )
    console.log( `licence: ${fc.meta.licence}` )
    if( fc.type !== 'FeatureCollection' ) { return fail( 'not a FeatureCollection' ) }
    if( fc.meta.count === 0 ) { return fail( 'expected >0 transit features around Berlin Hbf' ) }
    if( typeof fc.meta.licence !== 'string' || fc.meta.licence.length === 0 ) { return fail( 'no licence attribution' ) }

    const first = fc.features[ 0 ]
    const [ lon, lat ] = first.geometry.coordinates
    console.log( `first: ${first.properties.name} @ [${lon},${lat}] dist=${first.properties._distanceMeters}m cat=${first.properties.category}` )
    if( !( lon > 13 && lon < 14 ) || !( lat > 52 && lat < 53 ) ) { return fail( 'coordinates not lon-first or out of Berlin' ) }

    // discoverCategories on the same spot
    const disc = await OverpassDefaultMethods.discoverCategories( { lat: 52.5251, lon: 13.3694, radiusMeters: 300 } )
    console.log( `discoverCategories: ${disc.categories.length} categories, top: ${disc.categories.slice( 0, 5 ).map( ( c ) => `${c.categoryId}(${c.count})` ).join( ', ' )}` )

    if( process.exitCode !== 1 ) { console.log( 'LIVE OK' ) }
}

main().catch( ( error ) => fail( error.message ) )
