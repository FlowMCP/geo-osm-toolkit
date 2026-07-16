#
# osm_boundaries_region.py
# ------------------------
# Memory-efficient admin-boundary export for ONE region (Memo 155). At country
# scale, reconstructing every admin boundary from the full-country PBF in one
# QuackOSM pass thrashes memory (the final geometry consolidation exceeds RAM,
# even with disk spill). The fix is to process SMALL region PBFs one at a time
# (one Bundesland at a time) and union the results — each region's working set
# stays bounded. This script does one region; build-boundaries.sh orchestrates.
#
# Invoked as a real FILE (multiprocessing spawn re-imports __main__). Config via
# environment variables only (never argv):
#   OSM_PBF       absolute path to the region .osm.pbf (required)
#   OSM_BND_OUT   output GeoParquet path for this region (required)
#   OSM_SCRATCH   QuackOSM working dir + duckdb spill (required; put on the SSD)
#   OSM_DUCK_MEMORY  duckdb memory_limit (default 4GB)
#   OSM_DUCK_THREADS duckdb threads (default 3)
#   OSM_ADMIN_LEVELS comma admin levels (default 4,6,8 = state/district/municipality)
#
# admin_level is used almost exclusively on administrative boundaries, so a plain
# tags_filter on it captures them without an AND-group; keep_all_tags keeps name.

import os
import sys

import quackosm as q


def main():
    pbf = os.environ["OSM_PBF"]
    out = os.environ["OSM_BND_OUT"]
    scratch = os.environ["OSM_SCRATCH"]
    spill = os.path.join(scratch, "duckdb_spill")
    os.makedirs(spill, exist_ok=True)
    levels = os.environ.get("OSM_ADMIN_LEVELS", "4,6,8").split(",")
    duck = {
        "config_kwargs": {
            "memory_limit": os.environ.get("OSM_DUCK_MEMORY", "4GB"),
            "temp_directory": spill,
            "max_temp_directory_size": "300GB",
            "preserve_insertion_order": False,
            "threads": int(os.environ.get("OSM_DUCK_THREADS", "3")),
        }
    }
    path = q.convert_pbf_to_parquet(
        pbf,
        tags_filter={"admin_level": [level.strip() for level in levels]},
        keep_all_tags=True,
        explode_tags=False,
        sort_result=False,
        working_directory=scratch,
        result_file_path=out,
        ignore_cache=True,
        duckdb_conn_kwargs=duck,
    )
    print("BND_OK", path)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("BND_FAIL", type(error).__name__, str(error)[:200], file=sys.stderr)
        sys.exit(1)
