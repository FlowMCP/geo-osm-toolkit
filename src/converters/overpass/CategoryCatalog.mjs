import catalog from '../../data/categories.json' with { type: 'json' }


//
// CategoryCatalog
// ---------------
// Loads the static, curated categories.json (8 groups, multi-key, OR-matching)
// and resolves a list of category ids into Overpass clause objects. Unknown ids
// throw (no silent default — a typo must surface, not be skipped).
//

const INDEX = new Map()
catalog.groups
    .forEach( ( group ) => {
        group.categories
            .forEach( ( category ) => {
                INDEX.set( category.id, { ...category, groupId: group.id } )
            } )
    } )


export class CategoryCatalog {
    static meta() {
        return { ...catalog.$meta }
    }


    static getGroups() {
        return catalog.groups
            .map( ( group ) => ( {
                id: group.id,
                label_de: group.label_de,
                label_en: group.label_en,
                categoryCount: group.categories.length
            } ) )
    }


    static listCategoryIds() {
        return [ ...INDEX.keys() ]
    }


    static has( { categoryId } ) {
        return INDEX.has( categoryId )
    }


    static resolve( { categories } ) {
        if( !Array.isArray( categories ) || categories.length === 0 ) {
            throw new Error( 'CAT-001: categories must be a non-empty array' )
        }
        const unknown = categories
            .filter( ( id ) => !INDEX.has( id ) )
        if( unknown.length > 0 ) {
            throw new Error( `CAT-002: unknown category id(s): ${unknown.join( ', ' )}` )
        }
        const clauses = categories
            .flatMap( ( id ) => INDEX.get( id ).tags )
        return { clauses }
    }


    // Bounded probe set for discoverCategories: ONE union query over the POI
    // keys the catalog actually uses, with transit restricted to real stop
    // values and bare road/landuse keys deliberately excluded (otherwise every
    // residential road would flood the result). Each returned element is then
    // classified against the full catalog client-side.
    static discoveryClauses() {
        const clauses = [
            { element: 'nwr',  key: 'amenity',    op: '~', value: '.' },
            { element: 'nwr',  key: 'shop',       op: '~', value: '.' },
            { element: 'nwr',  key: 'tourism',    op: '~', value: '.' },
            { element: 'nwr',  key: 'leisure',    op: '~', value: '.' },
            { element: 'nwr',  key: 'healthcare', op: '~', value: '.' },
            { element: 'nwr',  key: 'historic',   op: '~', value: '.' },
            { element: 'nwr',  key: 'office',     op: '~', value: '.' },
            { element: 'nwr',  key: 'craft',      op: '~', value: '.' },
            { element: 'node', key: 'highway',    op: '=', value: 'bus_stop' },
            { element: 'nwr',  key: 'railway',    op: '~', value: '^(station|halt|tram_stop)$' }
        ]
        return { clauses }
    }


    // Distinct clause set across the whole catalog (deduplicated), used by
    // discoverCategories to probe "what is here" in ONE union query.
    static allClauses() {
        const seen = new Set()
        const clauses = [ ...INDEX.values() ]
            .flatMap( ( category ) => category.tags )
            .filter( ( clause ) => {
                const fingerprint = `${clause.element}|${clause.key}|${clause.op}|${clause.value}`
                if( seen.has( fingerprint ) ) { return false }
                seen.add( fingerprint )
                return true
            } )
        return { clauses }
    }


    // Classify an element's tags into the first matching category id (or null).
    static classify( { tags } ) {
        const safeTags = tags === undefined || tags === null ? {} : tags
        const match = [ ...INDEX.values() ]
            .find( ( category ) => {
                return category.tags
                    .some( ( clause ) => CategoryCatalog.#clauseMatches( { clause, tags: safeTags } ) )
            } )
        return match === undefined ? null : match.id
    }


    static #clauseMatches( { clause, tags } ) {
        const value = tags[ clause.key ]
        if( value === undefined || value === null ) { return false }
        if( clause.op === '=' ) { return String( value ) === clause.value }
        return new RegExp( clause.value ).test( String( value ) )
    }
}
