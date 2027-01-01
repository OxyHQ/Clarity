import { Linking, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { ExternalLink } from 'lucide-react-native';

import { Text } from '@/components/ui/text';
import { useTranslation } from '@/hooks/useTranslation';
import { bloomIcon } from '@/lib/bloom-icon';

/** Gemies' own settings, where the person manages what is Gemies' and not Clarity's. */
const ALIA_SETTINGS = {
  usage: 'https://gemies.ai/settings/usage',
  memory: 'https://gemies.ai/settings/memory',
  security: 'https://gemies.ai/settings/security',
} as const;

/**
 * Clarity's assistant is a gemie: the person's credits and usage, what Gemies
 * remembers and the agent audit are Gemies', managed in Gemies. This is the way there.
 */
export function AliaSettingsLinks() {
  const { t } = useTranslation();
  return (
    <View className="border border-border rounded-xl p-3 gap-3">
      <View className="gap-1">
        <Text className="text-sm font-semibold text-foreground">{t('settings.alia.title')}</Text>
        <Text className="text-xs text-muted-foreground">{t('settings.alia.description')}</Text>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {(Object.keys(ALIA_SETTINGS) as (keyof typeof ALIA_SETTINGS)[]).map((key) => (
          <Button
            key={key}
            appearance="outline"
            tone="neutral"
            size="sm"
            trailingIcon={bloomIcon(ExternalLink)}
            onPress={() => void Linking.openURL(ALIA_SETTINGS[key])}
          >
            {t(`settings.alia.${key}`)}
          </Button>
        ))}
      </View>
    </View>
  );
}
