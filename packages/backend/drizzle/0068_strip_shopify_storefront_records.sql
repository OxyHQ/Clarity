-- oxy:deploy-phase=post
-- oxy:statement-timeout=900s
-- Clarity keeps, of a Shopify storefront product, only its name, price and
-- availability (and its variants'), with the ids that tie it to its source: the
-- merchant's photos and descriptions are theirs, and are not stored
-- (search/products/feeds/providers.ts, `shopifyProductDocument`). The poller
-- already writes only that; this purges what earlier polls stored beyond it:
-- every `images`, `image`, `body_html`, option, tag and variant `featured_image`
-- in clarity_product_feed_records, and the store description in
-- clarity_product_feeds.meta.
--
-- It rewrites each `shopify_storefront` record to exactly the shape the poller
-- writes (`id`, `title`, `handle`, `updated_at`, and `variants` of `id`, `title`,
-- `price`, `compare_at_price`, `available`; absent and null fields omitted) and
-- touches only the rows that differ, so re-running it is a no-op. `content_hash`
-- and `changed_at` are left as they were: the next walk of a store finds the
-- hash differs, stores the same payload through the poller, and moves `changed_at`
-- once, which is true — the document did change. `steam_store` is untouched.
--
-- `post`: the image still serving before the rollout keeps writing whole product
-- objects, so this runs once the new one is healthy and no previous image is
-- serving. The rewrite leaves the old row versions (and their TOAST) for
-- autovacuum to reclaim.
WITH "clean" AS (
  SELECT
    r."feed_id",
    r."external_id",
    jsonb_build_object(
      'variants',
      COALESCE(
        (
          SELECT jsonb_agg(
            jsonb_strip_nulls(jsonb_build_object(
              'id', v."value" -> 'id',
              'title', v."value" -> 'title',
              'price', v."value" -> 'price',
              'compare_at_price', v."value" -> 'compare_at_price',
              'available', v."value" -> 'available'
            ))
            ORDER BY v."ordinality"
          )
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(r."payload" -> 'variants') = 'array'
              THEN r."payload" -> 'variants'
              ELSE '[]'::jsonb
            END
          ) WITH ORDINALITY AS v("value", "ordinality")
          WHERE jsonb_typeof(v."value") = 'object'
        ),
        '[]'::jsonb
      )
    ) || jsonb_strip_nulls(jsonb_build_object(
      'id', r."payload" -> 'id',
      'title', r."payload" -> 'title',
      'handle', r."payload" -> 'handle',
      'updated_at', r."payload" -> 'updated_at'
    )) AS "payload"
  FROM "clarity_product_feed_records" AS r
  JOIN "clarity_product_feeds" AS f ON f."id" = r."feed_id"
  WHERE f."kind" = 'shopify_storefront'
    AND jsonb_typeof(r."payload") = 'object'
)
UPDATE "clarity_product_feed_records" AS r
SET "payload" = "clean"."payload"
FROM "clean"
WHERE r."feed_id" = "clean"."feed_id"
  AND r."external_id" = "clean"."external_id"
  AND r."payload" IS DISTINCT FROM "clean"."payload";
--> statement-breakpoint
UPDATE "clarity_product_feeds" AS f
SET "meta" = jsonb_strip_nulls(jsonb_build_object(
  'name', f."meta" -> 'name',
  'currency', f."meta" -> 'currency',
  'country', f."meta" -> 'country',
  'domain', f."meta" -> 'domain',
  'url', f."meta" -> 'url'
))
WHERE f."kind" = 'shopify_storefront'
  AND jsonb_typeof(f."meta") = 'object'
  AND f."meta" IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object(
    'name', f."meta" -> 'name',
    'currency', f."meta" -> 'currency',
    'country', f."meta" -> 'country',
    'domain', f."meta" -> 'domain',
    'url', f."meta" -> 'url'
  ));
