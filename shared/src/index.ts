export * from './types.js';
export * from './schema.js';
export * from './protocol.js';
export * from './canvas.js';
export * from './importers.js';
export * from './ai-context.js';
export * from './text-decoder.js';
export {
  type Transport,
  type TransportConnection,
  type TransportConfig,
  type TransportPeerMessage,
  type TransportPeerMessageType
} from './transport.js';

export const isSafeUrl = (url: string): boolean => {
  if (!url || typeof url !== 'string') return false;
  // Strip ASCII control chars that browsers ignore in URL schemes
  const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return false;
  const lower = cleaned.toLowerCase();
  // Strictly allow http, https, mailto, single-slash relative paths (not protocol-relative //), or anchors
  return (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('mailto:') ||
    (lower.startsWith('/') && !lower.startsWith('//')) ||
    lower.startsWith('#')
  );
};
