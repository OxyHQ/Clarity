/**
 * Every address the app has a screen for, as Expo Router names the files under
 * `app/` without their `(group)` folders. The Worker answers anything else with a
 * 404. `__tests__/seo.test.js` fails when this list and `app/` disagree.
 */
export const APP_ROUTES = [
  '/',
  '/c/[id]',
  '/discover',
  '/finance',
  '/forgot-password',
  '/history',
  '/jobs',
  '/jobs/[id]',
  '/notifications',
  '/reset-password',
  '/settings',
  '/settings/billing',
  '/settings/experience',
  '/settings/feedback',
  '/settings/general',
  '/shopping',
  '/shopping/[id]',
  '/subscribe',
];

/** The address without `(group)` folders or a trailing slash: `/(app)/jobs/` is `/jobs`. */
export function screenPath(pathname) {
  const segments = pathname.split('/').filter((s) => s && !/^\(.+\)$/.test(s));
  return `/${segments.join('/')}`;
}

export function isAppRoute(pathname) {
  const segments = screenPath(pathname).split('/');
  return APP_ROUTES.some((route) => {
    const expected = route.split('/');
    return (
      expected.length === segments.length &&
      expected.every((part, i) =>
        part.startsWith('[') ? segments[i] !== '' : part === segments[i],
      )
    );
  });
}
