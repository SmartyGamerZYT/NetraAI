const indiaStates = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
];

type Request = { method?: string; query: Record<string, string | string[] | undefined> };
type Response = { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } };
const value = (input: string | string[] | undefined) => Array.isArray(input) ? input[0] || '' : input || '';

export default async function handler(req: Request, res: Response) {
  const country = value(req.query.country).trim();
  if (!country) return res.status(400).json({ error: 'Choose a country first.' });
  res.setHeader('Cache-Control', 'public, max-age=86400');
  if (country.toLocaleLowerCase() === 'india') return res.status(200).json({ states: indiaStates });
  try {
    const response = await fetch('https://countriesnow.space/api/v0.1/countries/states', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country }), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Location provider returned ${response.status}`);
    const body = await response.json() as { data?: { states?: Array<{ name?: string }> } };
    return res.status(200).json({ states: (body.data?.states || []).map((row) => row.name).filter((name): name is string => Boolean(name)).sort() });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : 'State list provider is unavailable.' });
  }
}
