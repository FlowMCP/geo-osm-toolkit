//
// FeatureNormalizer
// -----------------
// Turns the raw Overpass `{ elements[] }` payload into a normalized GeoJSON
// FeatureCollection (RFC 7946 — coordinates are [lon, lat], lon-first), the
// single output contract shared by every geo add-on. Each feature carries the
// canonical anchor fields: osm_id, name, category, _source, licence and (when a
// center point is given) _distanceMeters. Elements without a usable coordinate
// (relations/ways missing `center`) are dropped, not silently coerced.
//

const SOURCE = 'overpass'


export class FeatureNormalizer {
    static toFeatureCollection( { elements, licence, center = null, categoryOf = null, limit = null } ) {
        if( !Array.isArray( elements ) ) {
            throw new Error( 'NORM-001: elements must be an array' )
        }
        if( typeof licence !== 'string' || licence.length === 0 ) {
            throw new Error( 'NORM-002: licence (attribution) is required — no feature may ship without it' )
        }

        const features = elements
            .map( ( element ) => FeatureNormalizer.#toFeature( { element, licence, center, categoryOf } ) )
            .filter( ( feature ) => feature !== null )

        const sorted = center === null
            ? features
            : features.sort( ( a, b ) => a.properties._distanceMeters - b.properties._distanceMeters )

        const sliced = limit === null ? sorted : sorted.slice( 0, limit )

        return {
            type: 'FeatureCollection',
            features: sliced,
            meta: { count: sliced.length, source: SOURCE, licence }
        }
    }


    static #toFeature( { element, licence, center, categoryOf } ) {
        const point = FeatureNormalizer.#pointOf( { element } )
        if( point === null ) { return null }

        const tags = element.tags === undefined || element.tags === null ? {} : element.tags
        const properties = {
            osm_id: `${element.type}/${element.id}`,
            name: tags.name === undefined ? null : tags.name,
            category: categoryOf === null ? null : categoryOf( { element, tags } ),
            _source: SOURCE,
            licence,
            tags
        }
        if( center !== null ) {
            properties._distanceMeters = FeatureNormalizer.#haversineMeters( {
                lat1: center.lat, lon1: center.lon, lat2: point.lat, lon2: point.lon
            } )
        }
        return {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [ point.lon, point.lat ] },
            properties
        }
    }


    static #pointOf( { element } ) {
        if( typeof element.lat === 'number' && typeof element.lon === 'number' ) {
            return { lat: element.lat, lon: element.lon }
        }
        if( element.center !== undefined && element.center !== null
            && typeof element.center.lat === 'number' && typeof element.center.lon === 'number' ) {
            return { lat: element.center.lat, lon: element.center.lon }
        }
        return null
    }


    static #haversineMeters( { lat1, lon1, lat2, lon2 } ) {
        const toRad = ( deg ) => deg * Math.PI / 180
        const R = 6371000
        const dLat = toRad( lat2 - lat1 )
        const dLon = toRad( lon2 - lon1 )
        const a = Math.sin( dLat / 2 ) * Math.sin( dLat / 2 ) +
            Math.cos( toRad( lat1 ) ) * Math.cos( toRad( lat2 ) ) *
            Math.sin( dLon / 2 ) * Math.sin( dLon / 2 )
        const c = 2 * Math.atan2( Math.sqrt( a ), Math.sqrt( 1 - a ) )
        return Math.round( R * c * 10 ) / 10
    }
}
