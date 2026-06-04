# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-06-04

Initial release (Memo 100).

### Added
- Query OpenStreetMap via the **Overpass API as a live-query data source**
  (HTTP per call + cache), the third FlowMCP geo add-on category.
- Curated multi-key categories and pre-built combined selections (gotchas baked in).
- Reusable spatial methods: `nearPoint`, `inBoundingBox`, `discoverCategories`,
  `runOverpassQL`, returning normalized RFC-7946 FeatureCollections.
- `test-on-push` CI workflow (geo standard).
