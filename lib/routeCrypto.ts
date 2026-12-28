// Client-side zero-knowledge route encryption using Web Crypto (AES-256-GCM + PBKDF2 SHA-256).
// Raw GPS coordinates are encrypted in the browser before ever leaving the device, so the
// Postgres row stores only ciphertext + salt + IV.

import type { RoutePoint } from './runningMath';

export type EncryptedRouteEnvelope = {
  encrypted: true;
  v: 1;
  salt: string;       // base64 (16 bytes)
  iv: string;         // base64 (12 bytes)
  ciphertext: string; // base64
};

const PBKDF2_ITERATIONS = 100_000;

export function isEncryptedRoute(val: unknown): val is EncryptedRouteEnvelope {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const o = val as Record<string, unknown>;
  return (
    o.encrypted === true &&
    o.v === 1 &&
    typeof o.salt === 'string' &&
    typeof o.iv === 'string' &&
    typeof o.ciphertext === 'string'
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable in this environment (requires HTTPS or localhost).');
  }
  return subtle;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = getSubtle();
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptRoute(
  points: RoutePoint[],
  passphrase: string,
): Promise<EncryptedRouteEnvelope> {
  const cleanPass = passphrase.trim();
  if (!cleanPass) {
    throw new Error('Passphrase is required to encrypt your GPS route.');
  }
  const subtle = getSubtle();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveAesKey(cleanPass, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(points));
  const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext);

  return {
    encrypted: true,
    v: 1,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptRoute(
  envelope: EncryptedRouteEnvelope,
  passphrase: string,
): Promise<RoutePoint[]> {
  const cleanPass = passphrase.trim();
  if (!cleanPass) {
    throw new Error('Incorrect passphrase or corrupted route data');
  }
  try {
    const subtle = getSubtle();
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    const key = await deriveAesKey(cleanPass, salt);
    const plainBuf = await subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource,
    );
    const decoded = JSON.parse(new TextDecoder().decode(plainBuf));
    if (!Array.isArray(decoded)) {
      throw new Error('Invalid route payload');
    }
    return decoded as RoutePoint[];
  } catch {
    throw new Error('Incorrect passphrase or corrupted route data');
  }
}
