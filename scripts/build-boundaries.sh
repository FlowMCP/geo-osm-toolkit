#!/bin/bash
#
# build-boundaries.sh — memory-efficient country admin boundaries (Memo 155).
#
# Reconstructing every admin boundary of a whole country from one PBF thrashes
# memory. Instead we process each sub-region (Bundesland) PBF separately — small
# working set each — and produce one boundary GeoParquet per region. The
# OsmDuckConverter then unions them via a read_parquet glob at bake time.
#
# Env (never argv):
#   OSM_REGIONS_DIR   where region PBFs are downloaded (required)
#   OSM_BND_OUT_DIR   where per-region boundary parquets are written (required)
#   OSM_SCRATCH       QuackOSM working dir + spill (required; on the SSD)
#   OSM_PY            QuackOSM venv python (required)
#   OSM_GEOFABRIK     Geofabrik base URL (default europe/germany)
#   OSM_REGIONS       space-separated region slugs (default: 16 Bundeslaender)
#
# Idempotent: an existing region parquet is skipped; downloads resume (curl -C -).
set -u

REGIONS_DIR="${OSM_REGIONS_DIR:?OSM_REGIONS_DIR required}"
OUT_DIR="${OSM_BND_OUT_DIR:?OSM_BND_OUT_DIR required}"
SCRATCH="${OSM_SCRATCH:?OSM_SCRATCH required}"
PY="${OSM_PY:?OSM_PY required}"
GEOFABRIK="${OSM_GEOFABRIK:-https://download.geofabrik.de/europe/germany}"
HERE="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

REGIONS="${OSM_REGIONS:-baden-wuerttemberg bayern berlin brandenburg bremen hamburg hessen mecklenburg-vorpommern niedersachsen nordrhein-westfalen rheinland-pfalz saarland sachsen sachsen-anhalt schleswig-holstein thueringen}"

mkdir -p "$REGIONS_DIR" "$OUT_DIR"
export OSM_SCRATCH

ok=0; fail=0
for region in $REGIONS; do
    pbf="$REGIONS_DIR/$region.osm.pbf"
    out="$OUT_DIR/bnd_$region.parquet"
    if [ -f "$out" ]; then echo "[skip] $region (exists)"; ok=$(( ok + 1 )); continue; fi
    echo "[dl] $region ..."
    curl -sL -C - --retry 5 -o "$pbf" "$GEOFABRIK/$region-latest.osm.pbf"
    echo "[bnd] $region reconstructing admin boundaries ..."
    rm -rf "$SCRATCH/duckdb_spill" "$SCRATCH/tmp"* 2>/dev/null
    OSM_PBF="$pbf" OSM_BND_OUT="$out" "$PY" "$HERE/osm_boundaries_region.py"
    if [ -f "$out" ]; then echo "[ok] $region"; ok=$(( ok + 1 )); else echo "[FAIL] $region"; fail=$(( fail + 1 )); fi
done
echo "BOUNDARIES_DONE ok=$ok fail=$fail (union via read_parquet('$OUT_DIR/*.parquet') at bake time)"
