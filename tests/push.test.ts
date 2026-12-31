/**
 * Lembretes (Web Push): a mensagem encriptada decifra-se com as chaves do «telemóvel» (RFC 8291),
 * a assinatura VAPID verifica-se com a chave pública, e o lembrete só sai à hora certa.
 */
import { describe, expect, it } from 'vitest';
import { b64url, encryptPayload, fromB64url, generateVapidKeys, isDue, localTime, reminderMessage, vapidAuthorization } from '../worker/push.ts';

const enc = new TextEncoder();
async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, len: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

describe('lembretes de estudo (Web Push)', () => {
  it('a mensagem só se lê com as chaves do telemóvel inscrito', async () => {
    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const body = await encryptPayload({ endpoint: 'https://push.example/x', keys: { p256dh: b64url(uaPub), auth: b64url(auth) } }, 'Hallo! 🇳🇱');
    // Decifrar como o navegador.
    const salt = body.slice(0, 16);
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096);
    const idlen = body[20]!;
    const asPub = body.slice(21, 21 + idlen);
    const cipher = body.slice(21 + idlen);
    const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
    const ikm = await hkdf(auth, secret, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
    const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
    expect(plain[plain.length - 1]).toBe(2);
    expect(new TextDecoder().decode(plain.slice(0, -1))).toBe('Hallo! 🇳🇱');
  });

  it('a assinatura VAPID é válida para o serviço de push e a chave pública tem 65 bytes', async () => {
    const keys = await generateVapidKeys();
    expect(fromB64url(keys.publicKey)).toHaveLength(65);
    const auth = await vapidAuthorization('https://web.push.apple.com/abc', keys, 'https://app.example', 1_700_000_000_000);
    const [, t, k] = auth.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, s] = t!.split('.');
    const claims = JSON.parse(new TextDecoder().decode(fromB64url(c!)));
    expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: 1_700_000_000 + 12 * 3600, sub: 'https://app.example' });
    const pub = await crypto.subtle.importKey('raw', fromB64url(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64url(s!), enc.encode(`${h}.${c}`))).toBe(true);
  });

  it('só envia à hora escolhida (no fuso do aluno), uma vez por dia e se ainda não estudou', () => {
    const now = new Date('2026-12-31T18:10:00Z'); // 18h em Lisboa, 19h em Amesterdão
    expect(localTime('Europe/Lisbon', now)).toEqual({ hour: 18, date: '2026-12-31' });
    expect(localTime('Europe/Amsterdam', now).hour).toBe(19);
    const r = { subscription: { endpoint: 'https://x', keys: { p256dh: '', auth: '' } }, hour: 18, tz: 'Europe/Lisbon', origin: 'https://a' };
    expect(isDue(r, now).due).toBe(true);
    expect(isDue({ ...r, tz: 'Europe/Amsterdam' }, now).due).toBe(false);
    expect(isDue({ ...r, studied: '2026-12-31' }, now).due).toBe(false);
    expect(isDue({ ...r, sent: '2026-12-31' }, now).due).toBe(false);
    expect(isDue({ ...r, studied: '2026-12-30' }, now).due).toBe(true);
    expect(isDue({ ...r, tz: 'Fuso/Inválido' }, now).date).toBe('2026-12-31');
    expect(JSON.parse(reminderMessage('2026-12-31', 'https://a/')).url).toBe('https://a/');
  });
});

import { vi } from 'vitest';
import worker, { Reminders } from '../worker/index.ts';

function fakeStorage() {
  const m = new Map<string, unknown>();
  return {
    m,
    async get<T>(k: string) { return m.get(k) as T | undefined; },
    async put(k: string, v: unknown) { m.set(k, structuredClone(v)); },
    async delete(k: string) { return m.delete(k); },
    async list<T>({ prefix }: { prefix: string }) { return new Map([...m].filter(([k]) => k.startsWith(prefix))) as Map<string, T>; },
  };
}

describe('Worker dos lembretes', () => {
  it('inscreve, envia à hora certa, não envia depois de estudar e esquece inscrições que já não existem', async () => {
    const storage = fakeStorage();
    const doObj = new Reminders({ storage });
    const env = { ASSETS: { fetch: async () => new Response('app') }, REMINDERS: { idFromName: () => 'id', get: () => ({ fetch: (r: Request | string, init?: RequestInit) => doObj.fetch(typeof r === 'string' ? new Request(r, init) : r) }) } };
    const call = (path: string, body?: unknown) => worker.fetch(new Request('https://app.example' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}), env);

    const { publicKey } = await (await call('/api/push/key')).json() as { publicKey: string };
    expect(fromB64url(publicKey)).toHaveLength(65);
    expect(await (await call('/')).text()).toBe('app');
    // A app pode estar noutro endereço (cópia em ZIP): os pedidos de outra origem são aceites.
    const pre = await worker.fetch(new Request('https://app.example/api/push/subscribe', { method: 'OPTIONS' }), env);
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect((await call('/api/push/key')).headers.get('Access-Control-Allow-Origin')).toBe('*');

    const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: b64url(await crypto.subtle.exportKey('raw', ua.publicKey)), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) } };
    const hour = localTime('Europe/Lisbon').hour;
    expect((await call('/api/push/subscribe', { subscription: sub, hour: 99, tz: 'Europe/Lisbon' })).status).toBe(400);
    expect((await call('/api/push/subscribe', { subscription: sub, hour, tz: 'Europe/Lisbon', origin: 'https://app.example' })).status).toBe(200);

    const sent: string[] = [];
    let status = 201;
    vi.stubGlobal('fetch', async (u: string, init: RequestInit) => { sent.push(u); expect((init.headers as Record<string, string>).Authorization).toMatch(/^vapid t=/); return new Response(null, { status }); });
    await doObj.fetch(new Request('https://reminders/cron'));
    expect(sent).toEqual(['https://push.example/abc']);
    await doObj.fetch(new Request('https://reminders/cron'));
    expect(sent).toHaveLength(1); // uma vez por dia

    // Estudou hoje: no dia seguinte à mesma hora continua a receber; hoje não volta a receber.
    expect((await call('/api/push/studied', { endpoint: sub.endpoint, date: localTime('Europe/Lisbon').date })).status).toBe(200);
    // Teste manual.
    const t = await (await call('/api/push/test', { endpoint: sub.endpoint })).json() as { ok: boolean };
    expect(t.ok).toBe(true);
    // Inscrição que já não existe (410): é apagada.
    status = 410;
    await call('/api/push/test', { endpoint: sub.endpoint });
    expect([...storage.m.keys()].filter((k) => k.startsWith('sub:'))).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
