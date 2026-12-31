/**
 * Configuração da marca. Para mudar o nome, defina VITE_APP_NAME no ficheiro .env
 * (ver .env.example) — não é preciso alterar o código.
 */
export const APP_CONFIG = {
  name: (import.meta.env?.VITE_APP_NAME as string | undefined)?.trim() || 'DutchPath',
  tagline: 'Neerlandês para quem fala português',
  courseLanguage: 'nl-NL',
  interfaceLanguage: 'pt-PT',
  /**
   * Servidor dos lembretes (Worker da Cloudflare). Usado quando a app está noutro endereço
   * (ex.: uma cópia carregada em ZIP, sem servidor). Pode mudar-se com VITE_PUSH_SERVER.
   */
  pushServer: (import.meta.env?.VITE_PUSH_SERVER as string | undefined)?.trim() || 'https://dutchpatch.goncaloconstantino629.workers.dev',
} as const;
