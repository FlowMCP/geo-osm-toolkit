# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Local routing network `osm-route.duckdb` built with DuckDB alone (`ST_ReadOSM`):
  `OsmRouteConverter` (stage per region, assemble all regions) and
  `scripts/build-route.mjs`. Per-mode direction flags (foot, bike, car),
  parsed OSM `maxspeed` (NULL when unknown — never an invented speed).
- `OsmRouteQuery.travelTime` — network distance and time from one origin to
  1..50 targets (Dijkstra over a corridor), multi-candidate snapping, optional
  MultiLineString geometry.
- `OsmGeocodeQuery` — local forward and reverse geocoding over `osm-map` and
  `osm-poi` (house number → street → named object → place → postcode). A city
  narrows the search through its boundary polygon; several matching places give
  `ambiguous` with candidates, never a guessed hit. `parseQuery` splits free text.

## [0.1.0] - 2026-06-04

Initial release (Memo 100).

### Added
- Query OpenStreetMap via the **Overpass API as a live-query data source**
  (HTTP per call + cache), the third FlowMCP geo add-on category.
- Curated multi-key categories and pre-built combined selections (gotchas baked in).
- Reusable spatial methods: `nearPoint`, `inBoundingBox`, `discoverCategories`,
  `runOverpassQL`, returning normalized RFC-7946 FeatureCollections.
- `test-on-push` CI workflow (geo standard).
