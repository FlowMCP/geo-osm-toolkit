import selectionsData from '../../data/selections.json' with { type: 'json' }


//
// SelectionRegistry
// -----------------
// Pre-built combined selections (selections.json). Each selection bundles a
// coherent category group into ONE union query with the tag gotchas baked in.
// Unknown selection ids throw (no silent default).
//

export class SelectionRegistry {
    static meta() {
        return { ...selectionsData.$meta }
    }


    static list() {
        return Object
            .entries( selectionsData.selections )
            .map( ( [ id, selection ] ) => ( {
                id,
                label_de: selection.label_de,
                label_en: selection.label_en,
                description: selection.description,
                clauseCount: selection.clauses.length
            } ) )
    }


    static has( { selection } ) {
        return Object.prototype.hasOwnProperty.call( selectionsData.selections, selection )
    }


    static get( { selection } ) {
        if( !SelectionRegistry.has( { selection } ) ) {
            const available = Object.keys( selectionsData.selections ).join( ', ' )
            throw new Error( `SEL-001: unknown selection '${selection}'. Available: ${available}` )
        }
        const entry = selectionsData.selections[ selection ]
        return {
            clauses: entry.clauses.map( ( clause ) => ( { ...clause } ) ),
            label_de: entry.label_de,
            label_en: entry.label_en,
            description: entry.description
        }
    }
}
