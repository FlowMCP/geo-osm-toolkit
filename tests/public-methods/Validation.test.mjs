import { Validation } from '../../src/shared/Validation.mjs'

import { testConfig } from '../helpers/config.mjs'


const { validLat, validLon } = testConfig


describe( 'Validation', () => {

    // ------------------------------------------------------------------
    // coordinate()
    // ------------------------------------------------------------------
    describe( '.coordinate()', () => {
        test( 'passes for valid lat/lon', () => {
            const { status, messages } = Validation.coordinate( { lat: validLat, lon: validLon } )

            expect( status ).toBe( true )
            expect( messages ).toHaveLength( 0 )
        } )


        test( 'passes for boundary values lat=-90, lon=-180', () => {
            const { status } = Validation.coordinate( { lat: -90, lon: -180 } )

            expect( status ).toBe( true )
        } )


        test( 'passes for boundary values lat=90, lon=180', () => {
            const { status } = Validation.coordinate( { lat: 90, lon: 180 } )

            expect( status ).toBe( true )
        } )


        test( 'fails when lat is missing (undefined)', () => {
            const { status, messages } = Validation.coordinate( { lat: undefined, lon: validLon } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lat' ) ) ).toBe( true )
        } )


        test( 'fails when lon is missing (null)', () => {
            const { status, messages } = Validation.coordinate( { lat: validLat, lon: null } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lon' ) ) ).toBe( true )
        } )


        test( 'fails when lat is not a number (string)', () => {
            const { status, messages } = Validation.coordinate( { lat: '52.5', lon: validLon } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lat' ) ) ).toBe( true )
        } )


        test( 'fails when lon is NaN', () => {
            const { status, messages } = Validation.coordinate( { lat: validLat, lon: NaN } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lon' ) ) ).toBe( true )
        } )


        test( 'fails when lat is out of range (>90)', () => {
            const { status, messages } = Validation.coordinate( { lat: 91, lon: validLon } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lat' ) ) ).toBe( true )
        } )


        test( 'fails when lon is out of range (<-180)', () => {
            const { status, messages } = Validation.coordinate( { lat: validLat, lon: -181 } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'lon' ) ) ).toBe( true )
        } )


        test( 'collects both errors when both lat and lon are missing', () => {
            const { status, messages } = Validation.coordinate( { lat: undefined, lon: undefined } )

            expect( status ).toBe( false )
            expect( messages ).toHaveLength( 2 )
        } )
    } )


    // ------------------------------------------------------------------
    // radiusMeters()
    // ------------------------------------------------------------------
    describe( '.radiusMeters()', () => {
        test( 'passes for valid radius below max', () => {
            const { status } = Validation.radiusMeters( { radiusMeters: 500, maxRadiusMeters: 2000 } )

            expect( status ).toBe( true )
        } )


        test( 'passes for radius equal to max', () => {
            const { status } = Validation.radiusMeters( { radiusMeters: 2000, maxRadiusMeters: 2000 } )

            expect( status ).toBe( true )
        } )


        test( 'fails when radiusMeters is missing (undefined)', () => {
            const { status, messages } = Validation.radiusMeters( { radiusMeters: undefined, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /required/ )
        } )


        test( 'fails when radiusMeters is null', () => {
            const { status } = Validation.radiusMeters( { radiusMeters: null, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when radiusMeters is not a number (string)', () => {
            const { status, messages } = Validation.radiusMeters( { radiusMeters: '500', maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /number/ )
        } )


        test( 'fails when radiusMeters is NaN', () => {
            const { status } = Validation.radiusMeters( { radiusMeters: NaN, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when radiusMeters is zero', () => {
            const { status, messages } = Validation.radiusMeters( { radiusMeters: 0, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /greater than 0/ )
        } )


        test( 'fails when radiusMeters is negative', () => {
            const { status } = Validation.radiusMeters( { radiusMeters: -1, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when radiusMeters exceeds maxRadiusMeters', () => {
            const { status, messages } = Validation.radiusMeters( { radiusMeters: 3000, maxRadiusMeters: 2000 } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /2000/ )
        } )
    } )


    // ------------------------------------------------------------------
    // boundingBox()
    // ------------------------------------------------------------------
    describe( '.boundingBox()', () => {
        const { validBbox } = testConfig

        test( 'passes for a valid bounding box', () => {
            const { status, messages } = Validation.boundingBox( validBbox )

            expect( status ).toBe( true )
            expect( messages ).toHaveLength( 0 )
        } )


        test( 'fails when minLon is missing', () => {
            const { status, messages } = Validation.boundingBox( { ...validBbox, minLon: undefined } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'minLon' ) ) ).toBe( true )
        } )


        test( 'fails when minLat is out of range (<-90)', () => {
            const { status } = Validation.boundingBox( { ...validBbox, minLat: -91 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when maxLon exceeds 180', () => {
            const { status } = Validation.boundingBox( { ...validBbox, maxLon: 181 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when minLon >= maxLon', () => {
            const { status, messages } = Validation.boundingBox( { ...validBbox, minLon: 14.0, maxLon: 13.0 } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'minLon must be less than maxLon' ) ) ).toBe( true )
        } )


        test( 'fails when minLat >= maxLat', () => {
            const { status, messages } = Validation.boundingBox( { ...validBbox, minLat: 53.0, maxLat: 52.0 } )

            expect( status ).toBe( false )
            expect( messages.some( ( m ) => m.includes( 'minLat must be less than maxLat' ) ) ).toBe( true )
        } )


        test( 'fails when minLon equals maxLon', () => {
            const { status } = Validation.boundingBox( { ...validBbox, minLon: 13.4, maxLon: 13.4 } )

            expect( status ).toBe( false )
        } )


        test( 'fails when a field is not a number', () => {
            const { status } = Validation.boundingBox( { ...validBbox, maxLat: 'north' } )

            expect( status ).toBe( false )
        } )
    } )


    // ------------------------------------------------------------------
    // selector()
    // ------------------------------------------------------------------
    describe( '.selector()', () => {
        test( 'passes with a valid selection string', () => {
            const { status } = Validation.selector( { selection: 'public_transport', categories: undefined } )

            expect( status ).toBe( true )
        } )


        test( 'passes with a valid categories array', () => {
            const { status } = Validation.selector( { selection: undefined, categories: [ 'pharmacy' ] } )

            expect( status ).toBe( true )
        } )


        test( 'passes with selection set, categories null', () => {
            const { status } = Validation.selector( { selection: 'health', categories: null } )

            expect( status ).toBe( true )
        } )


        test( 'passes with categories set, selection null', () => {
            const { status } = Validation.selector( { selection: null, categories: [ 'cafe', 'restaurant' ] } )

            expect( status ).toBe( true )
        } )


        test( 'fails when both selection and categories are provided', () => {
            const { status, messages } = Validation.selector( { selection: 'health', categories: [ 'pharmacy' ] } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /both/ )
        } )


        test( 'fails when neither is provided (both null)', () => {
            const { status, messages } = Validation.selector( { selection: null, categories: null } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /required/ )
        } )


        test( 'fails when neither is provided (both undefined)', () => {
            const { status } = Validation.selector( { selection: undefined, categories: undefined } )

            expect( status ).toBe( false )
        } )


        test( 'fails when selection is not a string (number)', () => {
            const { status, messages } = Validation.selector( { selection: 42, categories: null } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /string/ )
        } )


        test( 'fails when categories is not an array', () => {
            const { status, messages } = Validation.selector( { selection: null, categories: 'pharmacy' } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /array/ )
        } )


        test( 'fails when categories is an empty array', () => {
            const { status, messages } = Validation.selector( { selection: null, categories: [] } )

            expect( status ).toBe( false )
            expect( messages[ 0 ] ).toMatch( /empty/ )
        } )
    } )
} )
