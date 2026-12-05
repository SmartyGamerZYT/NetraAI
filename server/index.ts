import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import citiesConfig from '../config/cities.config.json';
import { countryNames as fallbackCountries } from '../config/countries.ts';
import orgRouter from './org-routes.ts';

const app = express();
const port = Number(process.env.PORT || 3001);
const STAC = 'https://planetarycomputer.microsoft.com/api/stac/v1';
const PC_TILES = 'https://planetarycomputer.microsoft.com/api/data/v1/item/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.png';
const PC_DATA = 'https://planetarycomputer.microsoft.com/api/data/v1';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://ovp.dresel.systems/api-as/interpreter'];
const OVERPASS_FALLBACKS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
let lastGeocodeAt = 0;
let geocodeQueue: Promise<void> = Promise.resolve();
const geocodeResultCache = new Map<string, { time: number; value: unknown }>();
const locationOptionCache = new Map<string, { time: number; value: unknown }>();
const heatMapCache = new Map<string, { time: number; value: unknown }>();
const waterBodyCache = new Map<string, { time: number; value: unknown }>();
const imageryMosaicCache = new Map<string, { time: number; id: string }>();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

type Box = [number, number, number, number];
type Scene = { id: string; properties?: Record<string, unknown> };
type RasterStatsResponse = { features?: Array<{ id?: string; properties?: { statistics?: Record<string, { mean?: number; count?: number; valid_pixels?: number; valid_percent?: number; histogram?: [number[], number[]] }> } }> };
const defaultCity = citiesConfig.cities.find((city) => city.id === citiesConfig.defaultCityId)!;
const fail = (res: express.Response, error: unknown) => res.status(502).json({ error: error instanceof Error ? error.message : 'Upstream data source unavailable' });
function readBox(value: unknown): Box | undefined {
  if (typeof value !== 'string') return;
  const parts = value.split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return;
  const [west, south, east, north] = parts;
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north || east - west > 5 || north - south > 5) return;
  return [west, south, east, north];
}
function boxAround(lon: number, lat: number, radius = 0.12): Box {
  const dx = Math.min(2, radius / Math.max(0.15, Math.cos(lat * Math.PI / 180)));
  return [Math.max(-180, lon - dx), Math.max(-90, lat - radius), Math.min(180, lon + dx), Math.min(90, lat + radius)];
}
function waitForGeocoder(): Promise<void> {
  const next = geocodeQueue.then(async () => { const wait = 1000 - (Date.now() - lastGeocodeAt); if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait)); lastGeocodeAt = Date.now(); });
  geocodeQueue = next.catch(() => {}); return next;
}
async function findScenes(collection: string, bbox: Box, datetime: string, limit = 20, cloudLimit = 60, cloudFirst = false) {
  const response = await fetch(`${STAC}/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collections: [collection], bbox, datetime, limit,
      query: { 'eo:cloud_cover': { lt: cloudLimit } },
      sortby: cloudFirst
        ? [{ field: 'properties.eo:cloud_cover', direction: 'asc' }, { field: 'properties.datetime', direction: 'desc' }]
        : [{ field: 'properties.datetime', direction: 'desc' }] }),
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error(`Planetary Computer STAC returned ${response.status}`);
  return await response.json() as { features?: Scene[] };
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', asOf: new Date().toISOString() }));
app.get('/api/default-location', (_req, res) => res.json({ name: defaultCity.name, region: defaultCity.state, label: `${defaultCity.name}, ${defaultCity.state}`,
  lon: defaultCity.center[0], lat: defaultCity.center[1], bbox: defaultCity.bbox, zoom: defaultCity.zoom }));

app.use('/api', orgRouter);

async function cachedLocationOptions(key: string, fetcher: () => Promise<unknown>) {
  const previous = locationOptionCache.get(key);
  if (previous && Date.now() - previous.time < 24 * 60 * 60 * 1000) return previous.value;
  const value = await fetcher(); locationOptionCache.set(key, { time: Date.now(), value }); return value;
}

app.get('/api/locations/countries', async (_req, res) => {
  try {
    const data = await cachedLocationOptions('countries', async () => {
      const response = await fetch('https://countriesnow.space/api/v0.1/countries', { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`Country list provider returned ${response.status}`);
      const body = await response.json() as { data?: Array<{ country?: string }> };
      const names = (body.data || []).map((row) => row.country).filter((name): name is string => Boolean(name)).sort();
      return names.length ? names : fallbackCountries;
    });
    res.set('Cache-Control', 'public, max-age=86400').json({ countries: data });
  } catch { res.set('Cache-Control', 'public, max-age=86400').json({ countries: fallbackCountries }); }
});

app.get('/api/locations/states', async (req, res) => {
  const country = String(req.query.country || '').trim();
  if (!country || country.length > 100) return res.status(400).json({ error: 'Choose a country first.' });
  try {
    const states = await cachedLocationOptions(`states:${country.toLowerCase()}`, async () => {
      const response = await fetch('https://countriesnow.space/api/v0.1/countries/states', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country }), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`State list provider returned ${response.status}`);
      const body = await response.json() as { data?: { states?: Array<{ name?: string }> } };
      return (body.data?.states || []).map((row) => row.name).filter(Boolean).sort();
    });
    res.set('Cache-Control', 'public, max-age=86400').json({ states });
  } catch (error) { fail(res, error); }
});

app.get('/api/locations/cities', async (req, res) => {
  const country = String(req.query.country || '').trim(); const state = String(req.query.state || '').trim();
  if (!country || !state || country.length > 100 || state.length > 120) return res.status(400).json({ error: 'Choose a country and state first.' });
  try {
    const cities = await cachedLocationOptions(`cities:${country.toLowerCase()}:${state.toLowerCase()}`, async () => {
      const response = await fetch('https://countriesnow.space/api/v0.1/countries/state/cities', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country, state }), signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`City list provider returned ${response.status}`);
      const body = await response.json() as { data?: string[] };
      return (body.data || []).sort((a, b) => a.localeCompare(b));
    });
    res.set('Cache-Control', 'public, max-age=86400').json({ cities });
  } catch (error) { fail(res, error); }
});

app.get('/api/locations/resolve', async (req, res) => {
  const city = String(req.query.city || '').trim(); const state = String(req.query.state || '').trim(); const country = String(req.query.country || '').trim();
  if (!city || !state || !country || [city, state, country].some((part) => part.length > 120)) return res.status(400).json({ error: 'Choose a country, state, and city.' });
  try {
    await waitForGeocoder();
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({ city, state, country, format: 'jsonv2', addressdetails: '1', limit: '5' }).toString();
    const response = await fetch(url, { headers: { 'user-agent': 'NetraAI/0.3 (urban climate research app)', accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`OpenStreetMap place lookup returned ${response.status}`);
    const hits = await response.json() as Array<{ lat: string; lon: string; display_name: string; type?: string; boundingbox?: string[]; address?: Record<string, string> }>;
    const hit = hits.find((candidate) => ['city', 'town', 'village', 'municipality', 'administrative'].includes(String(candidate.type))) || hits[0];
    if (!hit) return res.status(404).json({ error: `Could not locate ${city}, ${state}, ${country}.`, solution: 'Check the city spelling or choose a larger nearby city in the selectors.' });
    const lat = Number(hit.lat); const lon = Number(hit.lon);
    let bbox: Box | undefined;
    if (hit.boundingbox?.length === 4) {
      const [south, north, west, east] = hit.boundingbox.map(Number);
      bbox = readBox(`${west},${south},${east},${north}`);
    }
    bbox ||= boxAround(lon, lat);
    res.json({ name: city, region: `${state}, ${country}`, label: `${city}, ${state}, ${country}`, lat, lon, bbox, zoom: hit.type === 'city' ? 11 : 13,
      boundarySource: 'OpenStreetMap Nominatim place extent', boundaryNote: 'The geocoder extent is a search area, not an official municipal boundary.' });
  } catch (error) { fail(res, error); }
});

app.get('/api/geocode', async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (query.length < 2) return res.status(400).json({ error: 'Enter at least two characters.' });
  const coordinate = query.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coordinate) {
    const lat = Number(coordinate[1]); const lon = Number(coordinate[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return res.json({ results: [{ name: 'Coordinate location', label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lat, lon, bbox: boxAround(lon, lat), zoom: 13 }] });
    return res.status(400).json({ error: 'Enter coordinates as latitude, longitude (for example: 12.9716, 77.5946). You can also click the map to set a pin.' });
  }
  const cached = geocodeResultCache.get(query.toLowerCase()); if (cached && Date.now() - cached.time < 5 * 60 * 1000) return res.set('Cache-Control', 'public, max-age=300').json(cached.value);
  try {
    await waitForGeocoder();
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({ q: query, format: 'jsonv2', addressdetails: '1', limit: '5' }).toString();
    const response = await fetch(url, { headers: { 'user-agent': 'NetraAI/0.2 (urban climate research app)', accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`OpenStreetMap geocoder returned ${response.status}`);
    const hits = await response.json() as Array<{ lat: string; lon: string; display_name: string; name?: string; type?: string; address?: Record<string, string> }>;
    const results = hits.map((hit) => {
      const lat = Number(hit.lat); const lon = Number(hit.lon); const address = hit.address || {};
      const label = [hit.name, address.city || address.town || address.village || address.county, address.state, address.country].filter(Boolean).filter((part, index, all) => all.indexOf(part) === index).join(', ') || hit.display_name;
      return { name: hit.name || label, label, lat, lon, bbox: boxAround(lon, lat), zoom: hit.type === 'house' ? 15 : hit.type === 'city' ? 11 : 13 };
    });
    const result = { results, source: 'OpenStreetMap Nominatim', reason: results.length ? undefined : 'No matching place was found. Try a nearby town name or paste coordinates.' };
    geocodeResultCache.set(query.toLowerCase(), { time: Date.now(), value: result });
    res.set('Cache-Control', 'public, max-age=300').json(result);
  } catch (error) { fail(res, error); }
});

app.get('/api/imagery', async (req, res) => {
  const bbox = readBox(req.query.bbox);
  if (!bbox) return res.status(400).json({ error: 'A valid local bounding box is required. Search for a place or enter coordinates.' });
  const layer = String(req.query.layer || 'ndvi');
  const year = Number(req.query.year || new Date().getUTCFullYear());
  if (!['ndvi', 'ndbi', 'truecolor', 'lst'].includes(layer)) return res.status(400).json({ error: 'Unsupported satellite layer.' });
  if (!Number.isInteger(year) || year < 2017 || year > new Date().getUTCFullYear()) return res.status(400).json({ error: 'Choose a year from 2017 through the current year.' });
  const optical = layer !== 'lst';
  const collection = optical ? 'sentinel-2-l2a' : 'landsat-c2-l2';
  try {
    const data = await findScenes(collection, bbox, `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z`, 100, optical ? 40 : 50);
    const item = data.features?.[0];
    if (!item) return res.status(404).json({ error: `No usable ${collection} scenes cover this area in ${year}. Try another year or a nearby location.` });
    const params = new URLSearchParams();
    let legend: { title: string; min: number; max: number; unit: string };
    if (layer === 'truecolor') params.set('assets', 'visual');
    else if (layer === 'ndvi') {
      params.set('assets', 'B08'); params.append('assets', 'B04'); params.set('expression', '(B08_b1-B04_b1)/(B08_b1+B04_b1)');
      params.set('rescale', '-1,1'); params.set('colormap_name', 'rdylgn'); legend = { title: 'NDVI', min: -1, max: 1, unit: 'index' };
    } else if (layer === 'ndbi') {
      params.set('assets', 'B11'); params.append('assets', 'B08'); params.set('expression', '(B11_b1-B08_b1)/(B11_b1+B08_b1)');
      params.set('rescale', '-1,1'); params.set('colormap_name', 'rdylgn'); legend = { title: 'NDBI', min: -1, max: 1, unit: 'index' };
    } else {
      params.set('assets', 'lwir11'); params.set('expression', '(lwir11_b1*0.00341802+149)-273.15'); params.set('rescale', '0,60'); params.set('colormap_name', 'inferno');
      legend = { title: 'Land-surface temperature', min: 0, max: 60, unit: '°C' };
    }
    const cacheKey = `${collection}:${bbox.join(',')}:${year}`;
    let mosaicId = imageryMosaicCache.get(cacheKey)?.id;
    if (!mosaicId || Date.now() - (imageryMosaicCache.get(cacheKey)?.time || 0) > 6 * 60 * 60 * 1000) {
      try {
        const mosaic = await fetch(`${PC_DATA}/mosaic/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ collections: [collection], bbox, datetime: `${year}-01-01T00:00:00Z/${year}-12-31T23:59:59Z`, query: { 'eo:cloud_cover': { lt: optical ? 40 : 50 } }, sortby: [{ field: 'properties.eo:cloud_cover', direction: 'asc' }, { field: 'properties.datetime', direction: 'desc' }] }), signal: AbortSignal.timeout(25000) });
        if (mosaic.ok) { const registered = await mosaic.json() as { id?: string; searchid?: string }; mosaicId = registered.searchid || registered.id; if (mosaicId) imageryMosaicCache.set(cacheKey, { time: Date.now(), id: mosaicId }); }
      } catch { /* Use a single valid scene as a fallback if mosaic registration is unavailable. */ }
    }
    const itemParams = new URLSearchParams({ collection, item: item.id }); params.forEach((value, key) => itemParams.append(key, value));
    const mosaicParams = new URLSearchParams(params); mosaicParams.set('collection', collection);
    const tileTemplate = mosaicId
      ? `${PC_DATA}/mosaic/${mosaicId}/tiles/WebMercatorQuad/{z}/{x}/{y}@1x.png?${mosaicParams.toString()}`
      : `${PC_TILES}?${itemParams.toString()}`;
    res.set('Cache-Control', 'public, max-age=900').json({ layer, collection, itemId: mosaicId ? `mosaic:${mosaicId}` : item.id,
      acquiredAt: item.properties?.datetime ?? null, cloudCoverPct: item.properties?.['eo:cloud_cover'] ?? null,
      tiles: tileTemplate, mosaic: Boolean(mosaicId), legend: layer === 'truecolor' ? { title: 'Sentinel-2 true color', min: 0, max: 1, unit: 'reflectance' } : legend!,
      attribution: 'Microsoft Planetary Computer · Copernicus Sentinel-2 / USGS Landsat',
      note: layer === 'lst' ? 'Landsat Collection 2 Level-2 ST_B10 surface temperature during a daytime overpass.' : undefined });
  } catch (error) { fail(res, error); }
});

app.get('/api/heatmap', async (req, res) => {
  const bbox = readBox(req.query.bbox);
  if (!bbox) return res.status(400).json({ error: 'Select a city with a valid local map extent.' });
  const year = Number(req.query.year || new Date().getUTCFullYear());
  if (!Number.isInteger(year) || year < 2017 || year > new Date().getUTCFullYear()) return res.status(400).json({ error: 'Choose a year from 2017 through the current year.' });
  const cacheKey = `${bbox.join(',')}:${year}`; const cached = heatMapCache.get(cacheKey);
  if (cached && Date.now() - cached.time < 15 * 60 * 1000) return res.json(cached.value);
  const [west, south, east, north] = bbox;
  const gridSize = 4;
  const lonStep = (east - west) / gridSize; const latStep = (north - south) / gridSize;
  const features = [] as Array<{ type: 'Feature'; id: string; properties: { row: number; column: number }; geometry: { type: 'Polygon'; coordinates: number[][][] } }>;
  for (let row = 0; row < gridSize; row++) for (let column = 0; column < gridSize; column++) {
    const cellWest = west + column * lonStep; const cellEast = column === gridSize - 1 ? east : cellWest + lonStep;
    const cellSouth = south + row * latStep; const cellNorth = row === gridSize - 1 ? north : cellSouth + latStep;
    features.push({ type: 'Feature', id: `${row}-${column}`, properties: { row, column }, geometry: { type: 'Polygon', coordinates: [[[cellWest, cellSouth], [cellEast, cellSouth], [cellEast, cellNorth], [cellWest, cellNorth], [cellWest, cellSouth]]] } });
  }
  const asFeatureCollection = { type: 'FeatureCollection', features };
  const statsRequest = async (collection: string, item: string, assets: string[], expression?: string, categorical = false) => {
    const results: RasterStatsResponse[] = []; const failedCells: string[] = []; let nextFeature = 0;
    // The public raster service intermittently returns 5xx under parallel city requests.
    // Retry a cell, then keep the other valid cells instead of failing the whole map.
    const worker = async () => { while (nextFeature < features.length) {
      const feature = features[nextFeature++]; let completed = false;
      for (let attempt = 0; attempt < 3 && !completed; attempt++) {
        try {
          const url = new URL(`${PC_DATA}/item/statistics`); const params = new URLSearchParams({ collection, item });
          if (expression) params.set('expression', expression);
          if (categorical) { params.set('categorical', 'true'); for (const klass of [10, 20, 30, 40, 50, 60, 80, 90, 95, 100]) params.append('c', String(klass)); }
          assets.forEach((asset) => params.append('assets', asset)); url.search = params.toString();
          const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'FeatureCollection', features: [feature] }), signal: AbortSignal.timeout(45000) });
          if (response.ok) { results.push(await response.json() as RasterStatsResponse); completed = true; }
          else {
            const detail = (await response.text()).slice(0, 250);
            if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) {
              failedCells.push(String(feature.id));
              console.warn(`Planetary Computer statistics skipped cell ${feature.id} (${response.status}): ${detail}`);
              completed = true;
            }
          }
        } catch (error) {
          if (attempt === 2) { failedCells.push(String(feature.id)); console.warn(`Planetary Computer statistics skipped cell ${feature.id}: ${error instanceof Error ? error.message : 'upstream request failed'}`); completed = true; }
        }
        if (!completed) await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    } };
    await worker();
    return { features: results.flatMap((batch) => batch.features || []), failedCells } as RasterStatsResponse & { failedCells: string[] };
  };
  try {
    const from = `${year}-01-01T00:00:00Z`; const to = `${year}-12-31T23:59:59Z`;
    const [thermalScenes, vegetationScenes] = await Promise.all([
      findScenes('landsat-c2-l2', bbox, `${from}/${to}`, 100, 35),
      findScenes('sentinel-2-l2a', bbox, `${from}/${to}`, 100, 20),
    ]);
    const thermalItem = thermalScenes.features?.[0]; const vegetationItem = vegetationScenes.features?.[0];
    if (!thermalItem || !vegetationItem) return res.status(404).json({ unavailable: true,
      reason: `No usable Landsat temperature or Sentinel-2 vegetation scene covers this city extent in ${year}.`,
      solution: 'Choose another year, or try again after the next clear satellite pass.' });
    const [thermalStats, vegetationStats, builtStats, worldCoverSearch] = await Promise.all([
      statsRequest('landsat-c2-l2', thermalItem.id, ['lwir11'], '(lwir11_b1*0.00341802+149)-273.15'),
      statsRequest('sentinel-2-l2a', vegetationItem.id, ['B08', 'B04'], '(B08_b1-B04_b1)/(B08_b1+B04_b1)'),
      statsRequest('sentinel-2-l2a', vegetationItem.id, ['B11', 'B08'], '(B11_b1-B08_b1)/(B11_b1+B08_b1)'),
      fetch(`${STAC}/search`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ collections: ['esa-worldcover'], bbox, limit: 20 }), signal: AbortSignal.timeout(25000) }).then(async (r) => r.ok ? await r.json() as { features?: Array<{ id: string; bbox?: number[] }> } : { features: [] }),
    ]);
    const readStat = (feature: { id?: string; properties?: { statistics?: Record<string, { mean?: number; count?: number; valid_pixels?: number; valid_percent?: number }> } } | undefined, expression: string) => {
      const stat = feature?.properties?.statistics?.[expression];
      const count = Number(stat?.count ?? stat?.valid_pixels ?? 0); const mean = Number(stat?.mean);
      return Number.isFinite(mean) && count > 0 ? { mean, count } : undefined;
    };
    const lstExpr = '(lwir11_b1*0.00341802+149)-273.15'; const ndviExpr = '(B08_b1-B04_b1)/(B08_b1+B04_b1)'; const ndbiExpr = '(B11_b1-B08_b1)/(B11_b1+B08_b1)';
    const thermalById = new Map((thermalStats.features || []).map((feature) => [String(feature.id), feature]));
    const vegetationById = new Map((vegetationStats.features || []).map((feature) => [String(feature.id), feature]));
    const builtById = new Map((builtStats.features || []).map((feature) => [String(feature.id), feature]));
    const worldCoverItems = worldCoverSearch.features || [];
    const worldCoverByCell = new Map<string, { item: string; feature: typeof features[number] }[]>();
    for (const cell of features) {
      const coords = cell.geometry.coordinates[0]; const cx = (coords[0][0] + coords[2][0]) / 2; const cy = (coords[0][1] + coords[2][1]) / 2;
      const tile = worldCoverItems.find((x) => { const b = x.bbox; return b && cx >= b[0] && cx <= b[2] && cy >= b[1] && cy <= b[3]; });
      if (tile) worldCoverByCell.set(cell.id, [{ item: tile.id, feature: cell }]);
    }
    const coverResponses = await Promise.all([...new Set([...worldCoverByCell.values()].flat().map((x) => x.item))].map(async (item) => {
      try { return { item, stats: await statsRequest('esa-worldcover', item, ['map'], undefined, true) }; }
      catch (error) { console.warn(`WorldCover statistics unavailable for ${item}: ${error instanceof Error ? error.message : 'upstream request failed'}`); return { item, stats: { features: [] } as RasterStatsResponse }; }
    }));
    const coverByCell = new Map<string, Record<number, number>>();
    for (const response of coverResponses) for (const row of response.stats.features || []) {
      const histogram = row.properties?.statistics?.map_b1?.histogram; if (!histogram) continue;
      const counts = histogram[0], classes = histogram[1]; const values: Record<number, number> = {};
      classes.forEach((klass, i) => { values[klass] = counts[i] || 0; }); coverByCell.set(String(row.id), values);
    }
    const cells = features.map((feature) => {
      const temperature = readStat(thermalById.get(feature.id), lstExpr); const green = readStat(vegetationById.get(feature.id), ndviExpr); const ndbi = readStat(builtById.get(feature.id), ndbiExpr);
      const cover = coverByCell.get(feature.id); const openLandPixels = (cover?.[30] || 0) + (cover?.[60] || 0); const coverPixels = cover ? Object.values(cover).reduce((a, b) => a + b, 0) : 0;
      return { ...feature, properties: { ...feature.properties, lstCelsius: temperature?.mean, lstPixelCount: temperature?.count || 0, ndvi: green?.mean, ndviPixelCount: green?.count || 0, ndbi: ndbi?.mean, ndbiPixelCount: ndbi?.count || 0, openLandPixels, openLandPct: coverPixels ? Number((openLandPixels * 100 / coverPixels).toFixed(1)) : undefined, builtPixels: cover?.[50] || 0, waterPixels: cover?.[80] || 0, treePixels: cover?.[10] || 0, coverPixels, landCoverAvailable: Boolean(cover) } };
    }).filter((feature) => Number.isFinite(feature.properties.lstCelsius) && Number.isFinite(feature.properties.ndvi));
    if (cells.length < 4) return res.status(200).json({ unavailable: true,
      reason: `Only ${cells.length} grid cells returned valid paired heat and vegetation pixels in ${year}; some raster cells may have been unavailable.`,
      solution: 'Retry the analysis to use another request attempt, or choose a different year with clear satellite coverage.',
      landsatDate: thermalItem.properties?.datetime, sentinelDate: vegetationItem.properties?.datetime });
    const quantile = (values: number[], fraction: number) => { const sorted = [...values].sort((a, b) => a - b); const index = (sorted.length - 1) * fraction; const floor = Math.floor(index); return sorted[floor] + (sorted[Math.ceil(index)] - sorted[floor]) * (index - floor); };
    const heatThresholdCelsius = quantile(cells.map((cell) => cell.properties.lstCelsius!), 0.75);
    const ndviThreshold = quantile(cells.map((cell) => cell.properties.ndvi!), 0.5);
    const maxHeatCelsius = Math.max(...cells.map((cell) => cell.properties.lstCelsius!));
    const ranked = cells.map((cell) => ({ ...cell, properties: { ...cell.properties,
      highHeat: cell.properties.lstCelsius! > heatThresholdCelsius,
      heatIntensity: Math.max(0, Math.min(1, (cell.properties.lstCelsius! - heatThresholdCelsius) / Math.max(0.1, maxHeatCelsius - heatThresholdCelsius))),
      lowVegetation: cell.properties.ndvi! < ndviThreshold,
      prioritySignal: cell.properties.lstCelsius! > heatThresholdCelsius && cell.properties.ndvi! < ndviThreshold,
      plantationCandidate: cell.properties.lstCelsius! > heatThresholdCelsius && (cell.properties.openLandPct || 0) >= 30,
    } })).sort((a, b) => Number(b.properties.prioritySignal) - Number(a.properties.prioritySignal) || b.properties.lstCelsius! - a.properties.lstCelsius!);
    const totalLstPixels = ranked.reduce((sum, cell) => sum + cell.properties.lstPixelCount, 0);
    const totalNdviPixels = ranked.reduce((sum, cell) => sum + cell.properties.ndviPixelCount, 0);
    const weighted = (value: 'lstCelsius' | 'ndvi', count: 'lstPixelCount' | 'ndviPixelCount') => ranked.reduce((sum, cell) => sum + cell.properties[value]! * cell.properties[count], 0) / Math.max(1, ranked.reduce((sum, cell) => sum + cell.properties[count], 0));
    const result = { available: true, geojson: { type: 'FeatureCollection', features: ranked }, gridCellCount: ranked.length,
      pixelCounts: { lst: totalLstPixels, ndvi: totalNdviPixels }, meanLstCelsius: Number(weighted('lstCelsius', 'lstPixelCount').toFixed(2)), meanNdvi: Number(weighted('ndvi', 'ndviPixelCount').toFixed(3)),
      heatThresholdCelsius: Number(heatThresholdCelsius.toFixed(2)), ndviThreshold: Number(ndviThreshold.toFixed(3)),
      priorityCellCount: ranked.filter((cell) => cell.properties.prioritySignal).length,
      highHeatCellCount: ranked.filter((cell) => cell.properties.highHeat).length,
      openPlantingCellCount: ranked.filter((cell) => cell.properties.plantationCandidate).length,
      landsat: { itemId: thermalItem.id, acquiredAt: thermalItem.properties?.datetime, cloudCoverPct: thermalItem.properties?.['eo:cloud_cover'] },
      sentinel2: { itemId: vegetationItem.id, acquiredAt: vegetationItem.properties?.datetime, cloudCoverPct: vegetationItem.properties?.['eo:cloud_cover'] },
      resolutionNote: `The bounding box is divided into 4×4 cells. Raster statistics cover valid pixels in ${cells.length} paired cells${cells.length < features.length ? `; ${features.length - cells.length} cells without paired results were skipped` : ''}. Cells are classified relative to this selected city extent. The box extent is geocoder-derived, not an official municipal boundary.`,
      recommendation: coverByCell.size ? 'Red cells combine high surface heat, low vegetation, and mapped grass or bare/sparse cover. These are candidate zones, not verified vacant or plantable parcels; confirm access, ownership, utilities, soil, and current land use before planting.' : 'Temperature and vegetation were analyzed, but land-cover pixel statistics were unavailable. Open planting parcels cannot be identified until land-cover data are available.',
      landCoverSource: coverByCell.size ? 'ESA WorldCover 2021 · 10 m categorical land cover' : undefined,
      landCoverNote: coverByCell.size ? `Open land means mapped grassland or bare/sparse vegetation. WorldCover is a 2021 baseline; current conditions must be checked on the ground. Land-cover stats were available for ${coverByCell.size} cells.` : 'Land-cover pixel statistics were unavailable for this city extent; no open-land candidates are marked.' };
    heatMapCache.set(cacheKey, { time: Date.now(), value: result });
    res.set('Cache-Control', 'public, max-age=900').json(result);
  } catch (error) { fail(res, error); }
});

app.get('/api/places', async (req, res) => {
  const bbox = readBox(req.query.bbox);
  if (!bbox) return res.status(400).json({ error: 'A valid local bounding box is required.' });
  const [west, south, east, north] = bbox;
  const query = `[out:json][timeout:25];(node[amenity~"school|hospital|clinic|social_facility"](${south},${west},${north},${east});way[amenity~"school|hospital|clinic|social_facility"](${south},${west},${north},${east}););out center tags;`;
  try {
    let data: Record<string, unknown> | undefined; let lastStatus = 0;
    for (const endpoint of OVERPASS) {
      const upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NetraAI/0.2 (urban climate research app)' },
        body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(30000) });
      if (!upstream.ok) { lastStatus = upstream.status; continue; }
      data = await upstream.json() as Record<string, unknown>; break;
    }
    if (!data) throw new Error(`OpenStreetMap feature service returned ${lastStatus || 'no response'}. Retry shortly; the public service may be busy.`);
    res.set('Cache-Control', 'public, max-age=1800').json({ ...data, source: 'OpenStreetMap via Overpass', attribution: '© OpenStreetMap contributors' });
  } catch (error) { fail(res, error); }
});

app.get('/api/wards', async (req, res) => {
  const bbox = readBox(req.query.bbox);
  if (!bbox) return res.status(400).json({ error: 'A valid local bounding box is required.' });
  const [west, south, east, north] = bbox;
  const query = `[out:json][timeout:25];way[boundary=administrative][admin_level~"8|9|10"](${south},${west},${north},${east});out geom;`;
  try {
    let data: { elements?: Array<{ id: number; tags?: Record<string, string>; geometry?: Array<{ lat: number; lon: number }> }> } | undefined;
    let lastStatus = 0;
    for (const endpoint of OVERPASS) {
      const upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NetraAI/0.2 (urban climate research app)' },
        body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(30000) });
      if (!upstream.ok) { lastStatus = upstream.status; continue; }
      data = await upstream.json() as typeof data; break;
    }
    if (!data) return res.status(502).json({ unavailable: true, reason: `OpenStreetMap boundary service returned ${lastStatus || 'no response'}.`, solution: 'Retry in a minute or use an official municipal boundary dataset for this area.' });
    const features = (data.elements || []).filter((way) => way.geometry && way.geometry.length >= 4 && way.geometry[0].lat === way.geometry.at(-1)!.lat && way.geometry[0].lon === way.geometry.at(-1)!.lon).map((way) => ({
      type: 'Feature', properties: { ...way.tags, osmId: way.id }, geometry: { type: 'Polygon', coordinates: [way.geometry!.map((point) => [point.lon, point.lat])] },
    }));
    res.set('Cache-Control', 'public, max-age=3600').json({ geojson: { type: 'FeatureCollection', features }, wardCount: features.length,
      verifiedOfficial: false, source: 'OpenStreetMap via Overpass',
      unavailable: features.length === 0, reason: features.length ? undefined : 'No mapped ward-level administrative polygons were found in this area.',
      solution: features.length ? 'OSM boundaries are community mapped; verify them with the municipality before official use.' : 'No ward boundary polygons are present in OpenStreetMap for these coordinates. Use a nearby mapped administrative area or add an official municipal GeoJSON boundary dataset; satellite imagery can still be analysed without ward boundaries.' });
  } catch (error) { fail(res, error); }
});

app.get('/api/prediction-series', async (req, res) => {
  const lon = Number(req.query.lon); const lat = Number(req.query.lat);
  const unit = String(req.query.unit || 'years'); const past = Number(req.query.past || (unit === 'days' ? 180 : unit === 'months' ? 24 : 5)); const future = Number(req.query.future || 1);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
  if (!['days', 'months', 'years'].includes(unit) || !Number.isInteger(past) || past < 1 || past > 3650 || !Number.isInteger(future) || future < 1 || future > 3650) return res.status(400).json({ error: 'Choose a valid daily, monthly, or yearly interval.' });
  const now = new Date(); const dayMs = 86400000; const durationDays = unit === 'days' ? past : unit === 'months' ? past * 30.4375 : past * 365.25;
  const start = new Date(now.getTime() - durationDays * dayMs); const pointBox: Box = [lon - 0.002, lat - 0.002, lon + 0.002, lat + 0.002];
  try {
    const scenes = await findScenes('landsat-c2-l2', pointBox, `${start.toISOString()}/${now.toISOString()}`, 100, 25);
    const candidates = (scenes.features || []).slice(0, 72); const sampled: Array<{ date: string; lstCelsius: number }> = [];
    let nextIndex = 0;
    const worker = async () => { while (nextIndex < candidates.length) { const scene = candidates[nextIndex++]; const url = new URL(`${PC_DATA}/item/point/${lon},${lat}`); url.search = new URLSearchParams({ collection: 'landsat-c2-l2', item: scene.id, assets: 'lwir11' }).toString();
        try { const response = await fetch(url, { signal: AbortSignal.timeout(12000) }); if (!response.ok) continue; const body = await response.json() as { values?: number[] }; const dn = Number(body.values?.[0]); if (!Number.isFinite(dn) || dn <= 0 || dn >= 65535) continue; const temp = dn * 0.00341802 + 149 - 273.15; if (temp < -20 || temp > 80) continue; sampled.push({ date: String(scene.properties?.datetime || ''), lstCelsius: Number(temp.toFixed(2)) }); } catch { /* skip an individual unavailable scene */ }
      } };
    await Promise.all(Array.from({ length: 5 }, () => worker())); sampled.sort((a, b) => a.date.localeCompare(b.date));
    const median = (values: number[]) => { const sorted = [...values].sort((a,b)=>a-b); const mid = Math.floor(sorted.length/2); return sorted.length % 2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2; };
    const grouped = new Map<string, typeof sampled>(); for (const row of sampled) { const key = unit === 'years' ? row.date.slice(0,4) : row.date.slice(0,7); grouped.set(key, [...(grouped.get(key) || []), row]); }
    const observations = unit === 'days' ? sampled : [...grouped.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([period, rows]) => ({ date: unit === 'years' ? `${period}-07-01T12:00:00Z` : `${period}-15T12:00:00Z`, lstCelsius: Number(median(rows.map((r)=>r.lstCelsius)).toFixed(2)) }));
    if (observations.length < 3) return res.json({ available: false, unit, past, future, observations, forecasts: [], reason: `Only ${observations.length} usable ${unit === 'days' ? 'satellite acquisitions' : unit === 'years' ? 'annual satellite medians' : 'monthly satellite medians'} were found in the selected ${unit} window.`, solution: 'Expand the past window or try a nearby coordinate with more clear satellite coverage.' });
    const normals = new Map<number, number>(); if (unit === 'months') for (let month=0; month<12; month++) { const vals=observations.filter(r=>new Date(r.date).getUTCMonth()===month).map(r=>r.lstCelsius); if(vals.length) normals.set(month,median(vals)); }
    const xs = observations.map((row) => new Date(row.date).getTime() / (dayMs * 365.25)); const meanX=xs.reduce((a,b)=>a+b,0)/xs.length;
    const baseline=observations.map((row)=>unit==='days'?row.lstCelsius:row.lstCelsius-(normals.get(new Date(row.date).getUTCMonth()) ?? 0)); const meanY=baseline.reduce((a,b)=>a+b,0)/baseline.length;
    const denominator=xs.reduce((s,x)=>s+(x-meanX)**2,0); const slope=denominator>0?xs.reduce((s,x,i)=>s+(x-meanX)*(baseline[i]-meanY),0)/denominator:0; const intercept=meanY-slope*meanX;
    const forecastCount = unit === 'years' ? Math.min(future, 5) : 5;
    const futureDays = unit === 'days' ? future : unit === 'months' ? future * 30.4375 : future * 365.25; const forecasts = Array.from({ length: forecastCount }, (_, i) => { const date = unit === 'years' ? new Date(Date.UTC(now.getUTCFullYear() + i + 1, 6, 1, 12)) : new Date(now.getTime() + futureDays * dayMs * (i + 1) / forecastCount); const anomaly=intercept+slope*(date.getTime()/(dayMs*365.25)); const seasonal=unit==='months'?(normals.get(date.getUTCMonth())??meanY):0; return { date: date.toISOString(), lstCelsius: Number(Math.max(-10, Math.min(65, seasonal+anomaly)).toFixed(1)) }; });
    res.json({ available: true, unit, past, future, observations, rawSceneCount: sampled.length, forecasts, trendCelsiusPerYear: Number(slope.toFixed(3)), source: 'Microsoft Planetary Computer · USGS Landsat Collection 2 Level-2', caveat: `Observed points are ${unit === 'days' ? 'individual clear-sky Landsat acquisitions' : unit === 'years' ? 'annual median Landsat temperatures' : 'monthly median Landsat temperatures'}; yearly trends are fitted to annual medians so seasonal swings cannot become false year-to-year drops. Future values are exploratory trend extrapolations, not weather forecasts; short windows are especially uncertain.` });
  } catch (error) { fail(res, error); }
});

app.get('/api/prediction', async (req, res) => {
  const lon = Number(req.query.lon); const lat = Number(req.query.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
  const now = new Date(); const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const pointBox: Box = [lon - 0.002, lat - 0.002, lon + 0.002, lat + 0.002];
  const observations: Array<{ year: number; date: string; lstCelsius: number; cloudCoverPct: number }> = [];
  const vegetation: Array<{ year: number; date: string; ndvi: number; cloudCoverPct: number }> = [];
  const sample = async (collection: string, item: string, assets: string[]) => {
    const url = new URL(`${PC_DATA}/item/point/${lon},${lat}`);
    const params = new URLSearchParams({ collection, item }); assets.forEach((asset) => params.append('assets', asset)); url.search = params.toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) return [] as number[];
    const result = await response.json() as { values?: number[] };
    return result.values || [];
  };
  try {
    for (let year = now.getUTCFullYear() - 5; year <= now.getUTCFullYear(); year++) {
      const lastDay = new Date(Date.UTC(year, now.getUTCMonth() + 1, 0)).getUTCDate();
      const dateRange = `${year}-${month}-01T00:00:00Z/${year}-${month}-${lastDay}T23:59:59Z`;
      const [thermalScenes, vegetationScenes] = await Promise.all([
        findScenes('landsat-c2-l2', pointBox, dateRange, 10, 25, true),
        findScenes('sentinel-2-l2a', pointBox, dateRange, 10, 25, true),
      ]);
      const [thermalObservation, vegetationObservation] = await Promise.all([
        (async () => {
          for (const scene of thermalScenes.features || []) {
            const values = await sample('landsat-c2-l2', scene.id, ['lwir11']); const dn = Number(values[0]);
            if (!Number.isFinite(dn) || dn <= 0 || dn >= 65535) continue;
            const temperature = dn * 0.00341802 + 149 - 273.15;
            if (temperature < -20 || temperature > 80) continue;
            return { year, date: String(scene.properties?.datetime || ''), lstCelsius: Number(temperature.toFixed(2)), cloudCoverPct: Number(scene.properties?.['eo:cloud_cover'] ?? 100) };
          }
          return undefined;
        })(),
        (async () => {
          for (const scene of vegetationScenes.features || []) {
            const values = await sample('sentinel-2-l2a', scene.id, ['B08', 'B04']);
            const nir = Number(values[0]); const red = Number(values[1]); const denominator = nir + red;
            if (!Number.isFinite(nir) || !Number.isFinite(red) || nir <= 0 || red < 0 || denominator <= 0) continue;
            const ndvi = (nir - red) / denominator;
            if (ndvi < -1 || ndvi > 1) continue;
            return { year, date: String(scene.properties?.datetime || ''), ndvi: Number(ndvi.toFixed(3)), cloudCoverPct: Number(scene.properties?.['eo:cloud_cover'] ?? 100) };
          }
          return undefined;
        })(),
      ]);
      if (thermalObservation) observations.push(thermalObservation);
      if (vegetationObservation) vegetation.push(vegetationObservation);
    }
    if (observations.length < 3) return res.status(200).json({ available: false, reason: `Only ${observations.length} valid same-season Landsat temperature observations were found and ${vegetation.length} NDVI observations. At least 3 temperature years are needed for a trend; heat-and-green comparison also needs 3 paired years.`, solution: 'Try a nearby pin with clearer coverage, or return after another satellite pass. The app will not fill missing satellite values with estimates.', observations, vegetation, source: 'Microsoft Planetary Computer · USGS Landsat Collection 2 Level-2 · Copernicus Sentinel-2 L2A' });
    const xs = observations.map((row) => row.year); const ys = observations.map((row) => row.lstCelsius);
    const xMean = xs.reduce((a, b) => a + b, 0) / xs.length; const yMean = ys.reduce((a, b) => a + b, 0) / ys.length;
    const slope = xs.reduce((sum, x, index) => sum + (x - xMean) * (ys[index] - yMean), 0) / xs.reduce((sum, x) => sum + (x - xMean) ** 2, 0);
    const intercept = yMean - slope * xMean;
    const meanAbsoluteResidual = ys.reduce((sum, value, index) => sum + Math.abs(value - (intercept + slope * xs[index])), 0) / ys.length;
    const predictions = [1, 3].map((yearsAhead) => {
      const lstCelsius = intercept + slope * (now.getUTCFullYear() + yearsAhead);
      const spread = Math.max(1, meanAbsoluteResidual * 2);
      return { yearsAhead, year: now.getUTCFullYear() + yearsAhead, lstCelsius: Number(lstCelsius.toFixed(1)),
        trendRangeCelsius: [Number(Math.max(-10, lstCelsius - spread).toFixed(1)), Number(Math.min(60, lstCelsius + spread).toFixed(1))] };
    });
    const paired = observations.flatMap((temperature) => {
      const green = vegetation.find((row) => row.year === temperature.year);
      return green ? [{ year: temperature.year, lstCelsius: temperature.lstCelsius, ndvi: green.ndvi, lstDate: temperature.date, ndviDate: green.date }] : [];
    });
    let plantingScenario: { available: boolean; coolingRangeCelsius?: [number, number]; matchedYears: number; note: string } = { available: false, matchedYears: paired.length, note: 'A local tree scenario needs at least four matched same-season temperature and NDVI years with enough NDVI variation.' };
    if (paired.length >= 4) {
      const ndviMean = paired.reduce((sum, row) => sum + row.ndvi, 0) / paired.length;
      const lstMean = paired.reduce((sum, row) => sum + row.lstCelsius, 0) / paired.length;
      const ndviVariance = paired.reduce((sum, row) => sum + (row.ndvi - ndviMean) ** 2, 0);
      if (ndviVariance > 0.0001) {
        const covariance = paired.reduce((sum, row) => sum + (row.ndvi - ndviMean) * (row.lstCelsius - lstMean), 0);
        const associationSlope = covariance / ndviVariance;
        if (associationSlope < 0) {
          const low = Math.abs(associationSlope * 0.1); const high = Math.abs(associationSlope * 0.2);
          plantingScenario = { available: true, coolingRangeCelsius: [Number(low.toFixed(2)), Number(high.toFixed(2))], matchedYears: paired.length, note: `Indicative same-season association from ${paired.length} matched local Landsat/NDVI years for a +0.10 to +0.20 NDVI scenario; this is not a causal or validated tree-cooling forecast.` };
        } else plantingScenario = { available: false, matchedYears: paired.length, note: 'Matched local satellite history did not show a negative heat/NDVI association, so a cooling value is not inferred.' };
      }
    }
    let heatGreenAnalysis: Record<string, unknown>;
    if (paired.length < 3) {
      heatGreenAnalysis = { available: false, reason: `Only ${paired.length} years have both valid temperature and NDVI samples at this coordinate; at least 3 paired years are needed to compare local heat and vegetation.`, solution: 'Try a nearby pin with clear coverage in both satellites, or rerun after the next satellite pass.', pairedYears: paired.length };
    } else {
      const current = paired.at(-1)!; const baseline = paired.slice(0, -1);
      const percentile = (values: number[], fraction: number) => { const sorted = [...values].sort((a, b) => a - b); const index = (sorted.length - 1) * fraction; const lower = Math.floor(index); return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower); };
      const historicalHeatP75 = percentile(baseline.map((row) => row.lstCelsius), 0.75);
      const historicalNdviMedian = percentile(baseline.map((row) => row.ndvi), 0.5);
      const heatAnomaly = current.lstCelsius > historicalHeatP75;
      const vegetationDeficit = current.ndvi < historicalNdviMedian;
      heatGreenAnalysis = { available: true, current, historicalHeatP75Celsius: Number(historicalHeatP75.toFixed(2)), historicalNdviMedian: Number(historicalNdviMedian.toFixed(3)), heatAnomaly, vegetationDeficit, prioritySignal: heatAnomaly && vegetationDeficit,
        recommendation: heatAnomaly && vegetationDeficit
          ? 'This point is hotter than its own same-season historical 75th percentile and has lower NDVI than its local historical median. Survey nearby public land and validate ownership, utilities, and soil before prioritizing native canopy planting. This signal does not identify a plantable parcel.'
          : heatAnomaly ? 'This point has a same-season heat anomaly, but NDVI is not below its local baseline. Review shade, surface material, and nearby public land before choosing an intervention.'
            : vegetationDeficit ? 'Vegetation is below this point’s historical median, but the temperature sample is not above its local heat threshold. Check nearby shade and land-use before prioritizing.'
              : 'The latest paired observation does not meet this point’s historical heat and vegetation-deficit criteria.' };
    }
    res.json({ available: true, model: 'Ordinary least-squares linear trend on observed same-month Landsat surface temperature', slopeCelsiusPerYear: Number(slope.toFixed(2)), meanAbsoluteResidualCelsius: Number(meanAbsoluteResidual.toFixed(2)), predictions, observations, vegetation, heatGreenAnalysis, plantingScenario, source: 'Microsoft Planetary Computer · USGS Landsat Collection 2 Level-2 · Copernicus Sentinel-2 L2A', caveat: 'Trend extrapolation, not a weather forecast. It uses clear satellite samples at one coordinate in the current calendar month; seasonal variability and future land-use changes are not modeled. The displayed trend range is ±2× historical mean absolute residual (minimum ±1°C), not a statistical confidence interval. Heat and green comparisons use the coordinate’s own historical baseline, not a citywide comparison.' });
  } catch (error) { fail(res, error); }
});

app.get('/api/land-environment', async (req, res) => {
  const lat = Number(req.query.lat); const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return res.status(400).json({ error: 'Valid coordinates are required for land-condition data.' });
  const today = new Date(); const end = new Date(today.getTime() - 5 * 86400000); const start = new Date(end.getTime() - 29 * 86400000);
  const dateString = (date: Date) => date.toISOString().slice(0, 10);
  const soilUrl = new URL('https://rest.isric.org/soilgrids/v2.0/properties/query');
  soilUrl.search = new URLSearchParams({ lon: String(lon), lat: String(lat), property: 'phh2o', depth: '0-5cm', value: 'mean' }).toString();
  for (const property of ['soc', 'nitrogen', 'clay', 'sand']) soilUrl.searchParams.append('property', property);
  const weatherUrl = new URL('https://archive-api.open-meteo.com/v1/archive');
  weatherUrl.search = new URLSearchParams({ latitude: String(lat), longitude: String(lon), start_date: dateString(start), end_date: dateString(end),
    hourly: 'soil_moisture_0_to_7cm,soil_temperature_0_to_7cm', daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum', timezone: 'auto' }).toString();
  const elevationUrl = new URL('https://api.open-meteo.com/v1/elevation'); elevationUrl.search = new URLSearchParams({ latitude: String(lat), longitude: String(lon) }).toString();
  const [soilResult, weatherResult, elevationResult] = await Promise.allSettled([
    fetch(soilUrl, { signal: AbortSignal.timeout(25000) }).then(async (r) => { if (!r.ok) throw new Error(`SoilGrids returned ${r.status}`); return await r.json() as { properties?: { layers?: Array<{ name: string; unit_measure?: { target_units?: string; d_factor?: number }; depths?: Array<{ label?: string; values?: { mean?: number | null } }> }> } }; }),
    fetch(weatherUrl, { signal: AbortSignal.timeout(25000) }).then(async (r) => { if (!r.ok) throw new Error(`Open-Meteo Archive returned ${r.status}`); return await r.json() as { hourly?: { soil_moisture_0_to_7cm?: Array<number | null>; soil_temperature_0_to_7cm?: Array<number | null> }; daily?: { time?: string[]; temperature_2m_max?: Array<number | null>; temperature_2m_min?: Array<number | null>; precipitation_sum?: Array<number | null> }; latitude?: number; longitude?: number }; }),
    fetch(elevationUrl, { signal: AbortSignal.timeout(15000) }).then(async (r) => { if (!r.ok) throw new Error(`Elevation API returned ${r.status}`); return await r.json() as { elevation?: number[] } }),
  ]);
  let soil: Record<string, unknown> | undefined; let soilError: string | undefined; let weather: Record<string, unknown> | undefined; let weatherError: string | undefined;
  if (soilResult.status === 'fulfilled') {
    const layers = soilResult.value.properties?.layers || []; const values: Record<string, { value: number; unit: string } | undefined> = {};
    for (const row of layers) { const raw = row.depths?.[0]?.values?.mean; const factor = Number(row.unit_measure?.d_factor || 1); const value = raw === null || raw === undefined || !Number.isFinite(Number(raw)) ? undefined : Number(raw) / factor; values[row.name] = value === undefined ? undefined : { value: Number(value.toFixed(3)), unit: row.unit_measure?.target_units || '' }; }
    const hasAny = Object.values(values).some(Boolean); const ph = values.phh2o?.value; const soc = values.soc?.value;
    const fertilityClass = ph === undefined || soc === undefined ? 'Insufficient soil data for a fertility screen' : ph >= 5.5 && ph <= 7.5 && soc >= 10 ? 'Potentially favorable soil signal' : ph < 5.5 || ph > 8.5 || soc < 5 ? 'Potential low-fertility constraints' : 'Mixed soil signal; crop-specific review needed';
    soil = { available: hasAny, depth: '0-5 cm', values, fertilityClass,
      note: hasAny ? 'SoilGrids modelled soil property estimates; spatial support is much coarser than an individual parcel.' : 'SoilGrids returned no values at this coordinate (common in masked or built-up pixels). Fertility cannot be rated from the supplied image.' };
  } else soilError = soilResult.reason instanceof Error ? soilResult.reason.message : 'Soil property service unavailable.';
  if (weatherResult.status === 'fulfilled') {
    const data = weatherResult.value; const mean = (arr?: Array<number | null>) => { const v = (arr || []).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)); return v.length ? v.reduce((a,b)=>a+b,0)/v.length : undefined; };
    const maxes = data.daily?.temperature_2m_max || []; const mins = data.daily?.temperature_2m_min || []; const rain = data.daily?.precipitation_sum || [];
    const validMax = maxes.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)); const validMin = mins.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const validRain = rain.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)); const soilWater = data.hourly?.soil_moisture_0_to_7cm || [];
    const recentWater = soilWater.slice(-168); const recentMoisture = mean(recentWater); const monthMoisture = mean(soilWater);
    const moistureStatus = recentMoisture === undefined || monthMoisture === undefined ? undefined : recentMoisture < monthMoisture * 0.8 ? 'Drier than this month’s modelled average' : recentMoisture > monthMoisture * 1.2 ? 'Wetter than this month’s modelled average' : 'Near this month’s modelled average';
    weather = { available: validMax.length > 0, source: 'Open-Meteo Archive · ERA5/ERA5-Land reanalysis', gridCell: [data.latitude, data.longitude], period: `${dateString(start)} to ${dateString(end)}`,
      meanDailyHighCelsius: mean(validMax) === undefined ? undefined : Number(mean(validMax)!.toFixed(1)), meanDailyLowCelsius: mean(validMin) === undefined ? undefined : Number(mean(validMin)!.toFixed(1)),
      daysAbove35C: validMax.filter((v) => v >= 35).length, daysBelow5C: validMin.filter((v) => v <= 5).length,
      precipitationTotalMm: validRain.length ? Number(validRain.reduce((a,b)=>a+b,0).toFixed(1)) : undefined,
      recentSoilMoistureM3M3: recentMoisture === undefined ? undefined : Number(recentMoisture.toFixed(3)), moistureStatus,
      recentSoilTemperatureCelsius: mean(data.hourly?.soil_temperature_0_to_7cm) === undefined ? undefined : Number(mean(data.hourly?.soil_temperature_0_to_7cm)!.toFixed(1)),
      note: 'Weather and shallow soil moisture/temperature are gridded reanalysis context, not measurements of this parcel. Soil moisture at 0–7 cm is not groundwater level; temperature flags are general screening indicators, not crop-specific limits.' };
  } else weatherError = weatherResult.reason instanceof Error ? weatherResult.reason.message : 'Historical weather service unavailable.';
  const elevation = elevationResult.status === 'fulfilled' ? { metres: elevationResult.value.elevation?.[0], source: 'Copernicus DEM GLO-90 via Open-Meteo · approximately 90 m grid' } : undefined;
  let groundwater: Record<string, unknown> = { status: 'No nearby well reading found', note: 'Public USGS well measurements are only available in the United States; any result describes a reporting well within the search area, not this exact parcel. Most countries require local well or borehole records.' };
  if (lat >= 24 && lat <= 50 && lon >= -126 && lon <= -66) {
    try {
      const [w, s, e, n] = [lon - 0.25, lat - 0.25, lon + 0.25, lat + 0.25];
      const url = new URL('https://api.waterdata.usgs.gov/ogcapi/v0/collections/field-measurements/items'); url.search = new URLSearchParams({ f: 'json', bbox: `${w},${s},${e},${n}`, parameter_code: '72019', limit: '100', sortby: '-time' }).toString();
      const response = await fetch(url, { signal: AbortSignal.timeout(18000) }); if (!response.ok) throw new Error(`USGS well API returned ${response.status}`);
      const body = await response.json() as { features?: Array<{ properties?: Record<string, unknown>; geometry?: { coordinates?: number[] } }> };
      const wells = (body.features || []).map((f) => ({ properties: f.properties || {}, coordinates: f.geometry?.coordinates || [] })).filter((x) => Number.isFinite(Number(x.properties.value)) && x.coordinates.length >= 2).sort((a,b) => Math.hypot(a.coordinates[0]-lon,a.coordinates[1]-lat)-Math.hypot(b.coordinates[0]-lon,b.coordinates[1]-lat));
      const nearest = wells[0]; if (nearest) groundwater = { status: 'Nearby measured well data found', value: Number(nearest.properties.value), unit: nearest.properties.unit_of_measure, date: nearest.properties.time, monitoringLocation: nearest.properties.monitoring_location_id, distanceKm: Number((Math.hypot((nearest.coordinates[0]-lon)*111*Math.cos(lat*Math.PI/180),(nearest.coordinates[1]-lat)*111)).toFixed(1)), source: 'USGS Water Data field measurements · parameter 72019 · depth to groundwater', note: 'This is a discrete result from the nearest returned USGS well within roughly 25 km, not the uploaded parcel. Check its date, well construction, and local hydrogeology before applying it.' };
    } catch { groundwater = { status: 'USGS well service unavailable', note: 'No well reading is being inferred. Retry later or use local monitoring-well/borehole records.' }; }
  }
  res.json({ coordinates: { lat, lon }, soil, soilError, weather, weatherError,
    elevation,
    fertility: soil?.available ? { status: String((soil as { fertilityClass?: string }).fertilityClass || 'Soil property estimates available.'), classification: 'General screening from mapped pH and organic-carbon signals only; not a crop-specific or field-tested fertility verdict.' } : { status: 'Unavailable at this coordinate', classification: 'SoilGrids has no mapped values here. Fertility is not guessed from RGB pixels.' },
    waterTable: groundwater });
});

app.get('/api/water-bodies', async (req, res) => {
  const bbox=readBox(req.query.bbox); if(!bbox)return res.status(400).json({error:'Select a city with a valid map extent.'});
  const lat=Number(req.query.lat),lon=Number(req.query.lon);if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180)return res.status(400).json({error:'Valid city coordinates are required.'});
  const cacheKey=`${bbox.join(',')}:${lat.toFixed(3)}:${lon.toFixed(3)}`;const cached=waterBodyCache.get(cacheKey);if(cached&&Date.now()-cached.time<15*60*1000)return res.json(cached.value);
  const [west,south,east,north]=bbox;const box=`${south},${west},${north},${east}`;
  const query=`[out:json][timeout:25];(way["natural"="water"](${box});way["landuse"="reservoir"](${box});way["waterway"~"river|stream|canal|riverbank|ditch"](${box});way["landuse"="residential"](${box}););out geom;`;
  let elements:Array<{id:number;tags?:Record<string,string>;geometry?:Array<{lat:number;lon:number}>}>|undefined;let osmError='';
  for(const endpoint of [...OVERPASS].reverse()){try{const upstream=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','user-agent':'NetraAI/0.2 (urban climate research app)'},body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(30000)});if(!upstream.ok){osmError=`OpenStreetMap returned ${upstream.status}`;continue;}const body=await upstream.json() as {elements?:typeof elements;remark?:string};if(body.remark){osmError='OpenStreetMap could not process this city extent';continue;}elements=body.elements||[];osmError='';break;}catch(error){osmError=error instanceof Error?error.message:'OpenStreetMap water features unavailable';}}
  const isClosed=(points:Array<{lat:number;lon:number}>)=>points.length>=4&&points[0].lat===points.at(-1)!.lat&&points[0].lon===points.at(-1)!.lon;
  const waterItems=(elements||[]).filter((item)=>item.geometry&&item.geometry.length>=2&&(item.tags?.natural==='water'||item.tags?.landuse==='reservoir'||Boolean(item.tags?.waterway)));
  const waterFeatures=waterItems.map((item)=>{const points=item.geometry!;const closed=isClosed(points);return{type:'Feature',properties:{name:item.tags?.name||item.tags?.['name:en']||item.tags?.water||item.tags?.waterway||item.tags?.landuse||'Mapped water body',kind:item.tags?.waterway?'waterway':item.tags?.landuse==='reservoir'?'reservoir':item.tags?.water||'water body',osmId:item.id},geometry:closed?{type:'Polygon',coordinates:[points.map((p)=>[p.lon,p.lat])]}:{type:'LineString',coordinates:points.map((p)=>[p.lon,p.lat])}};});
  const residential=(elements||[]).filter((item)=>item.tags?.landuse==='residential'&&item.geometry&&isClosed(item.geometry));
  const flowUrl=new URL('https://flood-api.open-meteo.com/v1/flood');flowUrl.search=new URLSearchParams({latitude:String(lat),longitude:String(lon),daily:'river_discharge',past_days:'30',forecast_days:'7',timezone:'GMT'}).toString();
  let riverFlow:{current?:number;forecastMax?:number;unit:string;date?:string;source:string;aboveRecentBaseline?:boolean;status?:string;baselineP90?:number}|undefined;
  try{const upstream=await fetch(flowUrl,{signal:AbortSignal.timeout(20000)});if(upstream.ok){const data=await upstream.json() as {daily?:{time?:string[];river_discharge?:Array<number|null>};latitude?:number;longitude?:number};const times=data.daily?.time||[],values=data.daily?.river_discharge||[],today=new Date().toISOString().slice(0,10);const past=values.filter((v,i):v is number=>times[i]<today&&typeof v==='number'&&Number.isFinite(v));const future=values.filter((v,i):v is number=>times[i]>=today&&typeof v==='number'&&Number.isFinite(v));const sorted=[...past].sort((a,b)=>a-b);const p90=sorted.length?sorted[Math.floor((sorted.length-1)*.9)]:undefined;const forecastMax=future.length?Math.max(...future):undefined;const currentIndex=times.findIndex((d)=>d>=today);const current=currentIndex>=0?values[currentIndex]??undefined:past.at(-1);let status='normal';if(p90!==undefined&&p90>0&&forecastMax!==undefined&&forecastMax>p90*1.25)status='high';else if(p90!==undefined&&p90>0&&forecastMax!==undefined&&forecastMax>p90)status='watch';riverFlow={current:current===undefined?undefined:Number(current.toFixed(2)),forecastMax:forecastMax===undefined?undefined:Number(forecastMax.toFixed(2)),unit:'m³/s',date:times[currentIndex>=0?currentIndex:Math.max(0,times.length-1)],source:`Open-Meteo Flood API · GloFAS · approx. 5 km grid near ${Number(data.latitude).toFixed(3)}, ${Number(data.longitude).toFixed(3)}`,aboveRecentBaseline:status!=='normal',status,baselineP90:p90===undefined?undefined:Number(p90.toFixed(2))};}}
  catch{riverFlow=undefined;}
  let waterLevel:{value:number;unit:string;date?:string;station?:string;distanceKm?:number;source:string;status?:string;baselineP90?:number}|undefined;
  if(lat>=24&&lat<=50&&lon>=-126&&lon<=-66){try{const url=new URL('https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items');url.search=new URLSearchParams({f:'json',bbox:`${west},${south},${east},${north}`,parameter_code:'00065',limit:'100'}).toString();const r=await fetch(url,{signal:AbortSignal.timeout(20000)});if(r.ok){const body=await r.json() as {features?:Array<{properties?:Record<string,unknown>;geometry?:{coordinates?:number[]}}>};const gauges=(body.features||[]).map((f)=>({p:f.properties||{},xy:f.geometry?.coordinates||[]})).filter((f)=>f.p.monitoring_location_id&&Number.isFinite(Number(f.p.value))&&f.xy.length>=2).sort((a,b)=>Math.hypot(a.xy[0]-lon,a.xy[1]-lat)-Math.hypot(b.xy[0]-lon,b.xy[1]-lat));const gauge=gauges[0];if(gauge){const site=String(gauge.p.monitoring_location_id),dateEnd=new Date().toISOString().slice(0,10),dateStart=new Date(Date.now()-30*86400000).toISOString().slice(0,10);const dailyUrl=new URL('https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items');dailyUrl.search=new URLSearchParams({f:'json',monitoring_location_id:site,parameter_code:'00065',statistic_id:'00003',datetime:`${dateStart}/${dateEnd}`,limit:'100'}).toString();let baseline:number[]=[];try{const dr=await fetch(dailyUrl,{signal:AbortSignal.timeout(15000)});if(dr.ok){const d=await dr.json() as {features?:Array<{properties?:{value?:string|number}}>};baseline=(d.features||[]).map((x)=>Number(x.properties?.value)).filter(Number.isFinite);}}catch{}const sorted=[...baseline].sort((a,b)=>a-b);const p90=sorted.length?sorted[Math.floor((sorted.length-1)*.9)]:undefined;const p75=sorted.length?sorted[Math.floor((sorted.length-1)*.75)]:undefined;const value=Number(gauge.p.value);const status=p90!==undefined&&value>=p90?'high':p75!==undefined&&value>=p75?'watch':'normal';waterLevel={value:Number(value.toFixed(2)),unit:String(gauge.p.unit_of_measure||''),date:String(gauge.p.time||''),station:site,distanceKm:Number((Math.hypot((gauge.xy[0]-lon)*111*Math.cos(lat*Math.PI/180),(gauge.xy[1]-lat)*111)).toFixed(1)),source:'USGS latest continuous gage height · parameter 00065',status,baselineP90:p90};}}}catch{waterLevel=undefined;}}
  const haversine=(a:[number,number],b:[number,number])=>{const rad=Math.PI/180;const dLat=(b[1]-a[1])*rad,dLon=(b[0]-a[0])*rad;const h=Math.sin(dLat/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dLon/2)**2;return 12742000*Math.asin(Math.sqrt(h));};
  const waterPoints=waterItems.flatMap((item)=>item.geometry||[]).filter((_,i)=>i%Math.max(1,Math.ceil(waterItems.reduce((n,item)=>n+(item.geometry?.length||0),0)/800))===0).map((p):[number,number]=>[p.lon,p.lat]);
  const hydroHigh=waterLevel?.status==='high'||riverFlow?.status==='high';const hydroWatch=!hydroHigh&&(waterLevel?.status==='watch'||riverFlow?.status==='watch');
  const residentialFeatures=residential.map((item)=>{const coords=item.geometry!;const ring=coords.slice(0,-1);const center:[number,number]=[ring.reduce((sum,p)=>sum+p.lon,0)/ring.length,ring.reduce((sum,p)=>sum+p.lat,0)/ring.length];const distance=waterPoints.length?Math.min(...waterPoints.map((point)=>haversine(center,point))):undefined;const nearby=distance!==undefined&&distance<=300;const risk=nearby?(hydroHigh?'high':hydroWatch?'watch':'exposure'):'none';return{type:'Feature',properties:{name:item.tags?.name||item.tags?.landuse||'Mapped residential area',distanceToWaterMeters:distance===undefined?undefined:Math.round(distance),waterloggingRisk:risk,osmId:item.id},geometry:{type:'Polygon',coordinates:[coords.map((p)=>[p.lon,p.lat])]}};});
  const riskLevel=hydroHigh?'high':hydroWatch?'watch':waterPoints.length?'no-signal':'unavailable';
  const riskNote=hydroHigh?'High-water signal: a nearby gauge is above its recent 30-day 90th percentile, or the local GloFAS discharge forecast is well above recent flow. Red residential polygons are within 300 m of mapped water. This is a screening alert, not an official flood warning.':hydroWatch?'Watch signal: forecast river discharge is above recent baseline or a nearby gauge is reporting, with residential exposure near mapped water. This is not an official flood warning.':waterPoints.length?'Mapped residential areas within 300 m of mapped water are shown as exposure only; no high-flow signal is available. Waterlogging cannot be confirmed without local drainage, elevation, and observed flood data.':'No mapped water features or usable hydrology signal were returned for a residential waterlogging screen.';
  const result={available:true,waterGeojson:{type:'FeatureCollection',features:waterFeatures},residentialGeojson:{type:'FeatureCollection',features:residentialFeatures.filter((f)=>f.properties.waterloggingRisk!=='none')},waterBodyCount:waterFeatures.length,residentialAreaCount:residential.length,residentialExposureCount:residentialFeatures.filter((f)=>f.properties.waterloggingRisk!=='none').length,riskLevel,waterLevel,riverFlow,riskNote,source:`OpenStreetMap via Overpass · ${riverFlow?.source||'GloFAS flow unavailable'}${waterLevel?` · ${waterLevel.source}`:''}`,unavailable:!elements,reason:osmError||undefined};
  waterBodyCache.set(cacheKey,{time:Date.now(),value:result});
  res.set('Cache-Control','public, max-age=900').json(result);
});

app.get('/api/sources', (_req, res) => res.json({ sources: [
  { id: 'planetary-computer', status: 'live', supports: ['Sentinel-2 NDVI', 'Sentinel-2 NDBI', 'Sentinel-2 true color', 'Landsat surface temperature', 'historical samples for trend prediction'] },
  { id: 'esa-worldcover', status: 'live', supports: ['10 m land-cover classes for tree, grassland, built-up, bare land, and water'] },
  { id: 'soilgrids', status: 'live', supports: ['modelled soil pH, organic carbon, nitrogen, clay, and sand when mapped values exist'] },
  { id: 'open-meteo', status: 'live', supports: ['recent gridded weather and shallow soil moisture', 'Copernicus DEM elevation'] },
  { id: 'open-meteo-flood', status: 'live', supports: ['modelled GloFAS river discharge at approximately 5 km resolution; this is not a direct water-level measurement'] },
  { id: 'usgs-water-data', status: 'partial', supports: ['nearby continuous river-gage height and groundwater readings at reporting US sites only'] },
  { id: 'openstreetmap-nominatim', status: 'live', supports: ['worldwide place and coordinate search'] },
  { id: 'openstreetmap-overpass', status: 'live', supports: ['mapped water features, rivers, residential land-use, schools, hospitals, clinics, and community-mapped administrative boundaries'] },
  { id: 'nasa-appeears', status: 'not-configured', reason: 'Prediction and satellite layers use Planetary Computer directly; AppEEARS task processing is a future integration.' },
  { id: 'google-earth-engine', status: 'credentials-required', reason: 'GEE service account and processing jobs are not configured.' },
] }));

app.post('/api/chat', async (req, res) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'The NetraAI chatbot is not configured yet.', solution: 'Add a rotated OpenRouter key to OPENROUTER_API_KEY in the ignored .env file, then restart the server.' });
  const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(-12) : [];
  if (messages.length === 0 || messages.some((message: { role?: string; content?: string }) => !['user', 'assistant'].includes(String(message.role)) || typeof message.content !== 'string' || message.content.length > 2000)) {
    return res.status(400).json({ error: 'Send up to 12 chat messages, each no longer than 2,000 characters.' });
  }
  const appContext = typeof req.body?.context === 'object' && req.body.context ? req.body.context as { location?: string; coordinates?: [number, number] } : {};
  const lastUserQuestion = [...messages].reverse().find((message: { role?: string }) => message.role === 'user')?.content || '';
  const weatherQuestion = /\b(weather|temperature|temp\b|forecast|rainfall|rain|humidity|wind speed)\b/i.test(lastUserQuestion);
  let placeQuery = '';
  if (weatherQuestion) {
    const placeMatch = lastUserQuestion.match(/\b(?:in|at|for|of)\s+(.+?)[?.!,]*$/i);
    const afterWeatherWord = lastUserQuestion.match(/\b(?:weather|temperature|temp|forecast)\s+(?:(?:in|at|for|of)\s+)?([a-z][a-z .'-]{1,70})/i);
    placeQuery = (placeMatch?.[1] || afterWeatherWord?.[1] || '').replace(/\b(right now|currently|today|tomorrow|this week|please|now)\b.*$/i, '').trim();
    if (/^(here|there|my area|current location|this app|netraai)$/i.test(placeQuery)) placeQuery = '';
  }
  let weatherContext: Record<string, unknown> | undefined;
  try {
    let coordinates = placeQuery ? undefined : Array.isArray(appContext.coordinates) && appContext.coordinates.length === 2 && appContext.coordinates.every(Number.isFinite) ? appContext.coordinates : undefined;
    let placeLabel = appContext.location || 'selected map pin';
    if (placeQuery.length >= 2) {
      await waitForGeocoder();
      const geocodeUrl = new URL('https://nominatim.openstreetmap.org/search');
      geocodeUrl.search = new URLSearchParams({ q: placeQuery.slice(0, 100), format: 'jsonv2', limit: '1' }).toString();
      const geocodeResponse = await fetch(geocodeUrl, { headers: { 'user-agent': 'NetraAI/0.3 (urban climate research app)', accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      if (geocodeResponse.ok) {
        const hits = await geocodeResponse.json() as Array<{ lat: string; lon: string; display_name: string }>;
        if (hits[0]) { coordinates = [Number(hits[0].lat), Number(hits[0].lon)]; placeLabel = hits[0].display_name; }
      }
    }
    if (weatherQuestion && coordinates?.every(Number.isFinite)) {
      const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
      weatherUrl.search = new URLSearchParams({ latitude: String(coordinates[0]), longitude: String(coordinates[1]), current: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,wind_speed_10m,weather_code', timezone: 'auto' }).toString();
      const weatherResponse = await fetch(weatherUrl, { signal: AbortSignal.timeout(12000) });
      if (weatherResponse.ok) { const weather = await weatherResponse.json() as { current?: Record<string, unknown>; current_units?: Record<string, string>; timezone?: string }; weatherContext = { place: placeLabel, coordinates, currentModelledWeather: weather.current, units: weather.current_units, timezone: weather.timezone, source: 'Open-Meteo current model estimate; not a local station observation.' }; }
    }
  } catch { /* The assistant can still answer from the selected map context when weather lookup fails. */ }
  const context = JSON.stringify({ app: appContext, requestedPlaceWeather: weatherContext }).slice(0, 5000);
  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'X-Title': 'NetraAI Urban Climate Assistant' },
      body: JSON.stringify({ model: process.env.OPENROUTER_MODEL || 'openrouter/auto', temperature: 0.45, max_tokens: 1200,
        messages: [{ role: 'system', content: `You are NetraAI, a helpful general-purpose conversational assistant inside an urban climate application. Answer the user’s question directly across ordinary topics; do not refuse just because a question is not about NetraAI. For a weather question, answer for the specifically requested city using requestedPlaceWeather when present; otherwise use the selected map pin's coordinates from app context. Never substitute the map pin for a named city. State temperatures as Open-Meteo modelled current estimates, with units and the place; never call them verified station readings. If live weather lookup failed, say so and give a useful next step. For NetraAI, satellite, mapping, ecology, or location-specific questions, use supplied live context and distinguish measurements from estimates. Never invent live measurements, public land ownership, or verified planting suitability. Explain technical topics in plain language and ask a brief follow-up only when needed. For medical, legal, financial, or current-event questions, give careful general information and say when current/local professional sources should be checked. Current app context: ${context}` }, ...messages] }),
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({})) as { error?: { message?: string } };
      return res.status(502).json({ error: `OpenRouter returned ${response.status}${detail.error?.message ? `: ${detail.error.message}` : ''}.`, solution: response.status === 401 || response.status === 402 ? 'Check that OPENROUTER_API_KEY is valid and has available credits.' : 'Check OPENROUTER_MODEL or retry in a minute.' });
    }
    const body = await response.json() as { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }> };
    const content = body.choices?.[0]?.message?.content;
    const answer = typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part.text || '').join('\n').trim() : undefined;
    if (!answer) return res.status(502).json({ error: 'The chatbot model returned no text. Try again.' });
    res.json({ answer });
  } catch (error) { fail(res, error); }
});

app.post('/api/plantation-suggestions', async (req, res) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'OpenRouter is not configured for planting suggestions.', solution: 'Add a rotated key to OPENROUTER_API_KEY in the ignored .env file and restart the API server.' });
  const bbox = readBox(req.body?.bbox);
  if (!bbox) return res.status(400).json({ error: 'A valid city heat-map extent is required.' });
  const zones = Array.isArray(req.body?.zones) ? req.body.zones.slice(0, 30).filter((zone: { lat?: number; lon?: number }) => Number.isFinite(zone?.lat) && Number.isFinite(zone?.lon) && Math.abs(zone.lat!) <= 90 && Math.abs(zone.lon!) <= 180) : [];
  if (!zones.length) return res.status(400).json({ error: 'Heat-map cells are not available yet. Analyse a city first.' });
  const roadZones = zones.filter((zone: { highHeat?: boolean; openLandPct?: number }) => zone.highHeat || Number(zone.openLandPct) >= 25).slice(0, 24);
  const zoneQueries = roadZones.map((zone: { lat: number; lon: number }) => `(way["highway"](around:350,${zone.lat},${zone.lon});way["area:highway"](around:350,${zone.lat},${zone.lon});way["landuse"="grass"](around:350,${zone.lat},${zone.lon});way["landuse"~"^(industrial|commercial|retail)$"](around:350,${zone.lat},${zone.lon});way["building"~"^(industrial|warehouse|factory)$"](around:350,${zone.lat},${zone.lon});)`);
  const roadQuery = `[out:json][timeout:25];${zoneQueries.join('')};out center tags;`;
  let roadFeatures: Array<{ id: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }> = [];
  let heatContextFeatures: Array<{ id: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }> = [];
  let roadsNote = 'No OpenStreetMap roads or grassed median/verge features were returned near the selected heat cells.';
  try {
    let lastStatus = 0;
    let lastFailure = '';
    for (const endpoint of [...OVERPASS, ...OVERPASS_FALLBACKS]) {
      let upstream: Response;
      try { upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NetraAI/0.2 (urban climate research app)' }, body: new URLSearchParams({ data: roadQuery }), signal: AbortSignal.timeout(9000) }); }
      catch (error) { lastFailure = error instanceof Error ? error.message : 'Connection failed'; continue; }
      if (!upstream.ok) { lastStatus = upstream.status; continue; }
      let body: { elements?: Array<{ id: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }>; remark?: string };
      try { body = await upstream.json() as typeof body; } catch { lastFailure = 'Invalid response from road map provider'; continue; }
      if (body.remark) { lastStatus = 400; continue; }
      heatContextFeatures = (body.elements || []).filter((item) => item.center);
      roadFeatures = heatContextFeatures.filter((item) => item.tags?.highway || item.tags?.['area:highway'] || item.tags?.landuse === 'grass');
      roadsNote = `OpenStreetMap features queried within about 350 m of ${roadZones.length} hot or open-land cells. This is a map-data search radius, not a verified planting setback.`;
      break;
    }
    if (!roadFeatures.length && lastStatus) roadsNote = `Road map lookup returned ${lastStatus} or no matching mapped road segments. No roadside location is confirmed in this result.`;
    else if (!roadFeatures.length && lastFailure) roadsNote = `Road map providers could not be reached (${lastFailure}). No roadside location is confirmed in this result; open-land candidates are independent of the road lookup.`;
  } catch { roadsNote = 'Road map providers could not be reached. No roadside location is confirmed in this result; open-land candidates are independent of the road lookup.'; }
  const uniqueRoads = [...new Map(roadFeatures.map((road) => [road.id, road])).values()];
  const compactRoads = uniqueRoads.slice(0, 100).map((road) => ({ name: road.tags?.name || road.tags?.ref || 'Unnamed mapped feature', highway: road.tags?.highway, areaHighway: road.tags?.['area:highway'], landuse: road.tags?.landuse, access: road.tags?.access, lanes: road.tags?.lanes, center: road.center }));
  const usableZones = zones.filter((zone: { lstCelsius?: number; ndvi?: number }) => Number.isFinite(zone.lstCelsius) && Number.isFinite(zone.ndvi));
  let ndviSlopeCelsius: number | undefined;
  if (usableZones.length >= 8) {
    const meanNdvi = usableZones.reduce((sum: number, zone: { ndvi: number }) => sum + zone.ndvi, 0) / usableZones.length;
    const meanLst = usableZones.reduce((sum: number, zone: { lstCelsius: number }) => sum + zone.lstCelsius, 0) / usableZones.length;
    const variance = usableZones.reduce((sum: number, zone: { ndvi: number }) => sum + (zone.ndvi - meanNdvi) ** 2, 0);
    if (variance > 0.0001) ndviSlopeCelsius = usableZones.reduce((sum: number, zone: { ndvi: number; lstCelsius: number }) => sum + (zone.ndvi - meanNdvi) * (zone.lstCelsius - meanLst), 0) / variance;
  }
  const coolingRange: [number, number] | undefined = ndviSlopeCelsius !== undefined && ndviSlopeCelsius < 0
    ? [Math.abs(ndviSlopeCelsius * 0.1), Math.abs(ndviSlopeCelsius * 0.2)] : undefined;
  const siteCandidates = zones
    .filter((zone: { highHeat?: boolean; openLandPct?: number; plantationCandidate?: boolean }) => zone.plantationCandidate || (zone.highHeat && Number(zone.openLandPct) >= 15))
    .sort((a: { plantationCandidate?: boolean; openLandPct?: number; lstCelsius?: number }, b: { plantationCandidate?: boolean; openLandPct?: number; lstCelsius?: number }) => Number(b.plantationCandidate) - Number(a.plantationCandidate) || Number(b.openLandPct || 0) - Number(a.openLandPct || 0) || Number(b.lstCelsius || 0) - Number(a.lstCelsius || 0))
    .slice(0, 24)
    .map((zone: { lat: number; lon: number; lstCelsius?: number; ndvi?: number; ndbi?: number; openLandPct?: number; builtPixels?: number; treePixels?: number; coverPixels?: number; plantationCandidate?: boolean }, index: number) => {
      const distanceMeters = (point?: { lat: number; lon: number }) => point ? Math.hypot((point.lat - zone.lat) * 111320, (point.lon - zone.lon) * 111320 * Math.cos(zone.lat * Math.PI / 180)) : Infinity;
      const nearbyRoad = compactRoads.find((road) => distanceMeters(road.center) <= 350);
      const nearbyIndustry = heatContextFeatures.find((item) => /industrial|factory|warehouse/i.test([item.tags?.landuse, item.tags?.building, item.tags?.industrial].join(' ')) && distanceMeters(item.center) <= 350);
      return {
      kind: 'open-land' as const, name: `Open-land candidate ${index + 1}`, lat: zone.lat, lon: zone.lon, lstCelsius: zone.lstCelsius, ndvi: zone.ndvi, openLandPct: zone.openLandPct,
      coolingRangeCelsius: coolingRange, reason: [
        zone.plantationCandidate ? 'This cell overlaps high surface heat and low vegetation.' : 'This cell is hot and has mapped grass or bare cover.',
        zone.coverPixels && Number(zone.builtPixels) / zone.coverPixels >= 0.25 ? 'Built-up cover is substantial, so roofs and paving may store daytime heat.' : undefined,
        zone.ndbi !== undefined && zone.ndbi > 0.1 ? 'Elevated NDBI is another built-surface heat signal.' : undefined,
        zone.ndvi !== undefined && zone.ndvi < 0.2 ? 'Sparse green cover means limited shade and evaporative cooling.' : undefined,
        nearbyRoad ? `Mapped ${nearbyRoad.highway || 'road'} feature${nearbyRoad.name ? ` “${nearbyRoad.name}”` : ''} is within about 350 m; traffic heat is possible but traffic was not measured.` : undefined,
        nearbyIndustry ? 'A mapped industrial or warehouse feature is within about 350 m; proximity alone does not establish it caused the heat.' : undefined,
        'The map cannot verify ownership, soil condition, or plantability; inspect on site.',
      ].filter(Boolean).join(' ')
    };
    });
  const roadSites = compactRoads.filter((road) => road.center && road.highway !== 'motorway' && road.highway !== 'motorway_link')
    .sort((a, b) => Number(b.areaHighway === 'median' || b.access === 'median' || Number.parseInt(b.lanes || '', 10) >= 4) - Number(a.areaHighway === 'median' || a.access === 'median' || Number.parseInt(a.lanes || '', 10) >= 4)
      || Number(['trunk', 'primary', 'secondary'].includes(b.highway || '')) - Number(['trunk', 'primary', 'secondary'].includes(a.highway || '')))
    .slice(0, 24).map((road) => {
      const medianEvidence = road.areaHighway === 'median' || road.access === 'median' || Number.parseInt(road.lanes || '', 10) >= 4;
      return { kind: medianEvidence ? 'median-candidate' as const : 'roadside' as const, name: road.name, lat: road.center!.lat, lon: road.center!.lon, roadType: road.highway || road.areaHighway || road.landuse || 'mapped road', coolingRangeCelsius: coolingRange, reason: medianEvidence ? 'Mapped divided road or median-tag candidate. The imagery and road tags cannot confirm safe planting width; verify the physical median, barriers, sightlines, utilities, and road-authority approval.' : 'Mapped road corridor; a verge is not confirmed. Check ownership, right-of-way, sightlines, utilities, pedestrian clearance, drainage, and road-authority approval.' };
    });
  const sites = [...siteCandidates, ...roadSites];
  const meanBuiltPct = zones.reduce((sum: number, zone: { builtPixels?: number; coverPixels?: number }) => sum + (zone.coverPixels ? Number(zone.builtPixels || 0) / zone.coverPixels * 100 : 0), 0) / Math.max(1, zones.length);
  const meanNdvi = usableZones.length ? usableZones.reduce((sum: number, zone: { ndvi: number }) => sum + zone.ndvi, 0) / usableZones.length : undefined;
  const industryCount = heatContextFeatures.filter((item) => /industrial|factory|warehouse/i.test([item.tags?.landuse, item.tags?.building, item.tags?.industrial].join(' '))).length;
  const roadCount = compactRoads.filter((item) => item.highway).length;
  const heatDrivers = [
    ...(meanBuiltPct >= 20 ? [`Built-up surfaces occupy about ${meanBuiltPct.toFixed(0)}% of the analysed cells; roofs, asphalt, and concrete can absorb and retain daytime heat.`] : []),
    ...(meanNdvi !== undefined && meanNdvi < 0.25 ? [`Mean NDVI is ${meanNdvi.toFixed(2)}, indicating sparse green cover in the sampled cells; limited shade and evapotranspiration can raise surface heat.`] : []),
    ...(industryCount ? [`OpenStreetMap returned ${industryCount} nearby industrial, factory, or warehouse polygons. These are proximity clues only; the data cannot prove they cause the measured heat.`] : []),
    ...(roadCount ? [`${roadCount} mapped road features fall near the sampled cells; paved corridors and traffic may contribute locally, but traffic volume and emissions were not measured.`] : []),
  ];
  if (!heatDrivers.length) heatDrivers.push('Satellite heat and vegetation data identify the hot cells, but available layers do not establish a specific cause such as factories or traffic. Review surface cover and local activity on site.');
  const coolingMeasures = [
    ...(meanBuiltPct >= 20 ? ['Use high-reflectance cool roofs and shaded roofs on large buildings.'] : []),
    ...(roadCount ? ['Add shade at bus stops and pedestrian routes; consider permeable, high-albedo footpaths where drainage and access allow.'] : []),
    'Protect existing mature trees and add connected shade around schools, clinics, markets, and transit stops.',
    'Use permeable surfaces, rain gardens, and protected tree pits to capture stormwater for establishment irrigation.',
    'Reduce waste heat through efficient cooling systems and avoid exhaust discharge into enclosed pedestrian spaces.',
  ];
  const coolingScenario = { available: Boolean(coolingRange), sampleCount: usableZones.length, ndviSlopeCelsius, note: coolingRange ? `Local cross-cell association from ${usableZones.length} paired heat/NDVI cells; scenario assumes NDVI rises by 0.10–0.20 after canopy establishment. It is an indicative association, not a causal or validated forecast.` : `A local planting-temperature scenario is unavailable: ${usableZones.length} paired heat/NDVI cells or a cooling association were not sufficient.` };
  let waterAvailability: { recentRainfallMm?: number; recentSoilMoisture?: number; source: string } = { source: 'Recent water availability API data unavailable; use local rainfall, soil moisture, and irrigation checks.' };
  let climateProfile: { period: string; meanAnnualRainfallMm?: number; meanDailyHighCelsius?: number; meanDailyLowCelsius?: number; daysAbove35CPerYear?: number; monthlyRainfallMm?: number[]; source: string } = { period: 'Climate normals unavailable', source: 'Open-Meteo historical archive was unavailable; do not infer long-term climate from recent rainfall alone.' };
  const requestedCoordinates = Array.isArray(req.body?.coordinates) && req.body.coordinates.length === 2 ? req.body.coordinates.map(Number) : undefined;
  if (requestedCoordinates?.every(Number.isFinite) && Math.abs(requestedCoordinates[0]) <= 90 && Math.abs(requestedCoordinates[1]) <= 180) {
    try {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({ latitude: String(requestedCoordinates[0]), longitude: String(requestedCoordinates[1]), daily: 'precipitation_sum', hourly: 'soil_moisture_0_to_7cm', past_days: '7', forecast_days: '1', timezone: 'UTC' }).toString();
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (response.ok) {
        const data = await response.json() as { daily?: { precipitation_sum?: Array<number | null> }; hourly?: { soil_moisture_0_to_7cm?: Array<number | null> } };
        const rain = (data.daily?.precipitation_sum || []).slice(0, 7).filter((value): value is number => Number.isFinite(value)).reduce((sum, value) => sum + value, 0);
        const moisture = (data.hourly?.soil_moisture_0_to_7cm || []).filter((value): value is number => Number.isFinite(value)).at(-1);
        waterAvailability = { recentRainfallMm: rain, recentSoilMoisture: moisture, source: 'Open-Meteo recent precipitation and modelled 0–7 cm soil moisture; neither verifies irrigation or groundwater access.' };
      }
    } catch { /* The recommendations still work with the other live data. */ }
    try {
      const endYear = new Date().getUTCFullYear() - 1;
      const startYear = endYear - 4;
      const url = new URL('https://archive-api.open-meteo.com/v1/archive');
      url.search = new URLSearchParams({ latitude: String(requestedCoordinates[0]), longitude: String(requestedCoordinates[1]), start_date: `${startYear}-01-01`, end_date: `${endYear}-12-31`, daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum', timezone: 'UTC' }).toString();
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (response.ok) {
        const data = await response.json() as { daily?: { time?: string[]; temperature_2m_max?: Array<number | null>; temperature_2m_min?: Array<number | null>; precipitation_sum?: Array<number | null> } };
        const daily = data.daily;
        const highs = daily?.temperature_2m_max || [], lows = daily?.temperature_2m_min || [], rain = daily?.precipitation_sum || [], dates = daily?.time || [];
        const mean = (values: Array<number | null>) => { const valid = values.filter((value): value is number => Number.isFinite(value)); return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : undefined; };
        const annualRain = new Map<number, number>(); const monthRain = Array.from({ length: 12 }, () => ({ sum: 0, count: 0 }));
        rain.forEach((value, index) => { if (!Number.isFinite(value)) return; const date = dates[index] || ''; const year = Number(date.slice(0, 4)); const month = Number(date.slice(5, 7)) - 1; annualRain.set(year, (annualRain.get(year) || 0) + Number(value)); if (month >= 0 && month < 12) { monthRain[month].sum += Number(value); monthRain[month].count++; } });
        const annualValues = [...annualRain.values()];
        climateProfile = { period: `${startYear}–${endYear}`, meanAnnualRainfallMm: annualValues.length ? annualValues.reduce((sum, value) => sum + value, 0) / annualValues.length : undefined, meanDailyHighCelsius: mean(highs), meanDailyLowCelsius: mean(lows), daysAbove35CPerYear: highs.length ? highs.filter((value): value is number => value !== null && Number.isFinite(value) && value > 35).length / Math.max(1, endYear - startYear + 1) : undefined, monthlyRainfallMm: monthRain.map((month) => month.count ? month.sum / Math.max(1, endYear - startYear + 1) : 0), source: 'Open-Meteo Archive API daily observations at the selected coordinates; five completed calendar years, monthly values are mean monthly totals.' };
      }
    } catch { /* Recent water data and satellite context remain available. */ }
  }
  const context = {
    location: String(req.body?.location || 'Selected city').slice(0, 180),
    heatSource: req.body?.heatSource,
    vegetationSource: req.body?.vegetationSource,
    landCoverSource: req.body?.landCoverSource,
    thresholds: req.body?.thresholds,
    zones: zones.map((zone: Record<string, unknown>) => ({ lat: zone.lat, lon: zone.lon, surfaceTemperatureC: zone.lstCelsius, ndvi: zone.ndvi, openGrassOrBarePct: zone.openLandPct, builtUpPixels: zone.builtPixels, plantationCandidate: zone.plantationCandidate })),
    mappedRoads: compactRoads.slice(0, 24),
    nearbyIndustryFeatureCount: industryCount,
    heatDrivers,
    roadSearchNote: roadsNote,
    localPlantingCoolingScenario: coolingScenario,
    waterAvailability,
    climateProfile,
    suggestedLocations: sites.map((site: { kind: string; name: string; lat: number; lon: number; lstCelsius?: number; ndvi?: number; openLandPct?: number; roadType?: string; reason: string }) => ({ ...site, coolingRangeCelsius: coolingRange })),
  };
  try {
    const systemPrompt = 'You are NetraAI, a concise location-aware planting advisor. Give exactly three ranked tree or large-shrub suggestions with common and scientific names. Use the supplied coordinates, five-year climate, recent rainfall/moisture, satellite heat/NDVI and open-ground data. For each species give a short heat/water fit and one size/root caution. Prefer species native to the nearest ecological region; mark uncertain native status for local verification. Never omit species names or answer only “ask a nursery”. Recent rain is not irrigation access; shallow soil moisture is not groundwater. Briefly explain the measured/map-supported reasons hot zones may be hot (built roofs/pavement, sparse canopy, nearby roads, mapped industrial areas) and say clearly that associations/proximity are not proof that cars or factories caused the heat. Add up to four open-ground candidate coordinates from the supplied list. Do not write a roadside section. Do not claim land ownership, safety, plantability or cooling effects are proven. LST is daytime surface temperature, not air temperature. Any tree-cooling value is an uncertain NDVI association, not a causal forecast. Keep the complete answer under 170 words.';
    const compactContext = {
      location: context.location,
      climateProfile,
      waterAvailability,
      heatAndVegetation: { heatSource: context.heatSource, vegetationSource: context.vegetationSource, landCoverSource: context.landCoverSource, thresholds: context.thresholds },
      hottestCells: (context.zones as Array<Record<string, unknown>>).slice(0, 10),
      heatDrivers,
      openGroundCandidates: sites.filter((site) => site.kind === 'open-land').slice(0, 8),
    };
    const completionMessages = (payload: unknown) => [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Return the three species and brief site guidance using only this live JSON:\n${JSON.stringify(payload)}` },
    ];
    type PlantCompletion = { choices?: Array<{ finish_reason?: string; message?: { content?: string | Array<{ type?: string; text?: string }>; refusal?: string } }>; error?: { message?: string; code?: number } };
    let body: PlantCompletion | undefined;
    let answer: string | undefined;
    let finishReason = '';
    for (let attempt = 0; attempt < 2 && !answer; attempt++) {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'X-Title': 'NetraAI Heat Map Planting Suggestions' },
        body: JSON.stringify({ model: process.env.OPENROUTER_MODEL || 'openrouter/auto', temperature: attempt ? 0.1 : 0.2, max_tokens: attempt ? 3000 : 2400, reasoning_effort: 'low', provider: { allow_fallbacks: true }, messages: completionMessages(attempt ? compactContext : { ...context, zones: (context.zones as unknown[]).slice(0, 12), mappedRoads: undefined, suggestedLocations: sites.filter((site) => site.kind === 'open-land').slice(0, 8) }) }),
        signal: AbortSignal.timeout(45000),
      });
      if (!response.ok) return res.status(502).json({ error: `OpenRouter returned ${response.status}.`, solution: response.status === 401 || response.status === 402 ? 'Check that OPENROUTER_API_KEY is valid and has available credits.' : 'Check the selected model or retry in a minute.' });
      body = await response.json() as PlantCompletion;
      const message = body.choices?.[0]?.message;
      const content = typeof message?.content === 'string' ? message.content : Array.isArray(message?.content) ? message.content.map((part) => part.text || '').join('\n').trim() : message?.refusal;
      answer = content?.trim() || undefined;
      finishReason = body.choices?.[0]?.finish_reason || '';
      if (!answer && finishReason !== 'length') break;
    }
    if (!answer) return res.status(502).json({ error: body?.error?.message || `OpenRouter did not return text${finishReason ? ` (finish: ${finishReason})` : ''}.`, solution: finishReason === 'length' ? 'The response was truncated twice. Reduce the climate/map area or try again shortly.' : 'Retry once or choose a text chat model in OPENROUTER_MODEL.' });
    const displayAnswer = compactRoads.length ? answer : answer.replace(/(?:^|\n)\s*(?:\*\*|#{1,3})\s*Roadside options\s*(?:\*\*)?[\s\S]*?(?=\n\s*(?:\*\*|#{1,3})\s*(?:Checks|Species shortlist|Hot\/open sites)\b|$)/i, '').trim();
    res.json({ answer: displayAnswer, roadFeatureCount: compactRoads.length, roadFeatures: compactRoads.slice(0, 40), sites, coolingScenario, roadsNote, heatDrivers, coolingMeasures, source: 'OpenRouter using NetraAI Landsat/Sentinel-2/ESA WorldCover analysis and OpenStreetMap road features' });
  } catch (error) { fail(res, error); }
});

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Completion photo must be 6 MB or smaller.' : 'Upload one supported completion photo.' });
  console.error('Unhandled API request error:', error instanceof Error ? error.message : 'Unknown failure');
  return res.status(500).json({ error: 'The API could not complete this request. Check server logs and try again.' });
});

const currentModulePath = fileURLToPath(import.meta.url);
const invokedScriptPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedScriptPath === currentModulePath) app.listen(port, () => console.log(`NetraAI API listening on ${port}`));

export default app;

