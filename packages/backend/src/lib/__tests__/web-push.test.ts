import webPush from 'web-push';
import { describe, expect, it } from 'vitest';
import { vapidPublicKeyFor } from '../web-push.js';

describe('vapidPublicKeyFor', () => {
  it('derives the public key web-push generated beside the private key', () => {
    const keys = webPush.generateVAPIDKeys();
    expect(vapidPublicKeyFor(keys.privateKey)).toBe(keys.publicKey);
  });

  it('refuses something that is not a P-256 private key', () => {
    expect(() => vapidPublicKeyFor('not-a-key')).toThrow();
  });
});
