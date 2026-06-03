import { SelectionRegistry } from '../../src/converters/overpass/SelectionRegistry.mjs'

import { testConfig } from '../helpers/config.mjs'


const {
    selectionPublicTransport,
    selectionDailyShopping,
    selectionFoodDrink,
    selectionHealth,
    selectionCulture
} = testConfig

const ALL_KNOWN_SELECTIONS = [
    selectionPublicTransport,
    selectionDailyShopping,
    selectionFoodDrink,
    selectionHealth,
    selectionCulture
]


describe( 'SelectionRegistry', () => {

    // ------------------------------------------------------------------
    // meta()
    // ------------------------------------------------------------------
    describe( '.meta()', () => {
        test( 'returns an object with a version field', () => {
            const result = SelectionRegistry.meta()

            expect( result ).toBeDefined()
            expect( typeof result.version ).toBe( 'string' )
        } )


        test( 'returns a copy (not the original reference)', () => {
            const a = SelectionRegistry.meta()
            const b = SelectionRegistry.meta()

            expect( a ).not.toBe( b )
        } )
    } )


    // ------------------------------------------------------------------
    // list()
    // ------------------------------------------------------------------
    describe( '.list()', () => {
        test( 'returns an array of 5 selections', () => {
            const result = SelectionRegistry.list()

            expect( Array.isArray( result ) ).toBe( true )
            expect( result ).toHaveLength( 5 )
        } )


        test( 'each entry has id, label_de, label_en, description and clauseCount', () => {
            const result = SelectionRegistry.list()

            result.forEach( ( entry ) => {
                expect( typeof entry.id ).toBe( 'string' )
                expect( typeof entry.label_de ).toBe( 'string' )
                expect( typeof entry.label_en ).toBe( 'string' )
                expect( typeof entry.description ).toBe( 'string' )
                expect( typeof entry.clauseCount ).toBe( 'number' )
                expect( entry.clauseCount ).toBeGreaterThan( 0 )
            } )
        } )


        test( 'contains all known selection ids', () => {
            const ids = SelectionRegistry.list().map( ( e ) => e.id )

            ALL_KNOWN_SELECTIONS.forEach( ( id ) => expect( ids ).toContain( id ) )
        } )
    } )


    // ------------------------------------------------------------------
    // has()
    // ------------------------------------------------------------------
    describe( '.has()', () => {
        test( 'returns true for public_transport', () => {
            expect( SelectionRegistry.has( { selection: selectionPublicTransport } ) ).toBe( true )
        } )


        test( 'returns true for all 5 known selections', () => {
            ALL_KNOWN_SELECTIONS.forEach( ( id ) => {
                expect( SelectionRegistry.has( { selection: id } ) ).toBe( true )
            } )
        } )


        test( 'returns false for an unknown selection id', () => {
            expect( SelectionRegistry.has( { selection: 'ghost_selection' } ) ).toBe( false )
        } )
    } )


    // ------------------------------------------------------------------
    // get()
    // ------------------------------------------------------------------
    describe( '.get()', () => {
        test( 'returns clauses array for public_transport with 5 clauses', () => {
            const result = SelectionRegistry.get( { selection: selectionPublicTransport } )

            expect( Array.isArray( result.clauses ) ).toBe( true )
            expect( result.clauses ).toHaveLength( 5 )
        } )


        test( 'returned entry has label_de, label_en, description and clauses', () => {
            const result = SelectionRegistry.get( { selection: selectionHealth } )

            expect( typeof result.label_de ).toBe( 'string' )
            expect( typeof result.label_en ).toBe( 'string' )
            expect( typeof result.description ).toBe( 'string' )
            expect( Array.isArray( result.clauses ) ).toBe( true )
        } )


        test( 'each clause has element, key, op and value', () => {
            const { clauses } = SelectionRegistry.get( { selection: selectionDailyShopping } )

            clauses.forEach( ( clause ) => {
                expect( clause ).toHaveProperty( 'element' )
                expect( clause ).toHaveProperty( 'key' )
                expect( clause ).toHaveProperty( 'op' )
                expect( clause ).toHaveProperty( 'value' )
            } )
        } )


        test( 'returns a copy of clauses (not original reference)', () => {
            const a = SelectionRegistry.get( { selection: selectionFoodDrink } )
            const b = SelectionRegistry.get( { selection: selectionFoodDrink } )

            expect( a.clauses ).not.toBe( b.clauses )
        } )


        test( 'throws SEL-001 for unknown selection id', () => {
            expect( () => SelectionRegistry.get( { selection: 'unknown_xyz' } ) ).toThrow( 'SEL-001' )
        } )


        test( 'SEL-001 message includes the unknown id', () => {
            expect( () => SelectionRegistry.get( { selection: 'mystery' } ) ).toThrow( 'mystery' )
        } )


        test( 'SEL-001 message includes available selection names', () => {
            let caughtMessage = ''
            try {
                SelectionRegistry.get( { selection: 'nope' } )
            } catch ( err ) {
                caughtMessage = err.message
            }

            expect( caughtMessage ).toContain( selectionPublicTransport )
        } )
    } )
} )
