import { FeatureNormalizer } from '../../src/converters/overpass/FeatureNormalizer.mjs'

import { testConfig } from '../helpers/config.mjs'


const { validLat, validLon, sampleAttribution } = testConfig

const sampleNode = {
    type: 'node',
    id: 1001,
    lat: 52.52,
    lon: 13.405,
    tags: { name: 'Test Place', amenity: 'cafe' }
}

const sampleWayWithCenter = {
    type: 'way',
    id: 2001,
    center: { lat: 52.521, lon: 13.406 },
    tags: { name: 'Test Way' }
}

const sampleRelationWithCenter = {
    type: 'relation',
    id: 3001,
    center: { lat: 52.522, lon: 13.407 },
    tags: { name: 'Test Relation' }
}

const elementWithoutPoint = {
    type: 'way',
    id: 4001,
    tags: { name: 'No Coords' }
}


describe( 'FeatureNormalizer', () => {

    // ------------------------------------------------------------------
    // toFeatureCollection()
    // ------------------------------------------------------------------
    describe( '.toFeatureCollection()', () => {
        test( 'returns FeatureCollection with correct type', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.type ).toBe( 'FeatureCollection' )
        } )


        test( 'returns features array', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( Array.isArray( result.features ) ).toBe( true )
            expect( result.features ).toHaveLength( 1 )
        } )


        test( 'meta contains count, source and licence', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.meta.count ).toBe( 1 )
            expect( result.meta.source ).toBe( 'overpass' )
            expect( result.meta.licence ).toBe( sampleAttribution )
        } )


        test( 'uses lon-first coordinates [lon, lat] per RFC 7946', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            const [ lon, lat ] = result.features[ 0 ].geometry.coordinates

            expect( lon ).toBe( sampleNode.lon )
            expect( lat ).toBe( sampleNode.lat )
        } )


        test( 'way element uses center.lat and center.lon for coordinates', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleWayWithCenter ],
                licence: sampleAttribution
            } )

            const [ lon, lat ] = result.features[ 0 ].geometry.coordinates

            expect( lon ).toBe( sampleWayWithCenter.center.lon )
            expect( lat ).toBe( sampleWayWithCenter.center.lat )
        } )


        test( 'relation element uses center when present', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleRelationWithCenter ],
                licence: sampleAttribution
            } )

            expect( result.features ).toHaveLength( 1 )
        } )


        test( 'drops element without any usable coordinate', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ elementWithoutPoint ],
                licence: sampleAttribution
            } )

            expect( result.features ).toHaveLength( 0 )
            expect( result.meta.count ).toBe( 0 )
        } )


        test( 'mixes droppable and valid elements correctly', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ elementWithoutPoint, sampleNode, elementWithoutPoint ],
                licence: sampleAttribution
            } )

            expect( result.features ).toHaveLength( 1 )
        } )


        test( 'feature properties contain osm_id in type/id format', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.features[ 0 ].properties.osm_id ).toBe( 'node/1001' )
        } )


        test( 'feature properties contain name from tags', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.features[ 0 ].properties.name ).toBe( 'Test Place' )
        } )


        test( 'feature properties name is null when tags.name is absent', () => {
            const noName = { ...sampleNode, id: 9999, tags: { amenity: 'bench' } }
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ noName ],
                licence: sampleAttribution
            } )

            expect( result.features[ 0 ].properties.name ).toBeNull()
        } )


        test( 'feature category is null when categoryOf is not provided', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.features[ 0 ].properties.category ).toBeNull()
        } )


        test( 'feature category is set from categoryOf function', () => {
            const categoryOf = ( { tags } ) => tags.amenity === 'cafe' ? 'cafe' : null
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution,
                categoryOf
            } )

            expect( result.features[ 0 ].properties.category ).toBe( 'cafe' )
        } )


        test( '_source is "overpass" on every feature', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution
            } )

            expect( result.features[ 0 ].properties._source ).toBe( 'overpass' )
        } )


        test( 'with center: features have _distanceMeters property', () => {
            const center = { lat: validLat, lon: validLon }
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution,
                center
            } )

            expect( typeof result.features[ 0 ].properties._distanceMeters ).toBe( 'number' )
        } )


        test( 'with center: features are sorted ascending by _distanceMeters', () => {
            const farNode = { type: 'node', id: 101, lat: 53.0, lon: 14.0, tags: {} }
            const nearNode = { type: 'node', id: 102, lat: 52.52, lon: 13.405, tags: {} }
            const center = { lat: 52.52, lon: 13.405 }

            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ farNode, nearNode ],
                licence: sampleAttribution,
                center
            } )

            const distances = result.features.map( ( f ) => f.properties._distanceMeters )

            expect( distances[ 0 ] ).toBeLessThanOrEqual( distances[ 1 ] )
        } )


        test( 'without center: _distanceMeters is NOT present', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ sampleNode ],
                licence: sampleAttribution,
                center: null
            } )

            expect( result.features[ 0 ].properties._distanceMeters ).toBeUndefined()
        } )


        test( 'limit slices the features array', () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: {} },
                { type: 'node', id: 2, lat: 52.53, lon: 13.41, tags: {} },
                { type: 'node', id: 3, lat: 52.54, lon: 13.42, tags: {} }
            ]

            const result = FeatureNormalizer.toFeatureCollection( {
                elements,
                licence: sampleAttribution,
                limit: 2
            } )

            expect( result.features ).toHaveLength( 2 )
            expect( result.meta.count ).toBe( 2 )
        } )


        test( 'limit null returns all features', () => {
            const elements = [
                { type: 'node', id: 1, lat: 52.52, lon: 13.40, tags: {} },
                { type: 'node', id: 2, lat: 52.53, lon: 13.41, tags: {} }
            ]

            const result = FeatureNormalizer.toFeatureCollection( {
                elements,
                licence: sampleAttribution,
                limit: null
            } )

            expect( result.features ).toHaveLength( 2 )
        } )


        test( 'empty elements array returns empty features', () => {
            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [],
                licence: sampleAttribution
            } )

            expect( result.features ).toHaveLength( 0 )
            expect( result.meta.count ).toBe( 0 )
        } )


        test( 'handles element with null tags gracefully', () => {
            const nullTagsNode = { type: 'node', id: 5001, lat: 52.52, lon: 13.4, tags: null }

            const result = FeatureNormalizer.toFeatureCollection( {
                elements: [ nullTagsNode ],
                licence: sampleAttribution
            } )

            expect( result.features ).toHaveLength( 1 )
            expect( result.features[ 0 ].properties.name ).toBeNull()
        } )


        // --- error cases ---

        test( 'throws NORM-001 when elements is not an array', () => {
            expect( () => FeatureNormalizer.toFeatureCollection( {
                elements: null,
                licence: sampleAttribution
            } ) ).toThrow( 'NORM-001' )
        } )


        test( 'throws NORM-001 when elements is undefined', () => {
            expect( () => FeatureNormalizer.toFeatureCollection( {
                elements: undefined,
                licence: sampleAttribution
            } ) ).toThrow( 'NORM-001' )
        } )


        test( 'throws NORM-002 when licence is missing', () => {
            expect( () => FeatureNormalizer.toFeatureCollection( {
                elements: []
            } ) ).toThrow( 'NORM-002' )
        } )


        test( 'throws NORM-002 when licence is empty string', () => {
            expect( () => FeatureNormalizer.toFeatureCollection( {
                elements: [],
                licence: ''
            } ) ).toThrow( 'NORM-002' )
        } )


        test( 'throws NORM-002 when licence is not a string', () => {
            expect( () => FeatureNormalizer.toFeatureCollection( {
                elements: [],
                licence: 42
            } ) ).toThrow( 'NORM-002' )
        } )
    } )
} )
