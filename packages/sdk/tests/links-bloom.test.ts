import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { LINK_TLDS } from '../src/linkTlds.generated.js';

describe('the Bloom package', () => {
  it('reads the same TLD list as the TypeScript SDK', () => {
    const bloom = readFileSync(
      join(__dirname, '..', 'bloom', 'lib', 'clarity-links', 'LinkTlds.bloom'),
      'utf8',
    );
    const list = bloom.match(/public let clarityLinkTLDs = "([a-z ]+)"/)?.[1];
    expect(list).toBe(LINK_TLDS);
  });
});
