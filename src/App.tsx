import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Activity, AlertCircle, ArrowRight, Check, ChevronDown, CircleAlert, Crosshair, Layers3, LocateFixed, MapPin, RefreshCw, Search, ShieldCheck, Satellite, Trees, Wind, Upload, MessageCircle, Send, X, Flame } from 'lucide-react';
import { CircleMarker, GeoJSON, MapContainer, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import type { FeatureCollection } from 'geojson';

type Location = { name: string; region?: string; label: string; lat: number; lon: number; bbox: [number, number, number, number]; zoom: number };
type Layer = 'lst' | 'ndvi' | 'ndbi' | 'truecolor';
type Imagery = { tiles: string; collection: string; itemId: string; acquiredAt: string; cloudCoverPct: number; legend: { title: string; min: number; max: number; unit: string }; attribution: string; note?: string };
type WardResponse = { geojson?: FeatureCollection; wardCount: number; verifiedOfficial: boolean; source: string; reason?: string; solution?: string; unavailable?: boolean };
type Place = { id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> };
type Observation = { year: number; date: string; lstCelsius: number; cloudCoverPct: number };
type HeatGreenAnalysis = { available: boolean; reason?: string; solution?: string; prioritySignal?: boolean; heatAnomaly?: boolean; vegetationDeficit?: boolean; current?: { year: number; lstCelsius: number; ndvi: number; lstDate: string; ndviDate: string }; historicalHeatP75Celsius?: number; historicalNdviMedian?: number; recommendation?: string; pairedYears?: number };
type Prediction = { available: boolean; reason?: string; solution?: string; model?: string; source: string; observations: Observation[]; vegetation?: Array<{ year: number; date: string; ndvi: number; cloudCoverPct: number }>; heatGreenAnalysis?: HeatGreenAnalysis; predictions?: Array<{ yearsAhead: number; year: number; lstCelsius: number; trendRangeCelsius: [number, number] }>; slopeCelsiusPerYear?: number; meanAbsoluteResidualCelsius?: number; caveat?: string };
type GeocodeResponse = { results: Location[]; reason?: string };
type ApiErrorBody = { error?: string; reason?: string; solution?: string };
type HeatCell = { geometry: GeoJSON.Polygon; properties: { lstCelsius?: number; ndvi?: number; ndbi?: number; heatIntensity?: number; lstPixelCount: number; ndviPixelCount: number; ndbiPixelCount?: number; openLandPct?: number; openLandPixels?: number; builtPixels?: number; waterPixels?: number; treePixels?: number; coverPixels?: number; landCoverAvailable?: boolean; highHeat: boolean; lowVegetation: boolean; prioritySignal: boolean; plantationCandidate?: boolean } };
type HeatResult = { available: boolean; geojson?: FeatureCollection; pixelCounts: { lst: number; ndvi: number }; meanLstCelsius?: number; meanNdvi?: number; highHeatCellCount?: number; priorityCellCount?: number; openPlantingCellCount?: number; landCoverSource?: string; landCoverNote?: string; recommendation?: string; reason?: string; solution?: string; resolutionNote?: string; landsat?: { acquiredAt?: string }; sentinel2?: { acquiredAt?: string } };
type PlantationSuggestions = { answer: string; roadFeatureCount: number; roadFeatures: Array<{ name: string; highway?: string; areaHighway?: string; landuse?: string; access?: string; lanes?: string; center?: { lat: number; lon: number } }>; roadsNote: string; source: string };
type PlaceOptions = { countries: string[]; states: string[]; cities: string[] };
type PredictionSeries = { available: boolean; unit: string; past: number; future: number; observations: Array<{ date: string; lstCelsius: number }>; forecasts: Array<{ date: string; lstCelsius: number }>; reason?: string; solution?: string; source?: string; caveat?: string };
type LandEnvironment = { elevation?: { metres?: number; source?: string }; fertility?: { status: string; classification: string }; soil?: { available: boolean; note?: string; values?: Record<string, { value: number; unit: string } | undefined> }; soilError?: string; weather?: { available: boolean; period: string; meanDailyHighCelsius?: number; meanDailyLowCelsius?: number; daysAbove35C?: number; daysBelow5C?: number; precipitationTotalMm?: number; recentSoilMoistureM3M3?: number; moistureStatus?: string; recentSoilTemperatureCelsius?: number; note: string }; weatherError?: string; waterTable?: { status: string; note: string; value?: number; unit?: string; date?: string; distanceKm?: number; source?: string } };
type LandAnalysisResult = { name: string; width: number; height: number; validPixels: number; vegetationPixels: number; waterPixels: number; builtPixels: number; barePixels: number; preview?: string; coordinates: string; satellite?: { lst?: number; lstDate?: string; ndvi?: number; ndviDate?: string }; satelliteError?: string; environment?: LandEnvironment; environmentError?: string; note: string };
type PixelClass = 'vegetation' | 'water' | 'built' | 'bare' | 'other';
function classifyPixel(r: number, g: number, b: number): PixelClass {
  const high = Math.max(r, g, b), low = Math.min(r, g, b), spread = high - low;
  if (g > r * 1.12 && g > b * 0.92 && g > 45) return 'vegetation';
  if (b > r * 1.13 && b > g * 1.04 && high < 210) return 'water';
  if (spread < 28 && high > 70) return 'built';
  if (r > g * 1.07 && g >= b * 0.78 && high > 55) return 'bare';
  return 'other';
}

function heatRedShade(intensity = 0) {
  const t = Math.max(0, Math.min(1, intensity));
  const start = [254, 202, 202], end = [153, 27, 27];
  return `rgb(${start.map((v, i) => Math.round(v + (end[i] - v) * t)).join(',')})`;
}

const layerMeta: Record<Layer, { label: string; description: string; color: string }> = {
  lst: { label: 'Surface temperature', description: 'Landsat LST · daytime', color: '#e35f37' },
  ndvi: { label: 'Vegetation', description: 'Sentinel-2 NDVI', color: '#26916a' },
  ndbi: { label: 'Built-up', description: 'Sentinel-2 NDBI', color: '#d58a24' },
  truecolor: { label: 'True color', description: 'Sentinel-2 imagery', color: '#2584b5' },
};

function FitLocation({ location }: { location: Location }) {
  const map = useMap();
  useEffect(() => { map.setView([location.lat, location.lon], location.zoom); }, [location, map]);
  return null;
}

function MapPinPicker({ onPick }: { onPick: (lat: number, lon: number) => void }) {
  useMapEvents({ click: (event) => onPick(event.latlng.lat, event.latlng.lng) });
  return null;
}

function boxAround(lon: number, lat: number): [number, number, number, number] {
  const radius = 0.12; const dx = Math.min(2, radius / Math.max(0.15, Math.cos(lat * Math.PI / 180)));
  return [Math.max(-180, lon - dx), Math.max(-90, lat - radius), Math.min(180, lon + dx), Math.min(90, lat + radius)];
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(url, init); }
  catch { throw new Error('Cannot reach the NetraAI API server. Start both app services with “npm run dev” and reload this page.'); }
  let body: ApiErrorBody & T;
  try { body = await response.json() as ApiErrorBody & T; }
  catch { throw new Error('The API server returned an unreadable response. Restart with “npm run dev” and check the server terminal for errors.'); }
  if (!response.ok) throw new Error(decodeEntities([body.error || body.reason, body.solution].filter(Boolean).join(' ' )) || `Request failed (${response.status})`);
  return body;
}

function decodeEntities(value: string) { const area = document.createElement('textarea'); area.innerHTML = value; return area.value; }

function PredictionChart({ observations, forecasts }: { observations: Observation[]; forecasts: NonNullable<Prediction['predictions']> }) {
  const all = [...observations.map((row) => ({ x: row.year, y: row.lstCelsius })), ...forecasts.map((row) => ({ x: row.year, y: row.lstCelsius }))];
  const minX = Math.min(...all.map((point) => point.x)); const maxX = Math.max(...all.map((point) => point.x));
  const minY = Math.floor(Math.min(...all.map((point) => point.y)) - 1); const maxY = Math.ceil(Math.max(...all.map((point) => point.y)) + 1);
  const x = (value: number) => 36 + (value - minX) / Math.max(1, maxX - minX) * 500;
  const y = (value: number) => 186 - (value - minY) / Math.max(1, maxY - minY) * 150;
  const path = observations.map((point, index) => `${index ? 'L' : 'M'}${x(point.year)},${y(point.lstCelsius)}`).join(' ');
  const forecastPath = [{ x: observations.at(-1)!.year, y: observations.at(-1)!.lstCelsius }, ...forecasts.map((point) => ({ x: point.year, y: point.lstCelsius }))].map((point, index) => `${index ? 'L' : 'M'}${x(point.x)},${y(point.y)}`).join(' ');
  return <svg className="prediction-chart" viewBox="0 0 560 220" role="img" aria-label="Observed land surface temperature and linear trend forecast">
    {[0, 1, 2, 3].map((row) => { const value = minY + (maxY - minY) * (3 - row) / 3; return <g key={row}><line x1="36" x2="536" y1={y(value)} y2={y(value)} className="chart-grid" /><text x="3" y={y(value) + 4} className="chart-label">{value.toFixed(0)}°</text></g>; })}
    <path d={path} className="observed-line" /><path d={forecastPath} className="forecast-line" />
    {observations.map((point) => <circle key={point.year} cx={x(point.year)} cy={y(point.lstCelsius)} r="4.5" className="observed-point"><title>{point.year}: {point.lstCelsius.toFixed(1)} °C</title></circle>)}
    {forecasts.map((point) => <circle key={point.year} cx={x(point.year)} cy={y(point.lstCelsius)} r="4.5" className="forecast-point"><title>{point.year} trend estimate: {point.lstCelsius.toFixed(1)} °C</title></circle>)}
    {all.filter((point) => point.x === minX || point.x === maxX).map((point) => <text key={point.x} x={x(point.x)} y="210" textAnchor="middle" className="chart-label">{point.x}</text>)}
  </svg>;
}

function IntervalChart({ observations, forecasts }: { observations: PredictionSeries['observations']; forecasts: PredictionSeries['forecasts'] }) {
  const all = [...observations.map((p) => ({ x: new Date(p.date).getTime(), y: p.lstCelsius })), ...forecasts.map((p) => ({ x: new Date(p.date).getTime(), y: p.lstCelsius }))];
  if (all.length < 2) return <div className="chart-notice">Not enough valid samples to draw this interval.</div>;
  const minX = Math.min(...all.map(p => p.x)), maxX = Math.max(...all.map(p => p.x)); const minY = Math.floor(Math.min(...all.map(p => p.y)) - 1), maxY = Math.ceil(Math.max(...all.map(p => p.y)) + 1);
  const x = (value: number) => 36 + (value - minX) / Math.max(1, maxX - minX) * 500; const y = (value: number) => 186 - (value - minY) / Math.max(1, maxY - minY) * 150;
  const obsPath = observations.map((p, i) => `${i ? 'L' : 'M'}${x(new Date(p.date).getTime())},${y(p.lstCelsius)}`).join(' ');
  const forecastPath = [{ date: observations.at(-1)?.date || forecasts[0]?.date, lstCelsius: observations.at(-1)?.lstCelsius ?? forecasts[0]?.lstCelsius }, ...forecasts].map((p, i) => `${i ? 'L' : 'M'}${x(new Date(p.date).getTime())},${y(p.lstCelsius)}`).join(' ');
  return <svg className="prediction-chart" viewBox="0 0 560 220" role="img" aria-label="Observed satellite temperatures and trend projections">{[0,1,2,3].map((r)=>{const v=minY+(maxY-minY)*(3-r)/3;return <g key={r}><line x1="36" x2="536" y1={y(v)} y2={y(v)} className="chart-grid"/><text x="3" y={y(v)+4} className="chart-label">{v.toFixed(0)}°</text></g>;})}<path d={obsPath} className="observed-line"/><path d={forecastPath} className="forecast-line"/>{observations.map((p,i)=><circle key={`${p.date}-${i}`} cx={x(new Date(p.date).getTime())} cy={y(p.lstCelsius)} r="3.5" className="observed-point"><title>{new Date(p.date).toLocaleDateString()}: {p.lstCelsius.toFixed(1)} °C</title></circle>)}{forecasts.map((p,i)=><circle key={i} cx={x(new Date(p.date).getTime())} cy={y(p.lstCelsius)} r="4" className="forecast-point"><title>{new Date(p.date).toLocaleDateString()} trend estimate: {p.lstCelsius.toFixed(1)} °C</title></circle>)}<text x="36" y="210" className="chart-label">{new Date(minX).toLocaleDateString()}</text><text x="536" y="210" textAnchor="end" className="chart-label">{new Date(maxX).toLocaleDateString()}</text></svg>;
}

function LandAnalysisView({ lat, lon, onLat, onLon, onUseMapLocation, onUpload, busy, error, result }: {
  lat: string; lon: string; onLat: (v: string) => void; onLon: (v: string) => void; onUseMapLocation: () => void;
  onUpload: (file?: File) => void; busy: boolean; error: string; result?: LandAnalysisResult;
}) {
  const pct = (count: number) => result?.validPixels ? `${(count * 100 / result.validPixels).toFixed(1)}%` : '—';
  return <div className="prediction-page land-page"><div className="prediction-title"><div className="eyebrow">IMAGE + COORDINATE ANALYSIS</div><h1>Land analyser</h1><p>Upload a high-resolution JPG, PNG, or WebP and analyze its visible pixels. Satellite measurements are fetched for the coordinates.</p></div>
    <div className="land-coordinate-row"><label>Latitude<input type="number" step="any" min="-90" max="90" value={lat} onChange={(e) => onLat(e.target.value)} placeholder="e.g. 12.9716" /></label><label>Longitude<input type="number" step="any" min="-180" max="180" value={lon} onChange={(e) => onLon(e.target.value)} placeholder="e.g. 77.5946" /></label><button type="button" className="secondary-action" onClick={onUseMapLocation}>Use selected map location</button></div>
    <label className="upload-zone"><Upload size={24} /><strong>{busy ? 'Scanning every image pixel and fetching coordinate data…' : 'Choose a high-resolution land image'}</strong><span>JPG, PNG, WebP · max 20 million pixels · image stays in your browser</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => onUpload(e.target.files?.[0])} /></label>
    {error && <div className="unavailable-card"><CircleAlert size={18} /><p>{error}</p></div>}
    {result && <div className="land-results"><div className="chart-head"><div><h2>{result.name}</h2><p>{result.width.toLocaleString()} × {result.height.toLocaleString()} pixels · Coordinates {result.coordinates}</p></div><span className="live-tag">PIXEL SCAN</span></div>{result.preview && <img className="land-preview" src={result.preview} alt="Pixel category preview of uploaded land image" />}
      <div className="forecast-metrics"><article><span>VALID PIXELS</span><strong>{result.validPixels.toLocaleString()}</strong><p>Every non-transparent pixel scanned</p></article><article><span>VEGETATION-LIKE COLOR</span><strong>{pct(result.vegetationPixels)}</strong><p>{result.vegetationPixels.toLocaleString()} green-dominant pixels</p></article><article><span>BUILT-LIKE COLOR</span><strong>{pct(result.builtPixels)}</strong><p>{result.builtPixels.toLocaleString()} low-saturation pixels</p></article></div>
      <div className="land-pixel-breakdown"><span><i className="pixel-key vegetation" />Vegetation-like color <strong>{pct(result.vegetationPixels)}</strong></span><span><i className="pixel-key water" />Water-like color <strong>{pct(result.waterPixels)}</strong></span><span><i className="pixel-key built" />Built-like color <strong>{pct(result.builtPixels)}</strong></span><span><i className="pixel-key bare" />Bare-land-like color <strong>{pct(result.barePixels)}</strong></span><span><i className="pixel-key other" />Other <strong>{pct(result.validPixels-result.vegetationPixels-result.waterPixels-result.builtPixels-result.barePixels)}</strong></span></div>
      <div className="satellite-context"><div className="eyebrow">SATELLITE OBSERVATIONS FOR THESE COORDINATES</div>{result.satellite?.lst !== undefined && <span>Land-surface temperature <strong>{result.satellite.lst.toFixed(1)} °C</strong><small>{result.satellite.lstDate ? new Date(result.satellite.lstDate).toLocaleDateString() : 'Landsat observation'}</small></span>}{result.satellite?.ndvi !== undefined && <span>Satellite NDVI <strong>{result.satellite.ndvi.toFixed(3)}</strong><small>{result.satellite.ndviDate ? new Date(result.satellite.ndviDate).toLocaleDateString() : 'Sentinel-2 observation'}</small></span>}{result.satelliteError && <p className="inline-error">{result.satelliteError}</p>}{!result.satelliteError && result.satellite?.lst === undefined && result.satellite?.ndvi === undefined && <p className="small-help">No satellite values were returned at these coordinates.</p>}</div>
      {result.environment && <section className="environment-grid"><h2>Land and climate conditions</h2><p className="small-help">Coordinate-based modeled data for {result.coordinates}; these grid values may cover several kilometres.</p><article><strong>Ground elevation</strong><p>{result.environment.elevation?.metres !== undefined ? `${result.environment.elevation.metres.toFixed(1)} m above sea level` : 'Elevation unavailable'}</p><small>{result.environment.elevation?.source || 'Copernicus DEM terrain model'}</small></article><article><strong>Soil fertility indicators</strong><p>{result.environment.fertility?.status}</p><small>{result.environment.fertility?.classification}</small>{result.environment.soil?.available && <div className="soil-facts">{(['phh2o','soc','nitrogen','clay','sand'] as const).map((key) => <span key={key}>{key === 'phh2o' ? 'Soil pH' : key === 'soc' ? 'Organic carbon' : key === 'nitrogen' ? 'Nitrogen' : key === 'clay' ? 'Clay' : 'Sand'}<b>{result.environment?.soil?.values?.[key] ? `${result.environment.soil.values[key]!.value} ${result.environment.soil.values[key]!.unit}` : 'No value'}</b></span>)}</div>}{result.environment.soil?.note && <small>{result.environment.soil.note}</small>}{result.environment.soilError && <small>{result.environment.soilError}</small>}</article><article><strong>Temperature and rainfall · 30 days</strong><p>Daily high average: {result.environment.weather?.meanDailyHighCelsius?.toFixed(1) ?? '—'} °C · daily low average: {result.environment.weather?.meanDailyLowCelsius?.toFixed(1) ?? '—'} °C</p><small>{result.environment.weather?.daysAbove35C ?? '—'} days ≥35 °C (general heat-stress flag) · {result.environment.weather?.daysBelow5C ?? '—'} days ≤5 °C (cold-stress flag)</small><small>Rain: {result.environment.weather?.precipitationTotalMm?.toFixed(1) ?? '—'} mm</small><small>{result.environment.weather?.period}</small>{result.environment.weatherError && <small>{result.environment.weatherError}</small>}</article><article><strong>Water availability signal</strong><p>Topsoil moisture (0–7 cm): {result.environment.weather?.recentSoilMoistureM3M3?.toFixed(3) ?? '—'} m³/m³</p><small>{result.environment.weather?.moistureStatus || 'No recent modeled moisture value'}</small><small>Groundwater: {result.environment.waterTable?.status || 'Not measured'}{result.environment.waterTable?.value !== undefined ? ` · ${result.environment.waterTable.value} ${result.environment.waterTable.unit || ''} below ground` : ''}{result.environment.waterTable?.date ? ` · ${new Date(result.environment.waterTable.date).toLocaleDateString()}` : ''}{result.environment.waterTable?.distanceKm !== undefined ? ` · ${result.environment.waterTable.distanceKm} km away` : ''}. {result.environment.waterTable?.note}</small></article>{result.environment.weather?.note && <p className="environment-caveat">{result.environment.weather.note}</p>}</section>}{result.environmentError && <div className="chart-notice">Coordinate-based soil and weather data could not be fetched: {result.environmentError}</div>}
      <div className="model-disclosure"><ShieldCheck size={17} /><span><strong>How to read this analysis</strong><small>{result.note}</small><small>The uploaded image itself is not georeferenced automatically; the coordinates identify the nearby satellite and environmental samples and are assumed to match the image.</small></span></div>
    </div>}
  </div>;
}

export default function App() {
  const [location, setLocation] = useState<Location>();
  const [layer, setLayer] = useState<Layer>('ndvi');
  const [year, setYear] = useState(new Date().getUTCFullYear());
  const [view, setView] = useState<'map' | 'predictions' | 'heatmap' | 'land'>('map');
  const [imagery, setImagery] = useState<Imagery>();
  const [wards, setWards] = useState<WardResponse>();
  const [places, setPlaces] = useState<Place[]>([]);
  const [placesError, setPlacesError] = useState('');
  const [showWards, setShowWards] = useState(false);
  const [showPlaces, setShowPlaces] = useState(false);
  const [busy, setBusy] = useState(true);
  const [imageryError, setImageryError] = useState('');
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<Location[]>([]);
  const [searchError, setSearchError] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [prediction, setPrediction] = useState<Prediction>();
  const [predictionBusy, setPredictionBusy] = useState(false);
  const [predictionError, setPredictionError] = useState('');
  const [predictionSeries, setPredictionSeries] = useState<PredictionSeries>(); const [seriesBusy, setSeriesBusy] = useState(false); const [seriesError, setSeriesError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [countries, setCountries] = useState<string[]>([]); const [states, setStates] = useState<string[]>([]); const [cities, setCities] = useState<string[]>([]);
  const [countriesBusy, setCountriesBusy] = useState(true); const [statesBusy, setStatesBusy] = useState(false); const [statesError, setStatesError] = useState(''); const [citiesError, setCitiesError] = useState(''); const [apiOnline, setApiOnline] = useState<boolean | undefined>();
  const [country, setCountry] = useState(''); const [stateName, setStateName] = useState(''); const [city, setCity] = useState('');
  const [heat, setHeat] = useState<HeatResult>(); const [heatBusy, setHeatBusy] = useState(false); const [heatError, setHeatError] = useState('');
  const [plantationSuggestions, setPlantationSuggestions] = useState<PlantationSuggestions>(); const [plantationBusy, setPlantationBusy] = useState(false); const [plantationError, setPlantationError] = useState('');
  const [landLat, setLandLat] = useState(''); const [landLon, setLandLon] = useState('');
  const [landResult, setLandResult] = useState<LandAnalysisResult>(); const [landBusy, setLandBusy] = useState(false); const [landError, setLandError] = useState('');
  const [chatOpen, setChatOpen] = useState(false); const [chatInput, setChatInput] = useState(''); const [chatBusy, setChatBusy] = useState(false); const [chatMessages, setChatMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const [chartUnit, setChartUnit] = useState<'days' | 'months' | 'years'>('years'); const [pastCount, setPastCount] = useState(5); const [futureCount, setFutureCount] = useState(3);

  useEffect(() => { getJson<{status:string}>('/api/health').then(() => setApiOnline(true)).catch(() => setApiOnline(false)); getJson<Location>('/api/default-location').then(setLocation).catch((error) => setImageryError(error.message)); }, []);
  useEffect(() => { if (location) { setLandLat(location.lat.toFixed(6)); setLandLon(location.lon.toFixed(6)); } }, [location]);
  useEffect(() => { setCountriesBusy(true); getJson<{ countries: string[] }>('/api/locations/countries').then((r) => { setCountries(r.countries); setApiOnline(true); }).catch((e) => { setCountries([]); setSearchError(e.message); }).finally(() => setCountriesBusy(false)); }, []);
  useEffect(() => { if (!country) { setStates([]); setStateName(''); setStatesError(''); return; } setStatesBusy(true); setStatesError(''); getJson<{ states: string[] }>(`/api/locations/states?country=${encodeURIComponent(country)}`).then((r) => { setStates(r.states); setApiOnline(true); if (!r.states.length) setStatesError(`No states were returned for ${country}. Try typing the location in the main search instead.`); }).catch((e) => { setStates([]); setStatesError(e.message); }).finally(() => setStatesBusy(false)); }, [country]);
  useEffect(() => { if (!country || !stateName) { setCities([]); setCity(''); setCitiesError(''); return; } setCitiesError(''); getJson<{ cities: string[] }>(`/api/locations/cities?country=${encodeURIComponent(country)}&state=${encodeURIComponent(stateName)}`).then((r) => { setCities(r.cities); if (!r.cities.length) setCitiesError('No city list returned; search for the place by name instead.'); }).catch((e) => { setCities([]); setCitiesError(e.message); }); }, [country, stateName]);

  useEffect(() => { const value = query.trim(); if (!searchFocused || value.length < 3 || /^-?\d/.test(value)) { setSuggestions([]); return; } let alive = true; const timer = window.setTimeout(async () => { try { const data = await getJson<GeocodeResponse>(`/api/geocode?q=${encodeURIComponent(value)}`); if (alive && query.trim() === value) setSuggestions(data.results); } catch { /* Typed suggestions are best effort; submit still shows detailed errors. */ } }, 1150); return () => { alive = false; window.clearTimeout(timer); }; }, [query, searchFocused]);

  useEffect(() => {
    if (!location) return;
    const bbox = location.bbox.join(',');
    setBusy(true); setImageryError(''); setImagery(undefined); setWards(undefined); setPlaces([]);
    const requests: Array<Promise<unknown>> = [
      getJson<Imagery>(`/api/imagery?bbox=${encodeURIComponent(bbox)}&layer=${layer}&year=${year}`).then(setImagery).catch((error) => setImageryError(error.message)),
      getJson<WardResponse>(`/api/wards?bbox=${encodeURIComponent(bbox)}`).then(setWards).catch((error) => setWards({ wardCount: 0, verifiedOfficial: false, source: 'OpenStreetMap', unavailable: true, reason: error.message, solution: 'Try a wider location or use an official municipal boundary source.' })),
    ];
    requests.push(getJson<{ elements: Place[] }>(`/api/places?bbox=${encodeURIComponent(bbox)}`).then((result) => { setPlaces(result.elements || []); setPlacesError(''); }).catch((error) => { setPlaces([]); setPlacesError(error instanceof Error ? error.message : 'Facility source unavailable. Retry shortly.'); }));
    Promise.allSettled(requests).then(() => setBusy(false));
  }, [location, layer, year, showPlaces, refresh]);

  useEffect(() => {
    if (view !== 'predictions' || !location) return;
    setPredictionBusy(true); setPredictionError(''); setPrediction(undefined);
    getJson<Prediction>(`/api/prediction?lon=${location.lon}&lat=${location.lat}`)
      .then(setPrediction).catch((error) => setPredictionError(error.message)).finally(() => setPredictionBusy(false));
  }, [view, location, refresh]);
  useEffect(() => { if (view !== 'predictions' || !location) return; setSeriesBusy(true); setSeriesError('');
    getJson<PredictionSeries>(`/api/prediction-series?lon=${location.lon}&lat=${location.lat}&unit=${chartUnit}&past=${pastCount}&future=${futureCount}`).then(setPredictionSeries).catch((e) => setSeriesError(e instanceof Error ? e.message : 'Could not load satellite time series.')).finally(() => setSeriesBusy(false));
  }, [view, location, refresh, chartUnit, pastCount, futureCount]);
  useEffect(() => { setPastCount(chartUnit === 'days' ? 90 : chartUnit === 'months' ? 12 : 5); setFutureCount(chartUnit === 'days' ? 30 : chartUnit === 'months' ? 3 : 3); }, [chartUnit]);

  async function loadCityHeatMap(event: FormEvent) {
    event.preventDefault(); if (!country || !stateName || !city) return;
    setHeatBusy(true); setHeatError(''); setHeat(undefined); setPlantationSuggestions(undefined); setPlantationError('');
    try { const resolved = await getJson<Location>(`/api/locations/resolve?city=${encodeURIComponent(city)}&state=${encodeURIComponent(stateName)}&country=${encodeURIComponent(country)}`); setLocation(resolved); setQuery(resolved.label); const result = await getJson<HeatResult>(`/api/heatmap?bbox=${encodeURIComponent(resolved.bbox.join(','))}&year=${year}`); if (!result.available) throw new Error([result.reason, result.solution].filter(Boolean).join(' ')); setHeat(result); }
    catch (e) { setHeatError(e instanceof Error ? decodeEntities(e.message) : 'Heat analysis could not be loaded.'); } finally { setHeatBusy(false); }
  }

  async function generatePlantationSuggestions() {
    if (!location || !heat?.geojson) return;
    setPlantationBusy(true); setPlantationError(''); setPlantationSuggestions(undefined);
    try {
      const cells = heat.geojson.features.map((feature) => {
        const cell = feature as GeoJSON.Feature<GeoJSON.Polygon, HeatCell['properties']>; const ring = cell.geometry?.coordinates?.[0] || [];
        const points = ring.slice(0, -1); const lat = points.reduce((sum, point) => sum + point[1], 0) / Math.max(1, points.length); const lon = points.reduce((sum, point) => sum + point[0], 0) / Math.max(1, points.length); const p = cell.properties;
        return { lat, lon, highHeat: p.highHeat, lstCelsius: p.lstCelsius, ndvi: p.ndvi, openLandPct: p.openLandPct, builtPixels: p.builtPixels, plantationCandidate: p.plantationCandidate };
      }).filter((cell) => cell.highHeat).sort((a, b) => Number(b.plantationCandidate) - Number(a.plantationCandidate) || (b.openLandPct || 0) - (a.openLandPct || 0) || (b.lstCelsius || 0) - (a.lstCelsius || 0)).slice(0, 12);
      const result = await getJson<PlantationSuggestions>('/api/plantation-suggestions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ location: location.label, bbox: location.bbox.join(','), zones: cells, heatSource: `Landsat surface temperature ${heat.landsat?.acquiredAt || 'date unavailable'}`, vegetationSource: `Sentinel-2 NDVI ${heat.sentinel2?.acquiredAt || 'date unavailable'}`, landCoverSource: heat.landCoverSource || 'Unavailable', thresholds: { highHeatCells: heat.highHeatCellCount, lowVegetationAndHeatCells: heat.priorityCellCount, openHotLandCandidates: heat.openPlantingCellCount, openLandPctMinimum: 30 } }) });
      setPlantationSuggestions(result);
    } catch (error) { setPlantationError(error instanceof Error ? decodeEntities(error.message) : 'Plantation suggestions could not be generated.'); }
    finally { setPlantationBusy(false); }
  }

  async function analyseUpload(file?: File) {
    if (!file) return; setLandBusy(true); setLandError(''); setLandResult(undefined);
    try {
      const lat = Number(landLat), lon = Number(landLon);
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) throw new Error('Enter valid coordinates: latitude from −90 to 90 and longitude from −180 to 180.');
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Unsupported image format. Upload a JPG, PNG, or WebP image.');
      const bitmap = await createImageBitmap(file); const width = bitmap.width, height = bitmap.height;
      if (width * height > 20000000) { bitmap.close(); throw new Error('Image exceeds the 20 million pixel safety limit. Crop or resize it and try again.'); }
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) { bitmap.close(); throw new Error('This browser could not prepare the image for pixel analysis.'); }
      context.drawImage(bitmap, 0, 0); bitmap.close(); const pixels = context.getImageData(0, 0, width, height).data;
      let validPixels = 0, vegetationPixels = 0, waterPixels = 0, builtPixels = 0, barePixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3]; if (a < 16) continue; validPixels++;
        const category = classifyPixel(r, g, b);
        if (category === 'vegetation') vegetationPixels++; else if (category === 'water') waterPixels++; else if (category === 'built') builtPixels++; else if (category === 'bare') barePixels++;
      }
      const preview = document.createElement('canvas'); preview.width = Math.min(1000, width); preview.height = Math.max(1, Math.round(height * preview.width / width)); const pctx = preview.getContext('2d'); pctx?.drawImage(canvas, 0, 0, preview.width, preview.height);
      if (pctx) { const small = pctx.getImageData(0,0,preview.width,preview.height); const colors: Record<PixelClass,[number,number,number]> = { vegetation:[43,155,94], water:[50,131,201], built:[119,130,139], bare:[206,157,79], other:[184,185,174] }; for(let i=0;i<small.data.length;i+=4){const c=classifyPixel(small.data[i],small.data[i+1],small.data[i+2]); const rgb=colors[c]; small.data[i]=rgb[0]; small.data[i+1]=rgb[1]; small.data[i+2]=rgb[2]; small.data[i+3]=230;} pctx.putImageData(small,0,0); }
      let satellite: { lst?: number; lstDate?: string; ndvi?: number; ndviDate?: string } | undefined; let satelliteError: string | undefined; let environment: LandEnvironment | undefined; let environmentError: string | undefined;
      const [satelliteResult, environmentResult] = await Promise.allSettled([
        getJson<Prediction>(`/api/prediction?lon=${lon}&lat=${lat}`),
        getJson<LandEnvironment>(`/api/land-environment?lon=${lon}&lat=${lat}`),
      ]);
      if (satelliteResult.status === 'fulfilled') { const data = satelliteResult.value; const lst = data.observations?.at(-1); const green = data.vegetation?.at(-1); satellite = { lst: lst?.lstCelsius, lstDate: lst?.date, ndvi: green?.ndvi, ndviDate: green?.date }; if (!lst && !green) satelliteError = data.solution || data.reason || 'No usable satellite samples were returned for these coordinates.'; }
      else satelliteError = satelliteResult.reason instanceof Error ? satelliteResult.reason.message : 'Satellite observations could not be fetched for these coordinates.';
      if (environmentResult.status === 'fulfilled') environment = environmentResult.value; else environmentError = environmentResult.reason instanceof Error ? environmentResult.reason.message : 'Coordinate-based soil and climate data could not be fetched.';
      setLandResult({ name: file.name, width, height, validPixels, vegetationPixels, waterPixels, builtPixels, barePixels, preview: pctx ? preview.toDataURL('image/png') : undefined, coordinates: `${lat.toFixed(6)}, ${lon.toFixed(6)}`, satellite, satelliteError, environment, environmentError, note: 'Every non-transparent RGB image pixel was classified using a simple color heuristic. These are visual estimates, not spectral NDVI or a validated land-cover/soil classification. Satellite, soil, and climate values are separately fetched data for the entered coordinates.' });
    } catch (e) { setLandError(e instanceof Error ? e.message : 'Could not read this image. Upload JPG, PNG, or WebP.'); } finally { setLandBusy(false); }
  }

  async function sendChat(event: FormEvent) { event.preventDefault(); const text = chatInput.trim(); if (!text || chatBusy) return;
    const history = [...chatMessages, { role: 'user' as const, content: text }]; setChatMessages(history); setChatInput(''); setChatBusy(true);
    try { const response = await getJson<{ answer: string }>('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: history.slice(-10), context: { location: location?.label, coordinates: location ? [location.lat, location.lon] : undefined, heatMap: heat ? { meanLSTCelsius: heat.meanLstCelsius, meanNDVI: heat.meanNdvi } : undefined } }) }); setChatMessages([...history, { role: 'assistant', content: response.answer }]); }
    catch (e) { setChatMessages([...history, { role: 'assistant', content: e instanceof Error ? decodeEntities(e.message) : 'Chat service unavailable.' }]); } finally { setChatBusy(false); }
  }

  async function submitSearch(event: FormEvent) {
    event.preventDefault(); if (query.trim().length < 2) return;
    setSearchBusy(true); setSearchError(''); setSuggestions([]);
    try {
      const data = await getJson<GeocodeResponse>(`/api/geocode?q=${encodeURIComponent(query.trim())}`);
      if (!data.results.length) setSearchError(data.reason || 'No matching place was found. Try a nearby place name or coordinates.');
      else if (data.results.length === 1) chooseLocation(data.results[0]);
      else setSuggestions(data.results);
    } catch (error) { setSearchError(error instanceof Error ? error.message : 'Location search failed.'); }
    finally { setSearchBusy(false); }
  }
  function chooseLocation(next: Location) { setLocation(next); setHeat(undefined); setPlantationSuggestions(undefined); setPlantationError(''); setQuery(next.name === 'Coordinate location' ? next.label : next.name || next.label); setSuggestions([]); setSearchFocused(false); setSearchError(''); setSelected(undefined); setPrediction(undefined); }
  function pinLocation(lat: number, lon: number) {
    const coordinate = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    setHeat(undefined); setPlantationSuggestions(undefined); setPlantationError('');
    setLocation({ name: 'Pinned location', label: `Pinned location · ${coordinate}`, lat, lon, bbox: boxAround(lon, lat), zoom: 14 });
    setQuery(coordinate); setSuggestions([]); setSearchFocused(false); setSelected(undefined); setPrediction(undefined); setSearchError('');
  }

  const observations = useMemo(() => [...(prediction?.observations || [])].sort((a, b) => a.year - b.year), [prediction]);

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark"><Wind size={20} /></span><span>NETRA<span className="brand-accent">AI</span><small>URBAN CLIMATE INTELLIGENCE</small></span></a>
      <nav className="main-nav" aria-label="Main sections"><button className={view === 'map' ? 'selected' : ''} onClick={() => setView('map')}><Layers3 size={15} /> Map</button><button className={view === 'heatmap' ? 'selected' : ''} onClick={() => setView('heatmap')}><Flame size={15} /> Heat Map</button><button className={view === 'land' ? 'selected' : ''} onClick={() => setView('land')}><Satellite size={15} /> Land Analyser</button><button className={view === 'predictions' ? 'selected' : ''} onClick={() => setView('predictions')}><Activity size={15} /> Predictions</button></nav>
      <div className="top-actions"><span className={`data-status ${apiOnline === false ? 'offline' : ''}`}><i /> {apiOnline === false ? 'API OFFLINE' : apiOnline ? 'LIVE DATA' : 'CONNECTING'}</span><button className="icon-button" aria-label="Refresh data" onClick={() => setRefresh((n) => n + 1)}><RefreshCw size={16} /></button><div className="avatar">N</div></div>
    </header>

    <section className="workspace">
      <aside className="sidebar">
        <div className="eyebrow">EXPLORE A LOCATION</div>
        <form className="search-box" onSubmit={submitSearch}><Search size={16} /><input value={query} onFocus={() => setSearchFocused(true)} onChange={(event) => { setQuery(event.target.value); setSearchError(''); }} placeholder="Search place or enter lat, lon" aria-label="Search any location" aria-autocomplete="list" /><button type="submit" aria-label="Search location" disabled={searchBusy}>{searchBusy ? <span className="small-spinner" /> : <ArrowRight size={15} />}</button></form>
        {suggestions.length > 0 && <div className="suggestions">{suggestions.map((result, index) => <button key={`${result.lat}-${result.lon}-${index}`} onClick={() => chooseLocation(result)}><MapPin size={14} /><span>{result.label}<small>{result.lat.toFixed(4)}, {result.lon.toFixed(4)}</small></span></button>)}</div>}
        {searchError && <div className="search-error"><CircleAlert size={14} /> {searchError}</div>}
        <div className="location-current"><LocateFixed size={15} /><span>{location?.label || 'Loading location'}<small>{location ? `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}` : '—'}</small></span><ChevronDown size={14} /></div>
        <div className="sidebar-divider" />
        {view === 'map' ? <>
          <div className="section-heading"><span>SATELLITE LAYERS</span><Satellite size={15} /></div>
          <div className="layer-list">{(Object.keys(layerMeta) as Layer[]).map((key) => <button key={key} className={`layer-choice ${layer === key ? 'active' : ''}`} onClick={() => setLayer(key)}><span className="layer-symbol" style={{ '--layer-color': layerMeta[key].color } as React.CSSProperties}>{key === 'ndvi' ? <Trees size={15} /> : key === 'lst' ? <Wind size={15} /> : <Satellite size={15} />}</span><span>{layerMeta[key].label}<small>{layerMeta[key].description}</small></span><span className={`radio ${layer === key ? 'checked' : ''}`} /></button>)}</div>
          <div className="sidebar-divider" />
          <div className="section-heading"><span>MAP OVERLAYS</span></div>
          <label className="toggle-row"><span>Administrative boundaries<small>Community-mapped OSM boundaries</small></span><input type="checkbox" checked={showWards} onChange={(event) => setShowWards(event.target.checked)} /><b /></label>
          <label className="toggle-row"><span>Health facilities<small>Mapped schools and hospitals</small></span><input type="checkbox" checked={showPlaces} onChange={(event) => setShowPlaces(event.target.checked)} /><b /></label>
          <div className="sidebar-divider" />
          <div className="section-heading"><span>IMAGERY YEAR</span><span className="selected-year">{year}</span></div>
          <input className="year-slider" type="range" min="2017" max={new Date().getUTCFullYear()} value={year} onChange={(event) => setYear(Number(event.target.value))} aria-label="Imagery year" />
          <div className="year-range"><span>2017</span><span>Latest</span></div>
        </> : view === 'heatmap' ? <form className="selector-panel" onSubmit={loadCityHeatMap}><div className="section-heading"><span>CITY HEAT ANALYSIS</span><Flame size={15} /></div><label>Country<select value={country} onChange={(e) => { setCountry(e.target.value); setStateName(''); setCity(''); }}><option value="">{countriesBusy ? 'Loading countries…' : 'Select country'}</option>{countries.map((v) => <option key={v}>{v}</option>)}</select></label><label>State / region<select value={stateName} disabled={!country || statesBusy} onChange={(e) => { setStateName(e.target.value); setCity(''); }}><option value="">{statesBusy ? 'Loading states…' : country ? 'Select state' : 'Select country first'}</option>{states.map((v) => <option key={v}>{v}</option>)}</select></label>{statesError && <p className="inline-error">{statesError}</p>}<label>City<select value={city} disabled={!stateName} onChange={(e) => setCity(e.target.value)}><option value="">{stateName ? 'Select city' : 'Select state first'}</option>{cities.map((v) => <option key={v}>{v}</option>)}</select></label>{citiesError && <p className="inline-error">{citiesError}</p>}<button className="primary-action" disabled={!country || !stateName || !city || heatBusy}>{heatBusy ? 'Analysing pixels…' : 'Analyse city'}</button><p className="small-help">Analysis uses satellite pixels in a geocoded city extent. It may not match an official city boundary.</p>{heatError && <p className="inline-error">{heatError}</p>}</form> : view === 'predictions' ? <div className="prediction-sidebar"><span className="prediction-icon"><Activity size={17} /></span><strong>Local temperature trend</strong><p>Uses real Landsat surface-temperature samples for this coordinate and the same calendar month in prior years.</p><div className="model-tag"><Check size={12} /> DATA-DRIVEN MODEL</div></div> : <div className="prediction-sidebar"><span className="prediction-icon"><Upload size={17} /></span><strong>Image + coordinate scan</strong><p>Analyzes visible pixels in a JPG, PNG, or WebP and fetches satellite data for the selected coordinates.</p></div>}
        <div className="sidebar-spacer" />
        <div className="integrity-note"><ShieldCheck size={17} /><span>Source transparency<small>Measurements include the dataset and capture date. Missing values stay blank until a source returns data.</small></span></div>
        <div className="sidebar-footer">NETRAAI <span>LIVE SOURCES</span></div>
      </aside>

      <section className="map-stage" aria-label="Satellite map">
        {view === 'map' || view === 'heatmap' ? <>
          {location && <MapContainer key={`${location.lat}-${location.lon}`} center={[location.lat, location.lon]} zoom={location.zoom} zoomControl={false} className="map"><TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" /><FitLocation location={location} /><MapPinPicker onPick={pinLocation} />
            {imagery && <TileLayer key={`${layer}-${year}-${imagery.itemId}`} url={imagery.tiles} maxNativeZoom={9} maxZoom={19} opacity={layer === 'truecolor' ? 0.94 : 0.82} attribution={imagery.attribution} />}
            {view === 'heatmap' && heat?.geojson && <GeoJSON key={`heat-${heat.geojson.features.length}`} data={heat.geojson} style={(feature) => { const p = feature?.properties as HeatCell['properties']; const hotOpenGround = Boolean(p.plantationCandidate); const open = (p.openLandPct || 0) >= 30; const fill = hotOpenGround ? '#22a447' : p.highHeat ? heatRedShade(p.heatIntensity) : open ? '#72bd91' : '#b4c9bb'; return { color: hotOpenGround ? '#08752b' : p.highHeat ? '#9f1239' : open ? '#16803e' : '#71877b', weight: hotOpenGround ? 1.6 : 0.8, fillColor: fill, fillOpacity: hotOpenGround ? 0.82 : p.highHeat ? 0.62 : open ? 0.48 : 0.2 }; }} onEachFeature={(feature, target) => { const p = feature.properties as HeatCell['properties']; const hotOpenGround = Boolean(p.plantationCandidate); const open = (p.openLandPct || 0) >= 30; target.bindPopup(`<b>${hotOpenGround ? 'Open land in high-heat zone · plantation review' : p.highHeat ? 'High heat zone' : open ? 'Open ground for site review' : 'Cell analysis'}</b><br/>Land surface temperature: ${p.lstCelsius?.toFixed(1) ?? 'No data'} °C<br/>Vegetation index (NDVI): ${p.ndvi?.toFixed(3) ?? 'No data'}<br/>Built-up index (NDBI): ${p.ndbi?.toFixed(3) ?? 'No data'}<br/>Open grass/bare cover: ${p.openLandPct === undefined ? 'Land cover unavailable' : `${p.openLandPct}%`}<br/>Built-up pixels: ${p.builtPixels ?? '—'} · water pixels: ${p.waterPixels ?? '—'}<br/>Valid temperature pixels: ${p.lstPixelCount}<br/>Valid vegetation pixels: ${p.ndviPixelCount}`); }} />}
            {showWards && wards?.geojson && <GeoJSON data={wards.geojson} style={{ color: '#3185b8', weight: 1.1, fillOpacity: 0.035 }} onEachFeature={(feature, target) => { const name = String(feature.properties?.name || feature.properties?.['name:en'] || 'Administrative area'); target.bindTooltip(name).on({ click: () => setSelected(name) }); }} />}
            {showPlaces && places.map((place) => { const lat = place.lat ?? place.center?.lat; const lon = place.lon ?? place.center?.lon; return lat && lon ? <CircleMarker key={place.id} center={[lat, lon]} radius={4} pathOptions={{ color: '#d64e43', fillColor: '#d64e43', fillOpacity: 0.8 }} /> : null; })}
            <CircleMarker center={[location.lat, location.lon]} radius={9} pathOptions={{ color: prediction?.heatGreenAnalysis?.prioritySignal ? '#c94c3c' : '#16845f', fillColor: prediction?.heatGreenAnalysis?.prioritySignal ? '#e56b56' : '#36a77b', fillOpacity: 0.92, weight: 3 }}><Tooltip>{prediction?.heatGreenAnalysis?.prioritySignal ? 'Heat and low-vegetation signal' : 'Selected point · click map to move pin'}</Tooltip></CircleMarker>
          </MapContainer>}
          <div className="map-heading"><div className="live-pill"><i /> {view === 'heatmap' ? 'PIXEL-LEVEL HEAT + NDVI' : 'RECENT SATELLITE DATA'}</div><h1>{location?.name || 'Loading location'}</h1><p>{location?.region || location?.label || 'Search a location'} · {view === 'heatmap' ? 'Select a cell for its pixel statistics' : 'Click map to move pin'}</p></div>
          <div className="map-controls"><button className="map-control" aria-label="Recenter map" onClick={() => setRefresh((n) => n + 1)}><Crosshair size={16} /></button><button className="map-control active" aria-label="Active map layer"><Layers3 size={16} /></button></div>
          {busy && <div className="map-loading"><span className="spinner" /> Fetching recent imagery for these coordinates</div>}
          {!busy && !imagery && <div className="map-error"><AlertCircle size={18} /><span><strong>Satellite layer unavailable</strong><small>{imageryError || `No clear ${layerMeta[layer].label} scene found for ${year}.`}</small></span></div>}
          {selected && <div className="ward-card"><button className="close-card" onClick={() => setSelected(undefined)} aria-label="Close panel">×</button><div className="eyebrow">SELECTED BOUNDARY</div><h2>{selected}</h2><p>OSM boundaries are community mapped. Confirm them with the local authority before using them for official ward reporting.</p></div>}
          {view === 'heatmap' && heat && <div className="heat-summary"><strong>City pixel scan</strong><span>Mean surface temperature: {heat.meanLstCelsius?.toFixed(1) ?? '—'} °C</span><span>Mean NDVI: {heat.meanNdvi?.toFixed(3) ?? '—'}</span><span>High-heat cells: {heat.highHeatCellCount ?? 0} · high heat + low vegetation: {heat.priorityCellCount ?? 0} · open-land planting zones within high heat: {heat.openPlantingCellCount ?? 0}</span><span>Valid pixels: {heat.pixelCounts.lst.toLocaleString()} LST · {heat.pixelCounts.ndvi.toLocaleString()} NDVI</span><span>{heat.landCoverSource || 'Land-cover API unavailable'}: red shades = hotter cells; green = open land within high-heat cells; pale green = other mapped open land.</span><span className="planting-recommendation">{heat.recommendation}</span><small>{heat.landCoverNote}</small><small>{heat.resolutionNote}</small></div>}
          {imagery && view === 'map' && <div className="legend-card"><div className="legend-title"><i style={{ background: layerMeta[layer].color }} />{imagery.legend.title}<span className="unit">{imagery.legend.unit}</span></div><div className={`legend-gradient legend-${layer}`} /><div className="legend-range"><span>{imagery.legend.min}</span><span>{imagery.legend.max}</span></div><div className="imagery-date">Captured {imagery.acquiredAt ? new Date(imagery.acquiredAt).toLocaleDateString() : 'date unavailable'} · {Number(imagery.cloudCoverPct || 0).toFixed(1)}% scene cloud</div>{imagery.note && <div className="thermal-note">{imagery.note}</div>}</div>}
          <div className="map-attribution">{imagery?.attribution || '© OpenStreetMap contributors'} · {wards?.wardCount ? `${wards.wardCount} mapped boundaries` : 'Boundaries vary by area'}</div>
          {showWards && wards?.unavailable && <div className="source-warning"><CircleAlert size={15} /><span><strong>{wards.reason}</strong><small>{wards.solution}</small></span></div>}
        </> : view === 'land' ? <LandAnalysisView lat={landLat} lon={landLon} onLat={setLandLat} onLon={setLandLon} onUseMapLocation={() => { if (location) { setLandLat(location.lat.toFixed(6)); setLandLon(location.lon.toFixed(6)); } }} onUpload={analyseUpload} busy={landBusy} error={landError} result={landResult} /> : <div className="prediction-page">
          <div className="prediction-title"><div className="eyebrow">LOCATION-BASED FORECAST</div><h1>Temperature prediction</h1><p>{location?.label} · Based on recent satellite observations</p></div>
          {predictionBusy && <div className="prediction-state"><span className="spinner" /><span><strong>Fetching historical Landsat samples</strong><small>Comparing the same month across recent years at this coordinate.</small></span></div>}
          {!predictionBusy && predictionError && <div className="unavailable-card"><CircleAlert size={19} /><div><strong>Prediction data unavailable</strong><p>{predictionError}</p><small>Check your connection or search another nearby location.</small></div></div>}
          {!predictionBusy && prediction && !prediction.available && <div className="unavailable-card"><CircleAlert size={19} /><div><strong>Not enough data to predict yet</strong><p>{prediction.reason}</p><small>Solution: {prediction.solution}</small></div></div>}
          {!predictionBusy && prediction?.available && prediction.predictions && <>
            <div className="forecast-metrics"><article><span>OBSERVATIONS</span><strong>{observations.length}<small>years</small></strong><p>One valid same-month sample per observed year</p></article><article><span>HISTORICAL TREND</span><strong>{prediction.slopeCelsiusPerYear! > 0 ? '+' : ''}{prediction.slopeCelsiusPerYear}<small>°C / yr</small></strong><p>Least-squares trend fitted to measured LST</p></article><article><span>MODEL ERROR</span><strong>±{prediction.meanAbsoluteResidualCelsius}<small>°C</small></strong><p>Mean absolute residual on the fitted observations</p></article></div>
            <section className={`heat-green-card ${prediction.heatGreenAnalysis?.prioritySignal ? 'priority' : ''}`}><div className="heat-green-heading"><span><Activity size={16} /> HEAT + VEGETATION SCREEN</span><strong>{prediction.heatGreenAnalysis?.available ? prediction.heatGreenAnalysis.prioritySignal ? 'Priority review signal' : 'No combined priority signal' : 'Needs more paired data'}</strong></div>{prediction.heatGreenAnalysis?.available && prediction.heatGreenAnalysis.current ? <><div className="paired-metrics"><span>Recent LST<strong>{prediction.heatGreenAnalysis.current.lstCelsius.toFixed(1)} °C</strong><small>{new Date(prediction.heatGreenAnalysis.current.lstDate).toLocaleDateString()}</small></span><span>Recent NDVI<strong>{prediction.heatGreenAnalysis.current.ndvi.toFixed(3)}</strong><small>{new Date(prediction.heatGreenAnalysis.current.ndviDate).toLocaleDateString()}</small></span><span>Matched years<strong>{prediction.heatGreenAnalysis.pairedYears}</strong><small>with both sources</small></span></div><p className="criteria-note">Heat threshold: above local historical 75th percentile ({prediction.heatGreenAnalysis.historicalHeatP75Celsius?.toFixed(1)} °C). Green deficit: below local historical NDVI median ({prediction.heatGreenAnalysis.historicalNdviMedian?.toFixed(3)}).</p><p className="planting-recommendation">{prediction.heatGreenAnalysis.recommendation}</p></> : <div className="heat-green-unavailable"><p>{prediction.heatGreenAnalysis?.reason || 'The comparison cannot be computed for this location yet.'}</p><small>{prediction.heatGreenAnalysis?.solution || 'Try another pin with more clear satellite coverage.'}</small></div>}</section>
            <article className="chart-card"><div className="chart-head"><div><h2>Observed and projected temperature</h2><p>Real Landsat surface-temperature acquisitions · projections extrapolate the fitted trend</p></div><span className="forecast-legend"><i /> observed <i className="forecast-key" /> trend estimate</span></div><div className="chart-controls"><label>Time scale<select value={chartUnit} onChange={(e) => setChartUnit(e.target.value as typeof chartUnit)}><option value="days">Days</option><option value="months">Months</option><option value="years">Years</option></select></label><label>Past window<select value={pastCount} onChange={(e) => setPastCount(Number(e.target.value))}>{(chartUnit === 'days' ? [30,90,180] : chartUnit === 'months' ? [6,12,24] : [3,5,8]).map((n) => <option key={n} value={n}>{n} {chartUnit}</option>)}</select></label><label>Future trend<select value={futureCount} onChange={(e) => setFutureCount(Number(e.target.value))}>{(chartUnit === 'days' ? [7,30,90] : chartUnit === 'months' ? [1,3,6] : [1,3,5]).map((n) => <option key={n} value={n}>{n} {chartUnit}</option>)}</select></label></div>{seriesBusy ? <div className="prediction-state"><span className="spinner" /><span><strong>Loading satellite acquisitions</strong><small>Looking for clear Landsat samples in this time window.</small></span></div> : seriesError ? <div className="chart-notice">{seriesError}</div> : predictionSeries && !predictionSeries.available ? <div className="chart-notice">{predictionSeries.reason} {predictionSeries.solution}</div> : predictionSeries && <><IntervalChart observations={predictionSeries.observations} forecasts={predictionSeries.forecasts} /><div className="chart-notice">{predictionSeries.caveat} Samples found: {predictionSeries.observations.length}. Source: {predictionSeries.source}.</div><div className="forecast-values">{predictionSeries.forecasts.map((row, i) => <div key={i}><span>{new Date(row.date).toLocaleDateString()} · trend estimate</span><strong>{row.lstCelsius.toFixed(1)} °C</strong></div>)}</div></>}</article>
            <div className="model-disclosure"><ShieldCheck size={17} /><span><strong>{prediction.model}</strong><small>{prediction.caveat}</small><small>Source: {prediction.source}. Model error is historical fit error, not a confidence interval.</small></span></div>
          </>}
          <div className="prediction-footnote"><Satellite size={15} /> Predictions use actual satellite samples. They are unavailable when the location has fewer than three valid annual observations.</div>
        </div>}
      </section>

      <aside className="insights">
        {view === 'heatmap' ? <>
          <div className="insights-header"><div><div className="eyebrow">PLANTING PLAN</div><h2>Suggestions</h2></div><span className="live-tag"><Trees size={13} /> AI + MAP DATA</span></div>
          <div className="snapshot-note"><Satellite size={16} /><span>Uses this city’s Landsat heat pixels, Sentinel-2 vegetation, ESA land cover, and nearby OpenStreetMap roads.</span></div>
          <div className="planting-suggestions-card">
            <div className="planting-signal-grid"><span>High-heat cells<strong>{heat?.highHeatCellCount ?? '—'}</strong></span><span>Open land in heat<strong>{heat?.openPlantingCellCount ?? '—'}</strong></span></div>
            <button className="primary-action suggestion-action" disabled={!heat?.geojson || heatBusy || plantationBusy} onClick={generatePlantationSuggestions}>{plantationBusy ? 'Reviewing map and road data…' : plantationSuggestions ? 'Refresh suggestions' : 'Suggest planting sites'}</button>
            {!heat?.geojson && <p className="small-help">Select a country, region, and city, then run the heat analysis to enable suggestions.</p>}
            {plantationError && <p className="inline-error">{plantationError}</p>}
            {plantationSuggestions && <div className="planting-suggestion-result"><div className="suggestion-source"><strong>{plantationSuggestions.roadFeatureCount} nearby mapped road or green-strip features</strong><small>{plantationSuggestions.roadsNote}</small></div><p>{plantationSuggestions.answer}</p>{plantationSuggestions.roadFeatures.length > 0 && <details><summary>Nearby mapped features</summary><ul>{plantationSuggestions.roadFeatures.slice(0, 8).map((road, index) => <li key={`${road.name}-${index}`}><strong>{road.name}</strong><small>{road.highway || road.areaHighway || road.landuse || 'mapped feature'}{road.lanes ? ` · ${road.lanes} lanes` : ''}</small></li>)}</ul></details>}<small className="suggestion-footnote">AI suggestions are planning leads only. Confirm parcel status, municipal right-of-way, safe setbacks, utilities, visibility, root space, drainage, and traffic access before planting.</small></div>}
            <div className="suggestion-road-guidance"><strong>Roadside and median guidance</strong><p>Consider only a verified planted verge or separated median. Never plant in the traveled roadway; confirm right-of-way, sightlines, buried utilities, pedestrian access, and traffic safety with the road authority.</p></div>
          </div>
          <div className="integrity-footer"><span className="live-dot" /> Suggestions use fetched evidence</div>
        </> : <>
          <div className="insights-header"><div><div className="eyebrow">CURRENT LOCATION</div><h2>{location?.name || 'Loading…'}</h2></div><span className="live-tag"><i /> LIVE</span></div>
          <div className="snapshot-note"><Satellite size={16} /><span>Results use a nearby search area centered on <strong>{location ? `${location.lat.toFixed(3)}, ${location.lon.toFixed(3)}` : 'the selected location'}</strong>.</span></div>
          <article className="insight-card"><div className="card-label"><span>ACTIVE SATELLITE LAYER</span><Satellite size={15} /></div><strong className="layer-value">{layerMeta[layer].label}</strong><div className="card-foot">{imagery?.collection || (busy ? 'Searching satellite catalog…' : imageryError ? 'Catalog request failed' : 'No matching scene')}<span>{imagery?.acquiredAt ? new Date(imagery.acquiredAt).toLocaleDateString() : '—'}</span></div>{imageryError && !busy && <div className="mini-warning">{imageryError}</div>}<a className="source-link" href="https://planetarycomputer.microsoft.com/explore" target="_blank" rel="noreferrer">Browse satellite catalog ↗</a></article>
          <article className="insight-card"><div className="card-label"><span>ADMIN BOUNDARIES</span><MapPin size={15} /></div><strong>{wards?.wardCount ?? '—'} <em>{wards?.unavailable ? 'not mapped here' : 'mapped'}</em></strong><div className="card-foot">{wards?.source || 'OpenStreetMap'}<span>{wards?.verifiedOfficial ? 'Verified' : 'Community data'}</span></div>{wards?.reason && <div className="mini-warning">{wards.reason} {wards.solution}</div>}</article>
          <article className="insight-card"><div className="card-label"><span>HEALTH FACILITIES</span><ShieldCheck size={15} /></div><strong>{showPlaces ? places.length : '—'} <em>{showPlaces ? placesError ? 'temporarily unavailable' : 'mapped features' : 'turn on the overlay'}</em></strong><div className="card-foot">OpenStreetMap · Overpass<span>{showPlaces ? 'Live' : 'Off'}</span></div>{showPlaces && placesError && <div className="mini-warning">{placesError}</div>}{showPlaces && !placesError && places.length === 0 && <div className="mini-warning">No facility features are mapped in this search area. Try a wider location.</div>}</article>
          <div className="recommend-card"><div className="eyebrow">MORE DATA, WHEN CONNECTED</div><div><strong>Ward vulnerability score</strong><small>Needs trusted population density plus pixel statistics for this boundary.</small></div><div><strong>Health proximity alerts</strong><small>Needs validated facility categories and distance buffers.</small></div><button onClick={() => setView('predictions')}>Open predictions <ArrowRight size={14} /></button></div>
          <div className="integrity-footer"><span className="live-dot" /> No synthetic numbers shown</div>
        </>}
      </aside>
    </section>
    <button className="chat-launch" aria-label="Open NetraAI assistant" onClick={() => setChatOpen((v) => !v)}>{chatOpen ? <X size={19} /> : <MessageCircle size={19} />}<span>Ask NetraAI</span></button>
    {chatOpen && <section className="chat-panel" aria-label="NetraAI assistant"><header><div><strong>NetraAI assistant</strong><small>Ask about the map, satellite data, or analysis</small></div><button onClick={() => setChatOpen(false)} aria-label="Close chat"><X size={17} /></button></header><div className="chat-messages">{chatMessages.length === 0 && <p className="chat-welcome">I can explain the current location’s satellite layers, heat signals, and data limitations.</p>}{chatMessages.map((m, i) => <div className={`chat-message ${m.role}`} key={i}>{m.content}</div>)}{chatBusy && <div className="chat-message assistant">Checking the available data…</div>}</div><form onSubmit={sendChat}><input value={chatInput} onChange={(e) => setChatInput(e.target.value)} placeholder="Ask a question…" aria-label="Chat message" /><button disabled={chatBusy || !chatInput.trim()} aria-label="Send message"><Send size={15} /></button></form></section>}
  </main>;
}
