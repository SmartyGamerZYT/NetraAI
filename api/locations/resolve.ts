type Request = { method?: string; query: Record<string, string | string[] | undefined> };
type Response = { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } };
const value = (input: string | string[] | undefined) => Array.isArray(input) ? input[0] || '' : input || '';

export default async function handler(req: Request, res: Response) {
  const city = value(req.query.city).trim();
  const state = value(req.query.state).trim();
  const country = value(req.query.country).trim();
  if (!city || !state || !country || [city, state, country].some((part) => part.length > 120)) {
    return res.status(400).json({ error: 'Choose a country, state, and city.' });
  }

  try {
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({ city, state, country, format: 'jsonv2', addressdetails: '1', limit: '5' }).toString();
    const response = await fetch(url, {
      headers: { 'user-agent': 'NetraAI/0.3 (urban climate research app)', accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`OpenStreetMap place lookup returned ${response.status}`);
    const hits = await response.json() as Array<{ lat: string; lon: string; type?: string; boundingbox?: string[] }>;
    const hit = hits.find((candidate) => ['city', 'town', 'village', 'municipality', 'administrative'].includes(String(candidate.type))) || hits[0];
    if (!hit) return res.status(404).json({ error: `Could not locate ${city}, ${state}, ${country}.`, solution: 'Check the spelling or choose a nearby larger city.' });

    const lat = Number(hit.lat);
    const lon = Number(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return res.status(502).json({ error: 'The place provider returned invalid coordinates.' });
    }
    let bbox: [number, number, number, number] | undefined;
    if (hit.boundingbox?.length === 4) {
      const [south, north, west, east] = hit.boundingbox.map(Number);
      if ([south, north, west, east].every(Number.isFinite) && west < east && south < north && east - west <= 5 && north - south <= 5) bbox = [west, south, east, north];
    }
    if (!bbox) {
      const radius = 0.12;
      const dx = Math.min(2, radius / Math.max(0.15, Math.cos(lat * Math.PI / 180)));
      bbox = [Math.max(-180, lon - dx), Math.max(-90, lat - radius), Math.min(180, lon + dx), Math.min(90, lat + radius)];
    }
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).json({ name: city, region: `${state}, ${country}`, label: `${city}, ${state}, ${country}`, lat, lon, bbox, zoom: hit.type === 'city' ? 11 : 13,
      boundarySource: 'OpenStreetMap Nominatim place extent', boundaryNote: 'The geocoder extent is a search area, not an official municipal boundary.' });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'Place lookup is unavailable.' });
  }
}
