# Clarity SDK

External clients use `new ClarityClient({ apiKey })` with a scoped Oxy API key.
API keys retain their external scopes and quotas even when issued for an Oxy app.

Own backend integrations use the shared workload transport:

```ts
import { clarityForOxyService } from '@clarity.surf/sdk/server';

const clarity = clarityForOxyService(oxyServer);
await clarity.search({ query: 'public information' });
```

`oxyServer` is the caller's existing `OxyServer`. The factory selects Clarity's
recipient audience, `oxy-service:01a0648b-8d73-70ad-8e67-1c07ddc5eb6e`.
Oxy owns workload attestation, bearer refresh, origin restrictions and retries.
No key or scope list belongs in this integration.

Frontend integrations use the current provider's `oxyServices`:

```ts
import { clarityForOxySession } from '@clarity.surf/sdk';

const clarity = clarityForOxySession(oxyServices);
await clarity.experience.list(profileAccountId);
// On the owning component/client's disposal:
clarity.dispose();
```

The linked transport retains session switching and refresh. Do not read or copy
`http.getAccessToken()` or wrap fetch with application-local Authorization logic.
Personal Experience writes still require the authenticated account; workload
identity does not select a person's account. Public and external client APIs
remain available through `ClarityClient`.

The factories are source changes pending release. Deploy the matching Clarity
receiver and Oxy authority API before adopting the service factory in callers.

Public reads need no credential at all. Discover's news is the same for every
reader, so a screen with no reason to identify anyone (a photo frame, a kiosk)
reads it with a client constructed with none:

```ts
import { ClarityClient } from '@clarity.surf/sdk';

const stories = await new ClarityClient().publicNews({ languages: ['es', 'en'], limit: 10 });
const [article] = stories[0]?.articles ?? [];
// article.imageUrl is Clarity's copy of the image; article.imageSeeds, once
// known, are its seed colours (`#rrggbb`, best first) to theme a card with.
```

## Imported posts' link cards

An Oxy app that imports posts (ActivityPub, Bluesky) hands their link cards to Clarity and keeps only the id. A card is
the remote author's description of the link, so it stays that post's: it is read only by its id, only by the app that
stored it, and never becomes or changes Clarity's document for the URL.

```ts
const { id } = await clarity.observeDocument({
  url: 'https://news.example/story',
  title: 'A story',
  description: 'What the remote server said about it.',
  imageUrl: 'https://cdn.remote.example/card.jpg', // stored as given, never fetched
  source: 'activitypub', // or 'atproto'
  subject: 'https://remote.example/users/a/statuses/1', // the post's id or at:// URI
});
const [card] = await clarity.getObservations([id]); // up to 50 ids
await clarity.deleteObservation(id); // post deleted or account erased; succeeds if already gone
```

Storing the same `url` for the same `subject` again answers the same id with the newer card. `sourceImageUrl` is the
address the source declared, not a Clarity copy: do not hotlink it.

## Links in text

Every Oxy app finds links the same way, with no I/O, so a server can run it at write time and an app on every
keystroke: full URLs, `www.` hosts and bare domains (`mention.org`, `go.dev/doc`) whose last label is a real top-level
domain from IANA's root zone. Emails, fediverse handles (`@alice@mastodon.social`), file names (`Node.js`) and the
sentence's punctuation after a link are left alone.

```ts
import { findLinks } from '@clarity.surf/sdk/links';

findLinks('Ya disponible en mention.org.');
// [{ start: 17, end: 28, url: 'mention.org', href: 'https://mention.org', display: 'mention.org' }]
```

`display` is the link as X shows it (no scheme, no `www.`, cut at 28 characters with `…`). An app that scans for its
own entities too composes `linkPatternSource()` into its one alternation and reads a match with `linkFromMatch()`.

Bloom apps use the same logic from the package's `bloom/` folder (`ClaritySDK`, `import ClarityLinks`: `findLinks`,
`clarityLinkAt`, `displayURL`). The TLD list is generated for both by `scripts/generate-link-tlds.mjs`; regenerate and
release when the root zone changes.
