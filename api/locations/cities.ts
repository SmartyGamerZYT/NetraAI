type Request = { method?: string; query: Record<string, string | string[] | undefined> };
type Response = { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } };
const value = (input: string | string[] | undefined) => Array.isArray(input) ? input[0] || '' : input || '';

export default async function handler(req: Request, res: Response) {
  const country = value(req.query.country).trim();
  const state = value(req.query.state).trim();
  if (!country || !state) return res.status(400).json({ error: 'Choose a country and state first.' });
  res.setHeader('Cache-Control', 'public, max-age=86400');
  try {
    const response = await fetch('https://countriesnow.space/api/v0.1/countries/state/cities', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country, state }), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Location provider returned ${response.status}`);
    const body = await response.json() as { data?: string[] };
    return res.status(200).json({ cities: (body.data || []).sort((a, b) => a.localeCompare(b)) });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'City list provider is unavailable.' });
  }
}
