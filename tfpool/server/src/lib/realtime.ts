import type { Request, Response } from 'express';

/**
 * Temps réel par Server-Sent Events. Le serveur n'envoie QUE des « topics » modifiés (jamais de données) :
 * chaque client refetch avec ses propres droits → aucune fuite d'information financière vers un poste non autorisé.
 */
interface Client {
  id: number;
  userId: number;
  res: Response;
}

const clients = new Set<Client>();
let nextId = 1;
let lastEventAt = Date.now();

export function sseHandler(req: Request, res: Response) {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(`retry: 3000\n\n`);
  const client: Client = { id: nextId++, userId: req.user!.id, res };
  clients.add(client);
  res.write(`event: hello\ndata: ${JSON.stringify({ now: Date.now(), lastEventAt })}\n\n`);
  const hb = setInterval(() => res.write(`: hb ${Date.now()}\n\n`), 25_000);
  req.on('close', () => {
    clearInterval(hb);
    clients.delete(client);
  });
}

export function emitChange(...topics: string[]) {
  if (!topics.length) return;
  lastEventAt = Date.now();
  const payload = `event: change\ndata: ${JSON.stringify({ topics, at: lastEventAt })}\n\n`;
  for (const c of clients) {
    try {
      c.res.write(payload);
    } catch {
      clients.delete(c);
    }
  }
}

export function realtimeStats() {
  return { connections: clients.size, users: new Set([...clients].map((c) => c.userId)).size, lastEventAt };
}

export function closeAllStreams() {
  for (const c of clients) {
    try {
      c.res.end();
    } catch {
      /* ignore */
    }
  }
  clients.clear();
}
