import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { useTranslation } from '@/hooks/useTranslation';
import { MENTION_URL, OXY_URL, PRIVACY_URL, TERMS_URL } from '@/lib/site-links';

/**
 * The links at the foot of the home page. On the web each is a standard anchor
 * that search engines may follow (`rel` is only `noopener`), the same four
 * `worker/document.js` serves before the app loads.
 */
export function SiteFooter() {
  const { t } = useTranslation();
  const links = [
    { key: 'mention', label: t('footer.mention'), href: MENTION_URL },
    { key: 'oxy', label: t('footer.builtByOxy'), href: OXY_URL },
    { key: 'terms', label: t('sidebar.termsOfService'), href: TERMS_URL },
    { key: 'privacy', label: t('sidebar.privacyPolicy'), href: PRIVACY_URL },
  ];
  return (
    <View className="mt-4 mb-8 flex-row flex-wrap items-center justify-center gap-x-2">
      {links.map(({ key, label, href }) => (
        <Button
          key={key}
          appearance="plain"
          href={href}
          target="_blank"
          rel="noopener"
          size="sm"
          linkTone="secondary"
        >
          {label}
        </Button>
      ))}
    </View>
  );
}
