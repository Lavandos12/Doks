export type PeerMessageType =
  | 'challenge'
  | 'response'
  | 'accepted'
  | 'sync'
  | 'awareness'
  | 'relay'
  | 'subscribe'
  | 'unsubscribe'
  | 'attachment-request'
  | 'attachment-chunk'
  | 'attachment-list'
  | 'ping'
  | 'pong';

export interface HandshakeChallenge {
  type: 'challenge';
  nonce: string;
  peerId: string;
  memberName: string;
  version: string;
}

export interface HandshakeResponse {
  type: 'response';
  nonce: string;
  proof: string;
  peerId: string;
  memberName: string;
}

export interface HandshakeAccepted {
  type: 'accepted';
  peerId: string;
}

export interface SyncMessage {
  type: 'sync';
  docName: string;
  data: string; // base64 encoded binary Yjs update / sync message
}

export interface AwarenessMessage {
  type: 'awareness';
  docName: string;
  data: string; // base64 encoded awareness update
}

export interface RelayMessage {
  type: 'relay';
  originPeerId: string;
  docName: string;
  data: string; // base64 encoded Yjs update
  hopCount: number;
}

export interface PingMessage {
  type: 'ping';
  timestamp: number;
}

export interface PongMessage {
  type: 'pong';
  timestamp: number;
}

export interface SubscribeMessage {
  type: 'subscribe';
  docName: string;
}

export interface UnsubscribeMessage {
  type: 'unsubscribe';
  docName: string;
}

export interface AttachmentRequestMessage {
  type: 'attachment-request';
  hash: string;
  chunkIndex: number;
}

export interface AttachmentChunkMessage {
  type: 'attachment-chunk';
  hash: string;
  chunkIndex: number;
  totalChunks: number;
  data: string; // base64
  ext: string;
}

export interface AttachmentListMessage {
  type: 'attachment-list';
  hashes: string[];
}

export type PeerMessage =
  | HandshakeChallenge
  | HandshakeResponse
  | HandshakeAccepted
  | SyncMessage
  | AwarenessMessage
  | RelayMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | AttachmentRequestMessage
  | AttachmentChunkMessage
  | AttachmentListMessage
  | PingMessage
  | PongMessage;

export function encodeMessage(msg: PeerMessage): string {
  return JSON.stringify(msg);
}

export function decodeMessage(raw: string): PeerMessage {
  return JSON.parse(raw);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const NodeBuffer = (globalThis as { Buffer?: { from(input: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (typeof NodeBuffer !== 'undefined') {
    return NodeBuffer.from(bytes).toString('base64');
  }
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    let chunk = '';
    for (let j = 0; j < slice.length; j++) {
      chunk += String.fromCharCode(slice[j]);
    }
    parts.push(chunk);
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const NodeBuffer = (globalThis as { Buffer?: { from(input: string, enc: string): Uint8Array } }).Buffer;
  if (typeof NodeBuffer !== 'undefined') {
    return new Uint8Array(NodeBuffer.from(base64, 'base64'));
  }
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
