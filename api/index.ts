import type { Request, Response } from 'express';
import app from '../server/server-bundle.js';

export default function handler(req: Request, res: Response) {
  const incoming = new URL(req.url || '/api/index', 'http://vercel.local');
  const forwardedPath = incoming.searchParams.get('__path');
  if (!forwardedPath || forwardedPath.startsWith('/') || forwardedPath.split('/').some(part => !part || part === '.' || part === '..')) {
    return res.status(400).json({ error: 'Invalid API route.' });
  }
  incoming.searchParams.delete('__path');
  const query = incoming.searchParams.toString();
  req.url = `/api/${forwardedPath}${query ? `?${query}` : ''}`;
  return app(req, res);
}
