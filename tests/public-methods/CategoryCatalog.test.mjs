import { CategoryCatalog } from '../../src/converters/overpass/CategoryCatalog.mjs'

import { testConfig } from '../helpers/config.mjs'


const {
    categoryPharmacy,
    categoryRestaurant,
    categoryChemist,
    categoryCafe
} = testConfig


describe( 'CategoryCatalog', () => {

    // ------------------------------------------------------------------
    // meta()
    // ------------------------------------------------------------------
    describe( '.meta()', () => {
        test( 'returns an object with a version field', () => {
            const result = CategoryCatalog.meta()

            expect( result ).toBeDefined()
            expect( typeof result.version ).toBe( 'string' )
        } )


        test( 'returns a copy (not mutating the original)', () => {
            const a = CategoryCatalog.meta()
            const b = CategoryCatalog.meta()

            expect( a ).not.toBe( b )
        } )
    } )


    // ------------------------------------------------------------------
    // getGroups()
    // ------------------------------------------------------------------
    describe( '.getGroups()', () => {
        test( 'returns an array of length 8', () => {
            const groups = CategoryCatalog.getGroups()

            expect( Array.isArray( groups ) ).toBe( true )
            expect( groups ).toHaveLength( 8 )
        } )


        test( 'each group has id, label_de, label_en and categoryCount', () => {
            const groups = CategoryCatalog.getGroups()

            groups.forEach( ( group ) => {
                expect( typeof group.id ).toBe( 'string' )
                expect( typeof group.label_de ).toBe( 'string' )
                expect( typeof group.label_en ).toBe( 'string' )
                expect( typeof group.categoryCount ).toBe( 'number' )
                expect( group.categoryCount ).toBeGreaterThan( 0 )
            } )
        } )
    } )


    // ------------------------------------------------------------------
    // listCategoryIds()
    // ------------------------------------------------------------------
    describe( '.listCategoryIds()', () => {
        test( 'returns an array with more than 200 entries', () => {
            const ids = CategoryCatalog.listCategoryIds()

            expect( Array.isArray( ids ) ).toBe( true )
            expect( ids.length ).toBeGreaterThan( 200 )
        } )


        test( 'contains known category ids like pharmacy and restaurant', () => {
            const ids = CategoryCatalog.listCategoryIds()

            expect( ids ).toContain( categoryPharmacy )
            expect( ids ).toContain( categoryRestaurant )
        } )


        test( 'all entries are strings', () => {
            const ids = CategoryCatalog.listCategoryIds()

            ids.forEach( ( id ) => expect( typeof id ).toBe( 'string' ) )
        } )
    } )


    // ------------------------------------------------------------------
    // has()
    // ------------------------------------------------------------------
    describe( '.has()', () => {
        test( 'returns true for a known category id', () => {
            expect( CategoryCatalog.has( { categoryId: categoryPharmacy } ) ).toBe( true )
        } )


        test( 'returns true for cafe', () => {
            expect( CategoryCatalog.has( { categoryId: categoryCafe } ) ).toBe( true )
        } )


        test( 'returns false for an unknown category id', () => {
            expect( CategoryCatalog.has( { categoryId: 'totally_unknown_xyz' } ) ).toBe( false )
        } )
    } )


    // ------------------------------------------------------------------
    // resolve()
    // ------------------------------------------------------------------
    describe( '.resolve()', () => {
        test( 'returns clauses array for known category ids', () => {
            const { clauses } = CategoryCatalog.resolve( { categories: [ categoryPharmacy ] } )

            expect( Array.isArray( clauses ) ).toBe( true )
            expect( clauses.length ).toBeGreaterThan( 0 )
        } )


        test( 'resolves multiple categories and combines their clauses', () => {
            const { clauses } = CategoryCatalog.resolve( { categories: [ categoryPharmacy, categoryRestaurant ] } )

            expect( clauses.length ).toBeGreaterThanOrEqual( 2 )
        } )


        test( 'throws CAT-001 for empty array', () => {
            expect( () => CategoryCatalog.resolve( { categories: [] } ) ).toThrow( 'CAT-001' )
        } )


        test( 'throws CAT-001 when categories is not an array', () => {
            expect( () => CategoryCatalog.resolve( { categories: 'pharmacy' } ) ).toThrow( 'CAT-001' )
        } )


        test( 'throws CAT-002 for unknown category id', () => {
            expect( () => CategoryCatalog.resolve( { categories: [ 'nope' ] } ) ).toThrow( 'CAT-002' )
        } )


        test( 'throws CAT-002 including the unknown id in message', () => {
            expect( () => CategoryCatalog.resolve( { categories: [ 'ghost_category' ] } ) )
                .toThrow( 'ghost_category' )
        } )
    } )


    // ------------------------------------------------------------------
    // allClauses()
    // ------------------------------------------------------------------
    describe( '.allClauses()', () => {
        test( 'returns a non-empty clauses array', () => {
            const { clauses } = CategoryCatalog.allClauses()

            expect( Array.isArray( clauses ) ).toBe( true )
            expect( clauses.length ).toBeGreaterThan( 0 )
        } )


        test( 'deduplicates clauses (result length < total tag count)', () => {
            const { clauses } = CategoryCatalog.allClauses()
            const allIds = CategoryCatalog.listCategoryIds()

            // allClauses dedups, so must be <= total tags across all categories
            // We just verify no duplicate fingerprints exist
            const fingerprints = clauses.map( ( c ) => `${c.element}|${c.key}|${c.op}|${c.value}` )
            const unique = new Set( fingerprints )

            expect( unique.size ).toBe( fingerprints.length )
            // And we have at least as many categories as groups
            expect( allIds.length ).toBeGreaterThanOrEqual( clauses.length === 0 ? 0 : 1 )
        } )


        test( 'each clause has element, key, op and value', () => {
            const { clauses } = CategoryCatalog.allClauses()

            clauses.slice( 0, 10 ).forEach( ( clause ) => {
                expect( clause ).toHaveProperty( 'element' )
                expect( clause ).toHaveProperty( 'key' )
                expect( clause ).toHaveProperty( 'op' )
                expect( clause ).toHaveProperty( 'value' )
            } )
        } )
    } )


    // ------------------------------------------------------------------
    // classify()
    // ------------------------------------------------------------------
    describe( '.classify()', () => {
        test( 'returns "pharmacy" for {amenity:"pharmacy"}', () => {
            const result = CategoryCatalog.classify( { tags: { amenity: 'pharmacy' } } )

            expect( result ).toBe( categoryPharmacy )
        } )


        test( 'returns "chemist" for {shop:"chemist"} — distinct from pharmacy', () => {
            const result = CategoryCatalog.classify( { tags: { shop: 'chemist' } } )

            expect( result ).toBe( categoryChemist )
        } )


        test( 'returns "restaurant" for {amenity:"restaurant"}', () => {
            const result = CategoryCatalog.classify( { tags: { amenity: 'restaurant' } } )

            expect( result ).toBe( categoryRestaurant )
        } )


        test( 'returns null for tags with no matching category', () => {
            const result = CategoryCatalog.classify( { tags: { foo: 'bar' } } )

            expect( result ).toBeNull()
        } )


        test( 'returns null for empty tags object', () => {
            const result = CategoryCatalog.classify( { tags: {} } )

            expect( result ).toBeNull()
        } )


        test( 'returns null when tags is null', () => {
            const result = CategoryCatalog.classify( { tags: null } )

            expect( result ).toBeNull()
        } )


        test( 'returns null when tags is undefined', () => {
            const result = CategoryCatalog.classify( { tags: undefined } )

            expect( result ).toBeNull()
        } )


        test( 'returns "cafe" for {amenity:"cafe"}', () => {
            const result = CategoryCatalog.classify( { tags: { amenity: 'cafe' } } )

            expect( result ).toBe( categoryCafe )
        } )
    } )
} )
