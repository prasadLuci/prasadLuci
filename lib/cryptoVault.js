import crypto from 'node:crypto';

/**
 * Server-side AES-256-GCM vault for Delta Exchange API credentials.
 * - Never exposes raw API secrets to browser clients.
 * - Uses process.env.VAULT_ENCRYPTION_KEY when set (persistent encrypted mode).
 * - Otherwise derives an ephemeral CSPRNG master key in memory (session-encrypted mode)
 *   so secrets are never written plaintext or encrypted with a hardcoded key.
 */
const ENV_KEY = process.env.VAULT_ENCRYPTION_KEY || '';
const PERSISTENT_MODE = Boolean(ENV_KEY && ENV_KEY.length >= 16);
const MASTER_KEY = PERSISTENT_MODE
  ? crypto.scryptSync(ENV_KEY, 'deltaforge-vault-v1', 32)
  : crypto.randomBytes(32);

export function getVaultPersistenceMode() {
  return PERSISTENT_MODE ? 'encrypted_persistent' : 'encrypted_session_memory';
}

export function maskApiKey(key = '') {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function encryptSecret(plaintext, aad = null) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const hasAad = typeof aad === 'string' && aad.length > 0;
  if (hasAad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: authTag.toString('base64'),
    ct: encrypted.toString('base64'),
    v: hasAad ? 2 : 1,
  };
}

export function decryptSecret(envelope, aad = null) {
  if (!envelope || !envelope.iv || !envelope.tag || !envelope.ct) {
    throw new Error('Malformed encrypted credential envelope.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', MASTER_KEY, Buffer.from(envelope.iv, 'base64'));
  if (envelope.v === 2) {
    if (typeof aad !== 'string' || !aad.length) {
      throw new Error('Missing AAD context for v2 encrypted credential envelope.');
    }
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ct, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}
