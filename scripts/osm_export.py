#
# osm_export.py
# -------------
# QuackOSM export step of the local DuckDB bake (Backend B of geo-osm-toolkit).
# Reads a Geofabrik .osm.pbf and writes two GeoParquet files with reconstructed
# geometry: one POI layer (nodes + ways, broad tag coverage) and one boundary
# layer (administrative polygons for is_in). QuackOSM (kraina-ai) handles the
# node->way->polygon geometry assembly that raw ST_ReadOSM does not.
#
# Invoked as a real FILE by scripts/build-db.mjs (NOT via stdin/-c): QuackOSM
# uses multiprocessing 'spawn', whose workers re-import __main__ — a stdin/-c
# main has no file path and crashes the worker (misreported as MemoryError).
#
# Config comes from environment variables only (never argv, project rule):
#   OSM_PBF      absolute path to the input .osm.pbf (required)
#   OSM_SCRATCH  QuackOSM working directory (required; put on the SSD)
#   OSM_POI_OUT  output path for the POI GeoParquet (required)
#   OSM_BND_OUT  output path for the boundary GeoParquet (required)
#
# It prints ONE JSON line { "poi": <path>, "boundaries": <path>, ... } on
# success so the Node orchestrator can parse it deterministically.
#

import json
import os
import sys
import time

import quackosm as q


# POI coverage for "what is around me" (value True = any value for that key;
# keep_all_tags keeps every tag on the matched feature regardless). Deliberately
# EXCLUDES natural=* and man_made=* : at country scale these are dominated by
# millions of natural=tree / man_made=* clutter that explode the geometry
# working set (Memo 155: they made the Germany bake spill/OOM and run for hours).
# Every real POI category the geo provider serves is here; add specific
# natural/man_made VALUES back later if a use case needs them.
POI_TAGS = {
    "amenity": True,
    "shop": True,
    "tourism": True,
    "leisure": True,
    "healthcare": True,
    "office": True,
    "public_transport": True,
    "railway": True,
    "highway": ["bus_stop", "platform", "services", "rest_area"],
    "historic": True,
    "emergency": True,
}

BOUNDARY_TAGS = {"boundary": ["administrative"]}


def _require(name):
    value = os.environ.get(name)
    if value is None or len(value) == 0:
        print(f"OSM-EXPORT-001: {name} is required", file=sys.stderr)
        sys.exit(1)
    return value


def _duck_kwargs(scratch):
    # Force DuckDB to SPILL to disk (the SSD) instead of OOM-ing on the huge
    # ways/relations intermediates of a country-scale extract. Without a
    # temp_directory DuckDB cannot spill and aborts with an uncaught
    # OutOfMemoryException (Memo 155: Germany bake killed at 12.7 GiB). Lower
    # threads + no insertion-order preservation further cap peak memory.
    spill = os.path.join(scratch, "duckdb_spill")
    os.makedirs(spill, exist_ok=True)
    memory_limit = os.environ.get("OSM_DUCK_MEMORY", "5GB")
    threads = int(os.environ.get("OSM_DUCK_THREADS", "3"))
    return {
        "config_kwargs": {
            "memory_limit": memory_limit,
            "temp_directory": spill,
            "max_temp_directory_size": "300GB",
            "preserve_insertion_order": False,
            "threads": threads,
        }
    }


def _export(pbf, scratch, out_path, tags_filter):
    return q.convert_pbf_to_parquet(
        pbf,
        tags_filter=tags_filter,
        keep_all_tags=True,
        explode_tags=False,
        sort_result=False,
        working_directory=scratch,
        result_file_path=out_path,
        ignore_cache=True,
        duckdb_conn_kwargs=_duck_kwargs(scratch),
    )


def main():
    pbf = _require("OSM_PBF")
    scratch = _require("OSM_SCRATCH")
    poi_out = _require("OSM_POI_OUT")
    bnd_out = _require("OSM_BND_OUT")

    if not os.path.exists(pbf):
        print(f"OSM-EXPORT-002: input pbf not found: {pbf}", file=sys.stderr)
        sys.exit(1)

    started = time.time()
    poi_path = _export(pbf, scratch, poi_out, POI_TAGS)
    bnd_path = _export(pbf, scratch, bnd_out, BOUNDARY_TAGS)
    elapsed = round(time.time() - started, 1)

    print(json.dumps({
        "poi": str(poi_path),
        "boundaries": str(bnd_path),
        "pbf": pbf,
        "elapsedSeconds": elapsed
    }))


if __name__ == "__main__":
    main()
