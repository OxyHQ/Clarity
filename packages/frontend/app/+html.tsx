import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/**
 * Root HTML component for static rendering
 * This file runs during static rendering in Node.js for SEO optimization
 * Don't wrap your app with Providers here - that should be in _layout.tsx
 */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />

        {/* Viewport and mobile optimization */}
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />

        {/* Security and Performance */}
        <meta httpEquiv="Content-Security-Policy" content="upgrade-insecure-requests" />
        <meta name="referrer" content="origin-when-cross-origin" />
        <meta httpEquiv="Permissions-Policy" content="camera=(), microphone=(), geolocation=()" />

        {/* Primary Meta Tags */}
        <meta name="title" content="Clarity" />
        <meta
          name="description"
          content="Clarity is an AI-powered search engine by Oxy. Get comprehensive answers with cited sources."
        />
        <meta
          name="keywords"
          content="AI chat, AI assistant, chatbot, artificial intelligence, productivity, AI conversation, machine learning, chat AI"
        />

        {/* Open Graph / Facebook Meta Tags for social sharing */}
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://clarity.surf/" />
        <meta property="og:title" content="Clarity" />
        <meta
          property="og:description"
          content="Clarity is an AI-powered search engine by Oxy. Get comprehensive answers with cited sources."
        />
        <meta property="og:image" content="https://clarity.surf/social-image.jpg?v=be2ef7a0dc" />

        {/* Twitter Card Meta Tags */}
        <meta property="twitter:card" content="summary_large_image" />
        <meta property="twitter:url" content="https://clarity.surf/" />
        <meta property="twitter:title" content="Clarity" />
        <meta
          property="twitter:description"
          content="Clarity is an AI-powered search engine by Oxy. Get comprehensive answers with cited sources."
        />
        <meta
          property="twitter:image"
          content="https://clarity.surf/social-image.jpg?v=be2ef7a0dc"
        />

        {/* Startup fallback; Bloom adopts one entry and becomes the runtime owner. */}
        <meta name="theme-color" content="#f9f3ea" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#100e09" media="(prefers-color-scheme: dark)" />

        {/* PWA Manifest */}
        <link rel="manifest" href="/manifest.json" />

        {/* Favicons */}
        <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
        <link rel="icon" type="image/png" sizes="512x512" href="/icon-512.png" />
        <link rel="shortcut icon" href="/icon-192.png" />

        {/* Apple Touch Icons for iOS home screen */}
        <link rel="apple-touch-icon" sizes="180x180" href="/icon-192.png" />
        <link rel="apple-touch-icon" sizes="167x167" href="/icon-192.png" />
        <link rel="apple-touch-icon" sizes="152x152" href="/icon-192.png" />
        <link rel="apple-touch-icon" sizes="120x120" href="/icon-192.png" />

        {/* Apple Mobile Web App */}
        <meta name="apple-mobile-web-app-title" content="Clarity" />

        {/* Disable body scrolling for native-like feel on web */}
        <ScrollViewStyleReset />

        {/* Preconnect to important domains for performance */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />

        {/* JSON-LD Structured Data for SEO */}
        <script
          type="application/ld+json"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static JSON-LD built from literals in this file, no runtime input
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'WebApplication',
              name: 'Clarity',
              url: 'https://clarity.surf',
              description:
                'Clarity is an AI-powered search engine by Oxy. Get comprehensive answers with cited sources.',
              applicationCategory: 'BusinessApplication',
              operatingSystem: 'Web, iOS, Android',
              offers: {
                '@type': 'Offer',
                price: '0',
                priceCurrency: 'USD',
              },
            }),
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
