/**
 * Web Push — VAPID-based browser push notifications.
 *
 * One secret enables it: `VAPID_PRIVATE_KEY` (the raw 32-byte P-256 key,
 * base64url, as `web-push generate-vapid-keys` prints it). The public key is
 * derived from it, and the contact subject is a constant.
 */

import { createECDH } from 'node:crypto';
import webPush from 'web-push';
import { log } from './logger.js';

const VAPID_SUBJECT = 'mailto:contact@clarity.surf';

/** The VAPID public key (uncompressed P-256 point, base64url) of a private key. */
export function vapidPublicKeyFor(privateKey: string): string {
  const raw = Buffer.from(privateKey, 'base64url');
  if (raw.length !== 32) throw new Error('A VAPID private key is 32 bytes, base64url');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(raw);
  return ecdh.getPublicKey().toString('base64url');
}

function configuredPublicKey(): string {
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!privateKey) {
    log.general.warn('VAPID_PRIVATE_KEY not set — web push notifications disabled');
    return '';
  }
  try {
    const publicKey = vapidPublicKeyFor(privateKey);
    webPush.setVapidDetails(VAPID_SUBJECT, publicKey, privateKey);
    log.general.info('Web push VAPID configured');
    return publicKey;
  } catch (error) {
    log.general.error({ err: error }, 'VAPID_PRIVATE_KEY is not a valid key — web push disabled');
    return '';
  }
}

export const VAPID_PUBLIC_KEY = configuredPublicKey();

export { webPush };
