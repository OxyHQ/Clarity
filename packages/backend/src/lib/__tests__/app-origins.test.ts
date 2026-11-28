import { describe, expect, it } from 'vitest';
import { CLARITY_APP_ORIGINS, EXPERIENCE_APP_ORIGINS } from '../app-origins.js';

describe('app origins', () => {
  it("admits both of Mention's web hosts to Experience", () => {
    expect(EXPERIENCE_APP_ORIGINS).toEqual(
      expect.arrayContaining(['https://mention.earth', 'https://mention.org']),
    );
  });

  it("keeps Mention's hosts out of Clarity's own surfaces", () => {
    expect(CLARITY_APP_ORIGINS).not.toContain('https://mention.earth');
    expect(CLARITY_APP_ORIGINS).not.toContain('https://mention.org');
  });
});
