#!/bin/sh
# Rebuild site/zones/*.json (alert outlines) from NWS's zone shapefiles. Run from tools/ in Git Bash after `npm install`.
# Newest shapefile links: https://www.weather.gov/gis/PublicZones , /Counties , /FireZones , /MarineZones
# (file names carry their effective date; update the names below when NWS publishes new ones).
set -e
cd "$(dirname "$0")/raw"
B=https://www.weather.gov/source/gis/Shapefiles
for f in County/c_16ap26 WSOM/z_16ap26 WSOM/fz16ap26 WSOM/mz16ap26 WSOM/oz16ap26; do
  n=$(basename $f); [ -f $n.zip ] || curl -s -A "nwsradar-build" -o $n.zip "$B/$f.zip"; unzip -oq $n.zip
done
O=../../site/zones; mkdir -p $O; MS="npx --no-install mapshaper"; S="-simplify 4% keep-shapes planar"
$MS c_16ap26.shp -each 'id="C:"+STATE+"C"+FIPS.slice(2); n=COUNTYNAME+", "+STATE' -dissolve2 id copy-fields=n $S -filter-fields id,n -o $O/county.json format=geojson precision=0.001
$MS z_16ap26.shp -each 'id="Z:"+STATE+"Z"+ZONE; n=NAME+", "+STATE' -dissolve2 id copy-fields=n $S -filter-fields id,n -o $O/zone.json format=geojson precision=0.001
$MS fz16ap26.shp -each 'id="F:"+STATE+"Z"+ZONE; n=NAME+", "+STATE' -dissolve2 id copy-fields=n $S -filter-fields id,n -o $O/fire.json format=geojson precision=0.001
$MS -i mz16ap26.shp oz16ap26.shp combine-files -merge-layers force -each 'id="Z:"+ID; n=NAME' -dissolve2 id copy-fields=n $S -filter-fields id,n -o $O/marine.json format=geojson precision=0.001
# boundary lines drawn over the radar
$MS c_16ap26.shp -dissolve2 STATE -simplify 3% keep-shapes planar -innerlines -o $O/states.json format=geojson precision=0.001
$MS c_16ap26.shp -simplify 4% keep-shapes planar -innerlines -o $O/county-lines.json format=geojson precision=0.001
