import { OverpassDefaultMethods } from '../../src/converters/overpass/OverpassDefaultMethods.mjs'
import { OverpassClient } from '../../src/converters/overpass/OverpassClient.mjs'

import { testConfig } from '../helpers/config.mjs'


const { validLat, validLon, validRadius, sampleAttribution, sampleGenerator } = testConfig

// Factory: standard fake fetch returning a success response
const createFakeFetch = ( { elements = [], remark = undefined } = {} ) => {
    return async () => ( {
        status: 200,
        json: async () => ( {
            generator: sampleGenerator,
            osm3s: { copyright: sampleAttribution },
            elements,
            ...(remark !== undefined ? { remark } : {})
        } )
    } )
}

const baseNodeElement = {
    type: 'node',
    id: 1001,
    lat: 52.52,
    lon: 13.405,
    tags: { amenity: 'restaurant', name: 'Test Restaurant' }
}

const addressElement = {
    type: 'node',
    id: 2001,
    lat: 52.521,
    lon: 13.406,
    tags: {
        'addr:housenumber': '42',
        'addr:street': 'Teststrasse',
        'addr:postcode': '10115',
        'addr:city': 'Berlin'
    }
}


describe( 'OverpassDefaultMethods', () => {
    beforeEach( () => {
        OverpassClient.reset()
        OverpassClient.configure( { minIntervalMs: 0 } )
    } )

    afterAll( () => {
        OverpassClient.reset()
    } )


    // ------------------------------------------------------------------
    // getAllMethods()
    // ------------------------------------------------------------------
    describe( '.getAllMethods()', () => {
        test( 'returns an array of 6 method descriptors', () => {
            const methods = OverpassDefaultMethods.getAllMethods()

            expect( Array.isArray( methods ) ).toBe( true )
            expect( methods ).toHaveLength( 6 )
        } )


        test( 'each descriptor has name and params', () => {
            const methods = OverpassDefaultMethods.getAllMethods()

            methods.forEach( ( m ) => {
                expect( typeof m.name ).toBe( 'string' )
                expect( typeof m.params ).toBe( 'object' )
            } )
        } )


        test( 'contains nearPoint, inBoundingBox, byType, discoverCategories, nearestAddress, runOverpassQL', () => {
            const names = OverpassDefaultMethods.getAllMethods().map( ( m ) => m.name )

            expect( names ).toContain( 'nearPoint' )
            expect( names ).toContain( 'inBoundingBox' )
            expect( names ).toContain( 'byType' )
            expect( names ).toContain( 'discoverCategories' )
            expect( names ).toContain( 'nearestAddress' )
            expect( names ).toContain( 'runOverpassQL' )
        } )
    } )


    // ------------------------------------------------------------------
    // getMethodByName()
    // ------------------------------------------------------------------
    describe( '.getMethodByName()', () => {
        test( 'returns the nearPoint descriptor by name', () => {
            const method = OverpassDefaultMethods.getMethodByName( { name: 'nearPoint' } )

            expect( method.name ).toBe( 'nearPoint' )
        } )


        test( 'returns runOverpassQL descriptor by name', () => {
            const method = OverpassDefaultMethods.getMethodByName( { name: 'runOverpassQL' } )

            expect( method.name ).toBe( 'runOverpassQL' )
        } )


        test( 'throws for unknown method name', () => {
            expect( () => OverpassDefaultMethods.getMethodByName( { name: 'nope' } ) ).toThrow()
        } )


        test( 'thrown error message includes the unknown name', () => {
            expect( () => OverpassDefaultMethods.getMethodByName( { name: 'ghost' } ) ).toThrow( 'ghost' )
        } )
    } )


    // ------------------------------------------------------------------
    // nearPoint()
    // ------------------------------------------------------------------
    describe( '.nearPoint()', () => {
        test( 'returns a GeoJSON FeatureCollection with type', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ baseNodeElement ] } ) } )

            const result = await OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                categories: [ 'restaurant' ]
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
            expect( Array.isArray( result.features ) ).toBe( true )
        } )


        test( 'result meta has fromCache field', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                categories: [ 'cafe' ]
            } )

            expect( typeof result.meta.fromCache ).toBe( 'boolean' )
        } )


        test( 'works with selection instead of categories', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                selection: 'food_drink'
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'throws when neither selection nor categories are provided', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            await expect( OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } ) ).rejects.toThrow()
        } )


        test( 'throws for invalid coordinate (lat out of range)', async () => {
            await expect( OverpassDefaultMethods.nearPoint( {
                lat: 91,
                lon: validLon,
                radiusMeters: validRadius,
                categories: [ 'restaurant' ]
            } ) ).rejects.toThrow()
        } )


        test( 'throws when radiusMeters exceeds 2000', async () => {
            await expect( OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: 2001,
                categories: [ 'restaurant' ]
            } ) ).rejects.toThrow()
        } )


        test( 'throws when both selection and categories are provided', async () => {
            await expect( OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                selection: 'food_drink',
                categories: [ 'restaurant' ]
            } ) ).rejects.toThrow()
        } )


        test( 'applies limit to result features', async () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: { amenity: 'restaurant' } },
                { type: 'node', id: 2, lat: 52.53, lon: 13.41, tags: { amenity: 'restaurant' } },
                { type: 'node', id: 3, lat: 52.54, lon: 13.42, tags: { amenity: 'restaurant' } }
            ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements } ) } )

            const result = await OverpassDefaultMethods.nearPoint( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                categories: [ 'restaurant' ],
                limit: 2
            } )

            expect( result.features ).toHaveLength( 2 )
        } )
    } )


    // ------------------------------------------------------------------
    // inBoundingBox()
    // ------------------------------------------------------------------
    describe( '.inBoundingBox()', () => {
        const { validBbox } = testConfig
        const { minLon, minLat, maxLon, maxLat } = validBbox

        test( 'returns a FeatureCollection for valid bbox with selection', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await OverpassDefaultMethods.inBoundingBox( {
                minLon,
                minLat,
                maxLon,
                maxLat,
                selection: 'food_drink'
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'works with categories instead of selection', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await OverpassDefaultMethods.inBoundingBox( {
                minLon,
                minLat,
                maxLon,
                maxLat,
                categories: [ 'cafe' ]
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'throws when neither selection nor categories are provided', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            await expect( OverpassDefaultMethods.inBoundingBox( {
                minLon,
                minLat,
                maxLon,
                maxLat
            } ) ).rejects.toThrow()
        } )


        test( 'throws for invalid bounding box (minLon >= maxLon)', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            await expect( OverpassDefaultMethods.inBoundingBox( {
                minLon: 14.0,
                minLat,
                maxLon: 13.0,
                maxLat,
                categories: [ 'restaurant' ]
            } ) ).rejects.toThrow()
        } )
    } )


    // ------------------------------------------------------------------
    // byType()
    // ------------------------------------------------------------------
    describe( '.byType()', () => {
        test( 'returns FeatureCollection for valid key/value', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ baseNodeElement ] } ) } )

            const result = await OverpassDefaultMethods.byType( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                key: 'amenity',
                value: 'restaurant'
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'throws ODM-001 when key is missing', async () => {
            await expect( OverpassDefaultMethods.byType( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                key: '',
                value: 'restaurant'
            } ) ).rejects.toThrow( 'ODM-001' )
        } )


        test( 'throws ODM-002 when value is missing', async () => {
            await expect( OverpassDefaultMethods.byType( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                key: 'amenity',
                value: ''
            } ) ).rejects.toThrow( 'ODM-002' )
        } )


        test( 'throws ODM-001 when key is not a string', async () => {
            await expect( OverpassDefaultMethods.byType( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                key: undefined,
                value: 'restaurant'
            } ) ).rejects.toThrow( 'ODM-001' )
        } )


        test( 'throws for invalid coordinate', async () => {
            await expect( OverpassDefaultMethods.byType( {
                lat: 999,
                lon: validLon,
                radiusMeters: validRadius,
                key: 'amenity',
                value: 'cafe'
            } ) ).rejects.toThrow()
        } )
    } )


    // ------------------------------------------------------------------
    // discoverCategories()
    // ------------------------------------------------------------------
    describe( '.discoverCategories()', () => {
        test( 'returns categories array and meta for point form', async () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: { amenity: 'restaurant' } },
                { type: 'node', id: 2, lat: 52.52, lon: 13.41, tags: { amenity: 'pharmacy' } },
                { type: 'node', id: 3, lat: 52.52, lon: 13.42, tags: { amenity: 'restaurant' } }
            ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements } ) } )

            const result = await OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( Array.isArray( result.categories ) ).toBe( true )
        } )


        test( 'counts tags correctly — restaurant appears twice, pharmacy once', async () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: { amenity: 'restaurant' } },
                { type: 'node', id: 2, lat: 52.52, lon: 13.41, tags: { amenity: 'pharmacy' } },
                { type: 'node', id: 3, lat: 52.52, lon: 13.42, tags: { amenity: 'restaurant' } }
            ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements } ) } )

            const { categories } = await OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            const restaurantEntry = categories.find( ( c ) => c.categoryId === 'restaurant' )
            const pharmacyEntry = categories.find( ( c ) => c.categoryId === 'pharmacy' )

            expect( restaurantEntry.count ).toBe( 2 )
            expect( pharmacyEntry.count ).toBe( 1 )
        } )


        test( 'categories are sorted descending by count', async () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: { amenity: 'restaurant' } },
                { type: 'node', id: 2, lat: 52.52, lon: 13.41, tags: { amenity: 'pharmacy' } },
                { type: 'node', id: 3, lat: 52.52, lon: 13.42, tags: { amenity: 'restaurant' } }
            ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements } ) } )

            const { categories } = await OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            if( categories.length >= 2 ) {
                expect( categories[ 0 ].count ).toBeGreaterThanOrEqual( categories[ 1 ].count )
            }
        } )


        test( 'works with bbox form', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )
            const { validBbox } = testConfig
            const { minLon, minLat, maxLon, maxLat } = validBbox

            const result = await OverpassDefaultMethods.discoverCategories( { minLon, minLat, maxLon, maxLat } )

            expect( result.categories ).toBeDefined()
            expect( typeof result.meta.scanned ).toBe( 'number' )
        } )


        test( 'meta contains source, licence, scanned, fromCache', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const { meta } = await OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( meta.source ).toBe( 'overpass' )
            expect( typeof meta.licence ).toBe( 'string' )
            expect( typeof meta.scanned ).toBe( 'number' )
            expect( typeof meta.fromCache ).toBe( 'boolean' )
        } )


        test( 'throws ODM-003 when both point and bbox params provided', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )
            const { validBbox } = testConfig

            await expect( OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius,
                ...validBbox
            } ) ).rejects.toThrow( 'ODM-003' )
        } )


        test( 'throws ODM-003 when neither point nor bbox params provided', async () => {
            await expect( OverpassDefaultMethods.discoverCategories( {} ) ).rejects.toThrow( 'ODM-003' )
        } )


        test( 'ignores elements with tags that match no category', async () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: { foo: 'bar' } }
            ]
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements } ) } )

            const { categories } = await OverpassDefaultMethods.discoverCategories( {
                lat: validLat,
                lon: validLon,
                radiusMeters: validRadius
            } )

            expect( categories ).toHaveLength( 0 )
        } )
    } )


    // ------------------------------------------------------------------
    // nearestAddress()
    // ------------------------------------------------------------------
    describe( '.nearestAddress()', () => {
        test( 'returns found:true with address when element has addr:housenumber', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ addressElement ] } ) } )

            const result = await OverpassDefaultMethods.nearestAddress( {
                lat: validLat,
                lon: validLon
            } )

            expect( result.found ).toBe( true )
            expect( result.address.housenumber ).toBe( '42' )
            expect( result.address.street ).toBe( 'Teststrasse' )
            expect( result.address.postcode ).toBe( '10115' )
            expect( result.address.city ).toBe( 'Berlin' )
        } )


        test( 'returns found:false when elements are empty', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [] } ) } )

            const result = await OverpassDefaultMethods.nearestAddress( {
                lat: validLat,
                lon: validLon
            } )

            expect( result.found ).toBe( false )
            expect( result.address ).toBeNull()
            expect( result.snapDistanceMeters ).toBeNull()
        } )


        test( 'result includes coordinates and osm_id when found', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ addressElement ] } ) } )

            const result = await OverpassDefaultMethods.nearestAddress( {
                lat: validLat,
                lon: validLon
            } )

            expect( Array.isArray( result.coordinates ) ).toBe( true )
            expect( typeof result.osm_id ).toBe( 'string' )
        } )


        test( 'result includes snapDistanceMeters when found', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ addressElement ] } ) } )

            const result = await OverpassDefaultMethods.nearestAddress( {
                lat: validLat,
                lon: validLon
            } )

            expect( typeof result.snapDistanceMeters ).toBe( 'number' )
        } )


        test( 'uses default radiusMeters of 250 when not provided', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            // Should not throw — default is applied
            const result = await OverpassDefaultMethods.nearestAddress( {
                lat: validLat,
                lon: validLon
            } )

            expect( result ).toBeDefined()
        } )


        test( 'throws for invalid coordinate', async () => {
            await expect( OverpassDefaultMethods.nearestAddress( {
                lat: 999,
                lon: validLon
            } ) ).rejects.toThrow()
        } )
    } )


    // ------------------------------------------------------------------
    // runOverpassQL()
    // ------------------------------------------------------------------
    describe( '.runOverpassQL()', () => {
        const VALID_QUERY = 'node["amenity"="cafe"](around:100,52.52,13.40);out;'

        test( 'returns elements and metadata for a valid query', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ baseNodeElement ] } ) } )

            const result = await OverpassDefaultMethods.runOverpassQL( { query: VALID_QUERY } )

            expect( Array.isArray( result.elements ) ).toBe( true )
            expect( result.metadata ).toBeDefined()
        } )


        test( 'effectiveQuery starts with [out:json]', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const { metadata } = await OverpassDefaultMethods.runOverpassQL( { query: VALID_QUERY } )

            expect( metadata.effectiveQuery ).toMatch( /^\[out:json\]/ )
        } )


        test( 'metadata contains isTruncated, elementCount, fromCache, source, licence', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch( { elements: [ baseNodeElement ] } ) } )

            const { metadata } = await OverpassDefaultMethods.runOverpassQL( { query: VALID_QUERY } )

            expect( typeof metadata.isTruncated ).toBe( 'boolean' )
            expect( metadata.elementCount ).toBe( 1 )
            expect( typeof metadata.fromCache ).toBe( 'boolean' )
            expect( metadata.source ).toBe( 'overpass' )
            expect( typeof metadata.licence ).toBe( 'string' )
        } )


        test( 'metadata.effectiveQuery replaces [out:xml] header with [out:json]', async () => {
            // The guard should reject [out:xml] BEFORE this could happen — verify guard fires
            const xmlQuery = '[out:xml][timeout:30];\nnode["amenity"="cafe"](around:100,52,13);out;'

            await expect( OverpassDefaultMethods.runOverpassQL( { query: xmlQuery } ) )
                .rejects.toThrow( 'ODM-QL-002' )
        } )


        test( 'strips client-supplied [out:json] header and prepends own', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )
            const queryWithHeader = '[out:json][timeout:60];\nnode["amenity"="cafe"](around:100,52,13);out;'

            const { metadata } = await OverpassDefaultMethods.runOverpassQL( { query: queryWithHeader } )

            // effectiveQuery must start with our own header (timeout:30 default)
            expect( metadata.effectiveQuery ).toMatch( /^\[out:json\]\[timeout:30\]/ )
        } )


        test( 'isTruncated is true when remark contains maxsize', async () => {
            OverpassClient.configure( {
                fetchImpl: createFakeFetch( { remark: 'runtime error: maxsize exceeded' } )
            } )

            const { metadata } = await OverpassDefaultMethods.runOverpassQL( { query: VALID_QUERY } )

            expect( metadata.isTruncated ).toBe( true )
        } )


        test( 'throws ODM-QL-001 for empty query string', async () => {
            await expect( OverpassDefaultMethods.runOverpassQL( { query: '' } ) )
                .rejects.toThrow( 'ODM-QL-001' )
        } )


        test( 'throws ODM-QL-001 for whitespace-only query', async () => {
            await expect( OverpassDefaultMethods.runOverpassQL( { query: '   ' } ) )
                .rejects.toThrow( 'ODM-QL-001' )
        } )


        test( 'throws ODM-QL-002 for [out:xml] in query', async () => {
            const xmlQuery = '[out:xml];\nnode["amenity"="cafe"](around:100,52,13);out;'

            await expect( OverpassDefaultMethods.runOverpassQL( { query: xmlQuery } ) )
                .rejects.toThrow( 'ODM-QL-002' )
        } )


        test( 'throws ODM-QL-002 for out:csv in query', async () => {
            const csvQuery = '[out:csv(::type)];\nnode["amenity"="cafe"](around:100,52,13);out;'

            await expect( OverpassDefaultMethods.runOverpassQL( { query: csvQuery } ) )
                .rejects.toThrow( 'ODM-QL-002' )
        } )


        test( 'throws ODM-QL-003 for unbounded query with only "out;"', async () => {
            await expect( OverpassDefaultMethods.runOverpassQL( { query: 'out;' } ) )
                .rejects.toThrow( 'ODM-QL-003' )
        } )
    } )
} )
