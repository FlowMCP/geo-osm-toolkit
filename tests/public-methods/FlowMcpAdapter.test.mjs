import { FlowMcpAdapter } from '../../src/adapters/FlowMcpAdapter.mjs'
import { OverpassClient } from '../../src/converters/overpass/OverpassClient.mjs'

import { testConfig } from '../helpers/config.mjs'


const { validLat, validLon, validRadius, sampleAttribution, sampleGenerator } = testConfig

const TEST_NAMESPACE = 'geo-overpass'

const createFakeFetch = ( { elements = [] } = {} ) => {
    return async () => ( {
        status: 200,
        json: async () => ( {
            generator: sampleGenerator,
            osm3s: { copyright: sampleAttribution },
            elements
        } )
    } )
}


describe( 'FlowMcpAdapter', () => {
    beforeEach( () => {
        OverpassClient.reset()
        OverpassClient.configure( { minIntervalMs: 0 } )
    } )

    afterAll( () => {
        OverpassClient.reset()
    } )


    // ------------------------------------------------------------------
    // getAvailableMethods()
    // ------------------------------------------------------------------
    describe( '.getAvailableMethods()', () => {
        test( 'returns { methods } with length 6', () => {
            const { methods } = FlowMcpAdapter.getAvailableMethods()

            expect( Array.isArray( methods ) ).toBe( true )
            expect( methods ).toHaveLength( 6 )
        } )


        test( 'each method has name and params', () => {
            const { methods } = FlowMcpAdapter.getAvailableMethods()

            methods.forEach( ( m ) => {
                expect( typeof m.name ).toBe( 'string' )
                expect( typeof m.params ).toBe( 'object' )
            } )
        } )
    } )


    // ------------------------------------------------------------------
    // buildToolDefinitions()
    // ------------------------------------------------------------------
    describe( '.buildToolDefinitions()', () => {
        test( 'returns { tools } with length 6', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )

            expect( Array.isArray( tools ) ).toBe( true )
            expect( tools ).toHaveLength( 6 )
        } )


        test( 'each tool name follows the namespace.method pattern', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )

            tools.forEach( ( tool ) => {
                expect( tool.name ).toMatch( new RegExp( `^${TEST_NAMESPACE}\\.` ) )
            } )
        } )


        test( 'nearPoint tool name is geo-overpass.nearPoint', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )
            const nearPoint = tools.find( ( t ) => t.name === `${TEST_NAMESPACE}.nearPoint` )

            expect( nearPoint ).toBeDefined()
        } )


        test( 'nearPoint inputSchema.required contains lat, lon and radiusMeters', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )
            const nearPoint = tools.find( ( t ) => t.name === `${TEST_NAMESPACE}.nearPoint` )

            expect( nearPoint.inputSchema.required ).toContain( 'lat' )
            expect( nearPoint.inputSchema.required ).toContain( 'lon' )
            expect( nearPoint.inputSchema.required ).toContain( 'radiusMeters' )
        } )


        test( 'runOverpassQL inputSchema.required contains query', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )
            const ql = tools.find( ( t ) => t.name === `${TEST_NAMESPACE}.runOverpassQL` )

            expect( ql.inputSchema.required ).toContain( 'query' )
        } )


        test( 'each tool has inputSchema type "object"', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )

            tools.forEach( ( tool ) => {
                expect( tool.inputSchema.type ).toBe( 'object' )
            } )
        } )


        test( 'each tool has a description string', () => {
            const { tools } = FlowMcpAdapter.buildToolDefinitions( { namespace: TEST_NAMESPACE } )

            tools.forEach( ( tool ) => {
                expect( typeof tool.description ).toBe( 'string' )
            } )
        } )


        test( 'throws when namespace is missing', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( {} ) ).toThrow()
        } )


        test( 'throws when namespace is null', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( { namespace: null } ) ).toThrow()
        } )


        test( 'throws for bad namespace containing underscore (Bad_NS)', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( { namespace: 'Bad_NS' } ) ).toThrow()
        } )


        test( 'throws for namespace starting with uppercase', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( { namespace: 'GeoOverpass' } ) ).toThrow()
        } )


        test( 'throws when namespace is not a string (number)', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( { namespace: 42 } ) ).toThrow()
        } )


        test( 'accepts a namespace starting with a letter followed by letters, digits, hyphens', () => {
            expect( () => FlowMcpAdapter.buildToolDefinitions( { namespace: 'my-addon-2' } ) ).not.toThrow()
        } )
    } )


    // ------------------------------------------------------------------
    // executeMethod()
    // ------------------------------------------------------------------
    describe( '.executeMethod()', () => {
        test( 'executes nearPoint with valid params and returns FeatureCollection', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await FlowMcpAdapter.executeMethod( {
                method: 'nearPoint',
                params: {
                    lat: validLat,
                    lon: validLon,
                    radiusMeters: validRadius,
                    selection: 'food_drink'
                }
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'executes byType with valid params', async () => {
            OverpassClient.configure( { fetchImpl: createFakeFetch() } )

            const result = await FlowMcpAdapter.executeMethod( {
                method: 'byType',
                params: {
                    lat: validLat,
                    lon: validLon,
                    radiusMeters: validRadius,
                    key: 'amenity',
                    value: 'cafe'
                }
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'throws "Unknown method" for unknown method name', async () => {
            await expect( FlowMcpAdapter.executeMethod( { method: 'nope', params: {} } ) )
                .rejects.toThrow( 'Unknown method' )
        } )


        test( 'throws "Unknown method" including the bad name', async () => {
            await expect( FlowMcpAdapter.executeMethod( { method: 'ghostMethod', params: {} } ) )
                .rejects.toThrow( 'ghostMethod' )
        } )


        test( 'uses empty params object when params is not provided', async () => {
            // Should throw from the method itself (missing required params), not from adapter
            await expect( FlowMcpAdapter.executeMethod( { method: 'nearPoint' } ) )
                .rejects.toThrow()
        } )
    } )
} )
