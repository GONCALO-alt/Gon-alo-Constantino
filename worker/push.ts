/**
 * Web Push sem bibliotecas nem serviços pagos: só WebCrypto (funciona no Worker da Cloudflare e no Node).
 * - VAPID (RFC 8292): o servidor identifica-se com um par de chaves P-256 que o próprio Worker cria e guarda.
 * - Encriptação da mensagem (RFC 8291, «aes128gcm»): só o telemóvel que se inscreveu a consegue ler.
 */

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidKeys {
  /** Chave pública em bruto (65 bytes), base64url — é a que o navegador recebe. */
  publicKey: string;
  /** Chave privada em JWK (fica só no armazenamento do Worker). */
  privateJwk: JsonWebKey;
}

const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export async function generateVapidKeys(): Promise<VapidKeys> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey('raw', kp.publicKey);
  return { publicKey: b64url(raw), privateJwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
}

/** Cabeçalho Authorization de VAPID para o serviço de push de `endpoint`. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Encripta `payload` para a inscrição (corpo de um pedido com Content-Encoding: aes128gcm). */
export async function encryptPayload(sub: PushSubscriptionJSON, payload: string, salt = crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = fromB64url(sub.keys.p256dh);
  const auth = fromB64url(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, secret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** Envia uma notificação. Devolve o código HTTP do serviço de push (404/410 = inscrição já não existe). */
export async function sendPush(sub: PushSubscriptionJSON, payload: string, keys: VapidKeys, subject: string): Promise<number> {
  const body = await encryptPayload(sub, payload);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(sub.endpoint, keys, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(12 * 3600),
      Urgency: 'normal',
    },
    body,
  });
  return res.status;
}

/** Hora e data locais num fuso horário (ex.: «Europe/Amsterdam»). */
export function localTime(tz: string, now = new Date()): { hour: number; date: string } {
  let zone = tz;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: zone }); } catch { zone = 'UTC'; }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}` };
}

export interface Reminder {
  subscription: PushSubscriptionJSON;
  /** Hora local do lembrete (0–23). */
  hour: number;
  tz: string;
  /** Endereço da app (para o «sub» de VAPID e para abrir a app). */
  origin: string;
  /** Último dia (local) em que estudou / em que recebeu lembrete. */
  studied?: string;
  sent?: string;
}

/** Deve receber o lembrete agora? Só à hora escolhida, uma vez por dia, e só se ainda não estudou hoje. */
export function isDue(r: Reminder, now = new Date()): { due: boolean; date: string } {
  const { hour, date } = localTime(r.tz, now);
  return { due: hour === r.hour && r.sent !== date && r.studied !== date, date };
}

const MESSAGES = [
  { title: '🇳🇱 Hora do neerlandês!', body: 'Uma lição curta chega para hoje. Tot straks!' },
  { title: 'Goedenavond! 👋', body: 'Cinco minutos de neerlandês? A próxima lição está à sua espera.' },
  { title: '🦉 Klaar voor vandaag?', body: 'Pronto para hoje? Uma lição e já está.' },
  { title: '🌷 Even oefenen?', body: 'Que tal praticar um pouco? Cada dia conta.' },
];

export function reminderMessage(date: string, url: string): string {
  const day = Number(date.slice(-2)) || 0;
  return JSON.stringify({ ...MESSAGES[day % MESSAGES.length]!, url });
}
