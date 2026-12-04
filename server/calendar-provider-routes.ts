import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  calendarProviderCallbackPath,
  calendarProviderIds,
  type CalendarHttpActor,
  type CalendarHttpStore,
  type ResolveCalendarCallback,
  createCalendarProviderHttp,
} from './calendar-provider-http.js';

type Controller = ReturnType<typeof createCalendarProviderHttp>;
function send(res: Response, out: { status: number; headers: Readonly<Record<string, string>>; body?: unknown }) {
  res.status(out.status);
  for (const [name, value] of Object.entries(out.headers)) res.set(name, value);
  if (out.body !== undefined) res.json(out.body);
  else res.end();
}

export function calendarProviderApi(controller: Controller, dependencies: {
  actor(res: Response): CalendarHttpActor | null;
  store: CalendarHttpStore;
  wake(): void;
}) {
  const app = Router();
  app.get('/', async (_req, res) =>
    send(res, await controller.status(dependencies.actor(res), dependencies.store)));
  app.post('/:provider/connect',
    rateLimit({ windowMs: 60_000, limit: 6, keyGenerator: (_req, res) =>
      dependencies.actor(res)?.userId || 'unknown-calendar-actor' }),
    async (req, res) => send(res, await controller.connect(
      typeof req.params.provider === 'string' ? req.params.provider : '', dependencies.actor(res), dependencies.store)));
  app.delete('/:provider', async (req, res) => {
    const out = await controller.disconnect(typeof req.params.provider === 'string' ? req.params.provider : '', dependencies.actor(res), dependencies.store);
    if (out.status === 200) dependencies.wake();
    send(res, out);
  });
  return app;
}

export function calendarProviderCallbacks(controller: Controller, dependencies: {
  resolve(req: Request): ResolveCalendarCallback;
  wake(): void;
}) {
  const app = Router();
  for (const provider of calendarProviderIds) app.get(calendarProviderCallbackPath(provider),
    rateLimit({ windowMs: 60_000, limit: 20 }),
    async (req, res) => {
      const i = req.originalUrl.indexOf('?');
      const params = new URLSearchParams(i < 0 ? '' : req.originalUrl.slice(i + 1));
      const out = await controller.callback(provider, params, dependencies.resolve(req));
      const destination = out.headers.Location;
      if (destination && new URL(destination).searchParams.get('calendarStatus') === 'connected')
        dependencies.wake();
      send(res, out);
    });
  return app;
}
