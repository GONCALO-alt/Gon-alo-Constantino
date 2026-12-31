/**
 * Lembretes de estudo: notificações enviadas pelo Worker da Cloudflare (worker/index.ts).
 * Só funcionam na app publicada na Cloudflare; no iPhone, só com a app no ecrã principal (iOS 16.4+).
 * Enviado ao servidor: a inscrição de notificações do navegador, a hora escolhida, o fuso horário
 * e o dia em que estudou (para não lembrar quem já estudou). Mais nada.
 */
import { APP_CONFIG } from '../config/app.ts';
import { isIOS, isStandalone } from './offline.ts';

/** Endereço do servidor: o da própria app se tiver um; senão, o servidor configurado (dutchpatch). */
let base: string | null = null;
async function hasServer(prefix: string): Promise<boolean> {
  try {
    const res = await fetch(`${prefix}api/push/key`, { cache: 'no-store' });
    return res.ok && (res.headers.get('content-type') ?? '').includes('json');
  } catch { return false; }
}
async function serverBase(): Promise<string | null> {
  if (base !== null) return base;
  if (await hasServer('')) base = '';
  else if (APP_CONFIG.pushServer && await hasServer(APP_CONFIG.pushServer.replace(/\/?$/, '/'))) base = APP_CONFIG.pushServer.replace(/\/?$/, '/');
  return base;
}

export type PushSupport = 'ok' | 'install' | 'browser' | 'server';

const b64ToBytes = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(((await serverBase()) ?? '') + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** O que falta para os lembretes funcionarem neste dispositivo. */
export async function pushSupport(): Promise<PushSupport> {
  if (typeof window === 'undefined') return 'browser';
  if (isIOS() && !isStandalone()) return 'install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'browser';
  return (await serverBase()) === null ? 'server' : 'ok';
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Liga os lembretes para a hora `hour` (pede autorização para notificações). Devolve uma mensagem de erro ou null. */
export async function enableReminders(hour: number): Promise<string | null> {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'As notificações não foram autorizadas. Pode autorizá-las nas definições do telemóvel (Notificações → DutchPath).';
  const { publicKey } = await (await fetch(`${(await serverBase()) ?? ''}api/push/key`, { cache: 'no-store' })).json() as { publicKey: string };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  const res = await post('api/push/subscribe', {
    subscription: sub.toJSON(), hour, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, origin: location.origin,
  });
  return res.ok ? null : 'Não foi possível ligar os lembretes. Tente outra vez com internet.';
}

export async function disableReminders(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await post('api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** Envia já uma notificação de teste. */
export async function testReminder(): Promise<boolean> {
  const sub = await currentSubscription();
  if (!sub) return false;
  const res = await post('api/push/test', { endpoint: sub.endpoint }).catch(() => null);
  return !!res?.ok && !!((await res.json().catch(() => ({}))) as { ok?: boolean }).ok;
}

/** Já estudou hoje: o lembrete de hoje não é enviado. Sem internet ou sem lembretes, não faz nada. */
export async function markStudiedToday(date: string): Promise<void> {
  try {
    const sub = await currentSubscription();
    if (sub) await post('api/push/studied', { endpoint: sub.endpoint, date });
  } catch { /* sem internet: não faz mal */ }
}

/**
 * Teste local: pede autorização (se ainda não houver) e mostra já uma notificação neste dispositivo,
 * sem passar pelo servidor. Devolve uma mensagem para o aluno.
 */
export async function localTestNotification(): Promise<string> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return isIOS() && !isStandalone()
      ? 'No iPhone, as notificações só funcionam com a app no ecrã principal: abra a app a partir do ícone.'
      : 'Este navegador não suporta notificações.';
  }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return 'As notificações estão bloqueadas. Autorize-as em Definições do iPhone → Notificações → DutchPath.';
  const options = { body: 'Funciona! É assim que vão aparecer os lembretes. Tot straks! 👋', icon: 'icons/icon-192.png', tag: 'dutchpath-test' };
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
  try {
    if (!reg) throw new Error('sem service worker');
    await reg.showNotification('🇳🇱 Teste do DutchPath', options);
  } catch {
    // Alguns navegadores (computador) só mostram notificações diretamente pela página.
    new Notification('🇳🇱 Teste do DutchPath', options);
  }
  return 'Notificação de teste mostrada. Se não a viu, confirme que o modo «Não incomodar» está desligado.';
}
