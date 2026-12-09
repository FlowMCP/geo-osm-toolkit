import { OsmGeocodeQuery } from '../../src/converters/osm-geocode/OsmGeocodeQuery.mjs'


const catalogs = { map: 'map', poi: 'poi' }

// Answers each SQL by the table it reads; `routes` maps a marker to rows.
const fakeConnection = ( { routes } ) => {
    const seen = []
    const connection = {
        seen,
        runAndReadAll: async ( sql ) => {
            seen.push( sql )
            const hit = routes.find( ( route ) => sql.includes( route.marker ) )
            const rows = hit === undefined ? [] : hit.rows

            return { getRowObjects: () => rows }
        }
    }

    return connection
}

const BERLIN = { feature_id: 'relation/62422', admin_level: 4, min_lon: 13.08, min_lat: 52.33, max_lon: 13.77, max_lat: 52.68 }
const address = ( { id, street, housenumber, postcode, city, lat, lon } ) => ( { feature_id: id, street, housenumber, postcode, city, lat, lon } )


describe( 'OsmGeocodeQuery', () => {

    describe( '.parseQuery()', () => {
        test( 'splits street, house number, postcode and city', () => {
            const { parsed } = OsmGeocodeQuery.parseQuery( { query: 'Seesener Straße 10a, 10709 Berlin' } )
            expect( parsed ).toEqual( { street: 'Seesener Straße', housenumber: '10a', postcode: '10709', city: 'Berlin', place: null } )
        } )

        test( 'a street without number plus city stays a street', () => {
            const { parsed } = OsmGeocodeQuery.parseQuery( { query: 'Kollwitzplatz, Berlin' } )
            expect( parsed ).toEqual( { street: 'Kollwitzplatz', housenumber: null, postcode: null, city: 'Berlin', place: null } )
        } )

        test( 'a single word is a place', () => {
            const { parsed } = OsmGeocodeQuery.parseQuery( { query: 'Hamburg' } )
            expect( parsed ).toEqual( { street: null, housenumber: null, postcode: null, city: null, place: 'Hamburg' } )
        } )

        test( 'rejects empty input (OSM-GEOCODE-001)', () => {
            expect( () => OsmGeocodeQuery.parseQuery( { query: '  ' } ) ).toThrow( 'OSM-GEOCODE-001' )
        } )
    } )

    describe( '.forward()', () => {
        test( 'finds a house number inside the city and matches street suffix variants', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM poi.boundaries WHERE lower( name )', rows: [ BERLIN ] },
                { marker: 'FROM map.addresses', rows: [
                    address( { id: 'node/1', street: 'Seesener Straße', housenumber: '54', postcode: '10711', city: 'Berlin', lat: 52.4927, lon: 13.2959 } ),
                    address( { id: 'node/2', street: 'Seesener Straße', housenumber: '5', postcode: '10709', city: 'Berlin', lat: 52.4915, lon: 13.2990 } )
                ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Seesener Str.', housenumber: '54', postcode: null, city: 'Berlin', place: null } )
            expect( result.status ).toBe( 'found' )
            expect( result.anchorLevel ).toBe( 'houseNumber' )
            expect( result.location.osmId ).toBe( 'node/1' )
            const addressSql = connection.seen.find( ( sql ) => sql.includes( 'FROM map.addresses' ) )
            expect( addressSql ).toContain( "'seesener straße', 'seesener strasse', 'seesener str.'" )
        } )

        test( 'a house number range covers the wanted number', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM map.addresses', rows: [ address( { id: 'way/9', street: 'Seesener Straße', housenumber: '10-13', postcode: '10709', city: 'Berlin', lat: 52.49, lon: 13.29 } ) ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Seesener Straße', housenumber: '11', postcode: null, city: null, place: null } )
            expect( result.anchorLevel ).toBe( 'houseNumber' )
            expect( result.location.housenumber ).toBe( '10-13' )
        } )

        test( 'an unknown house number falls back to the street', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM map.addresses', rows: [ address( { id: 'node/1', street: 'Seesener Straße', housenumber: '54', postcode: '10711', city: 'Berlin', lat: 52.4927, lon: 13.2959 } ) ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Seesener Straße', housenumber: '99', postcode: null, city: null, place: null } )
            expect( result.status ).toBe( 'found' )
            expect( result.anchorLevel ).toBe( 'street' )
        } )

        test( 'the same address in several cities is ambiguous, never guessed', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM map.addresses', rows: [
                    address( { id: 'node/1', street: 'Marienplatz', housenumber: '8', postcode: '80331', city: 'München', lat: 48.137, lon: 11.575 } ),
                    address( { id: 'node/2', street: 'Marienplatz', housenumber: '8', postcode: '50676', city: 'Köln', lat: 50.93, lon: 6.95 } )
                ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Marienplatz', housenumber: '8', postcode: null, city: null, place: null } )
            expect( result.status ).toBe( 'ambiguous' )
            expect( result.location ).toBeNull()
            expect( result.candidates.map( ( c ) => c.city ).sort() ).toEqual( [ 'Köln', 'München' ] )
        } )

        test( 'an address without city tag counts when it lies inside the city polygon', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM poi.boundaries WHERE lower( name )', rows: [ BERLIN ] },
                { marker: 'FROM map.addresses', rows: [ address( { id: 'node/7', street: 'Rathausmarkt', housenumber: '1', postcode: null, city: null, lat: 52.5, lon: 13.4 } ) ] },
                { marker: 'ST_Contains( b.geom', rows: [ { i: 0, area: 'Berlin' } ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Rathausmarkt', housenumber: '1', postcode: null, city: 'Berlin', place: null } )
            expect( result.status ).toBe( 'found' )
            expect( result.location.city ).toBe( 'Berlin' )
        } )

        test( 'a named object inside the city is found when no street matches', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'FROM poi.boundaries WHERE lower( name )', rows: [ BERLIN ] },
                { marker: 'FROM poi.poi', rows: [ { feature_id: 'way/24638848', street: 'Kollwitzplatz', housenumber: null, postcode: null, city: null, lat: 52.536, lon: 13.417 } ] },
                { marker: 'ST_Contains( b.geom', rows: [ { i: 0, area: 'Berlin' } ] }
            ] } )
            const result = await OsmGeocodeQuery.forward( { connection, catalogs, street: 'Kollwitzplatz', housenumber: null, postcode: null, city: 'Berlin', place: null } )
            expect( result.anchorLevel ).toBe( 'poi' )
            expect( result.location.osmId ).toBe( 'way/24638848' )
        } )

        test( 'a place resolves to its boundary; nothing found is not_found', async () => {
            const found = await OsmGeocodeQuery.forward( {
                connection: fakeConnection( { routes: [ { marker: 'ST_PointOnSurface', rows: [ { feature_id: 'relation/62782', street: null, housenumber: null, postcode: null, city: 'Hamburg', lat: 53.56, lon: 9.94 } ] } ] } ),
                catalogs, street: null, housenumber: null, postcode: null, city: null, place: 'Hamburg'
            } )
            expect( found.anchorLevel ).toBe( 'place' )
            const missing = await OsmGeocodeQuery.forward( { connection: fakeConnection( { routes: [] } ), catalogs, street: null, housenumber: null, postcode: null, city: null, place: 'Nirgendwo' } )
            expect( missing.status ).toBe( 'not_found' )
        } )

        test( 'validates connection, catalogs and input', async () => {
            await expect( OsmGeocodeQuery.forward( { connection: null, catalogs, street: 'x' } ) ).rejects.toThrow( 'OSM-GEOCODE-005' )
            await expect( OsmGeocodeQuery.forward( { connection: fakeConnection( { routes: [] } ), catalogs: { map: 'a;b', poi: 'p' }, street: 'x' } ) ).rejects.toThrow( 'OSM-GEOCODE-006' )
            await expect( OsmGeocodeQuery.forward( { connection: fakeConnection( { routes: [] } ), catalogs, street: null, place: '' } ) ).rejects.toThrow( 'OSM-GEOCODE-002' )
        } )

        test( 'quotes single quotes in names', async () => {
            const connection = fakeConnection( { routes: [] } )
            await OsmGeocodeQuery.forward( { connection, catalogs, street: "O'Brien-Weg", housenumber: null, postcode: null, city: null, place: null } )
            expect( connection.seen[ 0 ] ).toContain( "'o''brien-weg'" )
        } )
    } )

    describe( '.reverse()', () => {
        test( 'returns the nearest address and the admin areas', async () => {
            const connection = fakeConnection( { routes: [
                { marker: 'distance_meters', rows: [ Object.assign( address( { id: 'way/1', street: 'Seesener Straße', housenumber: '10-13', postcode: '10709', city: 'Berlin', lat: 52.4919, lon: 13.2979 } ), { place: null, distance_meters: 42.61 } ) ] },
                { marker: 'admin_level FROM poi.boundaries', rows: [ { name: 'Berlin', admin_level: 4 } ] }
            ] } )
            const result = await OsmGeocodeQuery.reverse( { connection, catalogs, lat: 52.4919, lon: 13.2973, radiusMeters: 100 } )
            expect( result.address.distanceMeters ).toBe( 42.6 )
            expect( result.admin ).toEqual( { federalState: 'Berlin', district: null, municipality: null } )
            expect( connection.seen[ 0 ] ).toContain( 'ST_Point( 52.4919, 13.2973 )' )
        } )

        test( 'validates coordinates and radius', async () => {
            const connection = fakeConnection( { routes: [] } )
            await expect( OsmGeocodeQuery.reverse( { connection, catalogs, lat: 95, lon: 13, radiusMeters: 50 } ) ).rejects.toThrow( 'OSM-GEOCODE-003' )
            await expect( OsmGeocodeQuery.reverse( { connection, catalogs, lat: 52, lon: 13, radiusMeters: 5000 } ) ).rejects.toThrow( 'OSM-GEOCODE-004' )
        } )
    } )
} )
