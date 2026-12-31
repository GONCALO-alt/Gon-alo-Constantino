/**
 * Worker da Cloudflare: serve a app (pasta dist/) e os lembretes de estudo (Web Push).
 * - /api/push/*: inscrever, cancelar, marcar «já estudei hoje» e enviar um teste.
 * - De hora a hora (cron), envia o lembrete a quem escolheu essa hora e ainda não estudou hoje.
 * Os dados (inscrições, hora, fuso horário) ficam num Durable Object desta conta Cloudflare.
 * As chaves VAPID são criadas pelo próprio Worker e a privada nunca sai do armazenamento dele.
 */
import { generateVapidKeys, isDue, reminderMessage, sendPush, type PushSubscriptionJSON, type Reminder, type VapidKeys } from './push.ts';

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(opts: { prefix: string }): Promise<Map<string, T>>;
}
interface DOState { storage: Storage }
interface DONamespace { idFromName(name: string): unknown; get(id: unknown): { fetch(req: Request | string, init?: RequestInit): Promise<Response> } }
interface Env { ASSETS: { fetch(req: Request): Promise<Response> }; REMINDERS: DONamespace }

// A app pode estar noutro endereço (cópia em ZIP): os pedidos de lembretes aceitam-se de qualquer origem.
// Não há dados de conta: cada pedido só mexe na inscrição de notificações que traz.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });

async function keyOf(endpoint: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  return 'sub:' + [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const validSub = (s: unknown): s is PushSubscriptionJSON => {
  const x = s as PushSubscriptionJSON;
  return !!x && typeof x.endpoint === 'string' && x.endpoint.startsWith('https://') && x.endpoint.length < 1000
    && typeof x.keys?.p256dh === 'string' && typeof x.keys?.auth === 'string';
};

export class Reminders {
  storage: Storage;
  constructor(state: DOState) { this.storage = state.storage; }

  private keys: Promise<VapidKeys> | null = null;
  /** As chaves VAPID: criadas uma única vez e guardadas (a privada nunca sai daqui). */
  vapid(): Promise<VapidKeys> {
    this.keys ??= (async () => {
      let keys = await this.storage.get<VapidKeys>('vapid');
      if (!keys) { keys = await generateVapidKeys(); await this.storage.put('vapid', keys); }
      return keys;
    })();
    return this.keys;
  }

  async send(r: Reminder, payload: string): Promise<number> {
    const status = await sendPush(r.subscription, payload, await this.vapid(), r.origin);
    if (status === 404 || status === 410) await this.storage.delete(await keyOf(r.subscription.endpoint));
    return status;
  }

  async fetch(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    if (path === '/cron') {
      const now = new Date();
      let sent = 0;
      for (const [key, r] of await this.storage.list<Reminder>({ prefix: 'sub:' })) {
        const { due, date } = isDue(r, now);
        if (!due) continue;
        await this.storage.put(key, { ...r, sent: date });
        if ((await this.send(r, reminderMessage(date, r.origin + '/'))) < 300) sent++;
      }
      return json({ sent });
    }
    if (path === '/api/push/key') return json({ publicKey: (await this.vapid()).publicKey });
    if (req.method !== 'POST') return json({ error: 'método' }, 405);
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) return json({ error: 'pedido inválido' }, 400);

    if (path === '/api/push/subscribe') {
      const hour = Number(body.hour);
      if (!validSub(body.subscription) || !Number.isInteger(hour) || hour < 0 || hour > 23) return json({ error: 'pedido inválido' }, 400);
      const origin = typeof body.origin === 'string' && /^https:\/\/[^/]+$/.test(body.origin) ? body.origin : 'https://dutchpath.app';
      const tz = typeof body.tz === 'string' && body.tz.length < 64 ? body.tz : 'Europe/Lisbon';
      const key = await keyOf(body.subscription.endpoint);
      const prev = await this.storage.get<Reminder>(key);
      const { endpoint, keys } = body.subscription;
      await this.storage.put(key, { ...prev, subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, hour, tz, origin });
      return json({ ok: true });
    }
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
    const key = await keyOf(endpoint);
    const r = await this.storage.get<Reminder>(key);
    if (path === '/api/push/unsubscribe') { await this.storage.delete(key); return json({ ok: true }); }
    if (!r) return json({ error: 'sem inscrição' }, 404);
    if (path === '/api/push/studied') {
      const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : undefined;
      if (date) await this.storage.put(key, { ...r, studied: date });
      return json({ ok: true });
    }
    if (path === '/api/push/test') {
      const status = await this.send(r, JSON.stringify({ title: '🇳🇱 Lembretes ligados!', body: `Vai receber um lembrete às ${r.hour}h nos dias em que ainda não estudou.`, url: r.origin + '/' }));
      return json({ ok: status < 300, status });
    }
    return json({ error: 'não encontrado' }, 404);
  }
}

const reminders = (env: Env) => env.REMINDERS.get(env.REMINDERS.idFromName('main'));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/push/')) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      return reminders(env).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(reminders(env).fetch('https://reminders/cron'));
  },
};
