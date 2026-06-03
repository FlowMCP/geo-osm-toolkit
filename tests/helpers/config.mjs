// Central test configuration — no hardcoded values in test files
const testConfig = {
    // Coordinates: Berlin Mitte
    validLat: 52.5200,
    validLon: 13.4050,
    // Bounding box: small Berlin area
    validBbox: {
        minLon: 13.38,
        minLat: 52.50,
        maxLon: 13.43,
        maxLat: 52.54
    },
    // Radius values
    validRadius: 500,
    maxRadius: 2000,
    // Known category ids from categories.json
    categoryPharmacy: 'pharmacy',
    categoryRestaurant: 'restaurant',
    categoryChemist: 'chemist',
    categoryCafe: 'cafe',
    // Known selection ids from selections.json
    selectionPublicTransport: 'public_transport',
    selectionDailyShopping: 'daily_shopping',
    selectionFoodDrink: 'food_drink',
    selectionHealth: 'health',
    selectionCulture: 'culture',
    // ODbL attribution string
    sampleAttribution: 'Data © OSM, ODbL',
    // Overpass generator string
    sampleGenerator: 'Overpass API'
}

export { testConfig }
