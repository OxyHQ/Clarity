import { useState, useEffect } from 'react';
import { Linking, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Zap, Clock, CreditCard, Lock } from 'lucide-react-native';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@oxy.so/bloom/button';
import { UsageLimitError } from '@gemies/sdk';
import { useTranslation } from '@/hooks/useTranslation';

interface UsageLimitDialogProps {
  /** The conversation's last error; only a usage limit opens the dialog. */
  error: unknown;
  onDismiss: () => void;
}

/** Gemies' credits page: the turn is paid by the person's own Gemies credits. */
const ALIA_CREDITS_URL = 'https://gemies.ai/settings/usage';

/** Hermes can break `instanceof` for Error subclasses, so the name is checked too. */
function usageLimitOf(error: unknown): UsageLimitError | null {
  if (error instanceof UsageLimitError) return error;
  if (error instanceof Error && error.name === 'UsageLimitError' && 'details' in error) {
    return error as UsageLimitError;
  }
  return null;
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function UsageLimitDialog({ error: anyError, onDismiss }: UsageLimitDialogProps) {
  const error = usageLimitOf(anyError);
  const router = useRouter();
  const { t } = useTranslation();
  const [countdown, setCountdown] = useState(0);

  useEffect(() => {
    if (!error?.details.retryAfterSeconds) {
      setCountdown(0);
      return;
    }
    setCountdown(error.details.retryAfterSeconds);
    const interval = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [error]);

  if (!error) return null;

  const isCredits = error.isCreditsError;
  const isModelAccess = error.isModelAccessError;
  const showUpgrade = error.shouldShowUpgrade;

  const handleUpgrade = () => {
    onDismiss();
    router.push('/(biglayout)/subscribe');
  };

  const handleBuyCredits = () => {
    onDismiss();
    void Linking.openURL(ALIA_CREDITS_URL);
  };

  // Title
  let title: string;
  if (isModelAccess) {
    title = t('usageLimit.modelLockedTitle');
  } else if (isCredits) {
    title = t('usageLimit.outOfCreditsTitle');
  } else if (showUpgrade) {
    title = t('usageLimit.limitReachedTitle');
  } else {
    title = t('usageLimit.slowDownTitle');
  }

  // Description
  let description: string;
  if (isModelAccess) {
    description = t('usageLimit.modelLockedDesc');
  } else if (isCredits) {
    description = t('usageLimit.outOfCreditsDescription');
  } else if (showUpgrade) {
    description = t('usageLimit.limitReachedDescription');
  } else {
    description =
      countdown > 0
        ? t('usageLimit.slowDownDescription', { time: formatCountdown(countdown) })
        : t('usageLimit.slowDownGeneric');
  }

  return (
    <Dialog open={!!error} onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent closeButton={true}>
        <DialogHeader>
          <View className="items-center mb-3">
            {isModelAccess ? (
              <View className="w-12 h-12 rounded-full bg-purple-100 dark:bg-purple-900/30 items-center justify-center">
                <Lock size={24} className="text-purple-500" />
              </View>
            ) : isCredits ? (
              <View className="w-12 h-12 rounded-full bg-orange-100 dark:bg-orange-900/30 items-center justify-center">
                <CreditCard size={24} className="text-orange-500" />
              </View>
            ) : showUpgrade ? (
              <View className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 items-center justify-center">
                <Zap size={24} className="text-blue-500" />
              </View>
            ) : (
              <View className="w-12 h-12 rounded-full bg-yellow-100 dark:bg-yellow-900/30 items-center justify-center">
                <Clock size={24} className="text-yellow-500" />
              </View>
            )}
          </View>
          <DialogTitle className="text-center">{title}</DialogTitle>
          <DialogDescription className="text-center">{description}</DialogDescription>
        </DialogHeader>

        <DialogFooter className="justify-center">
          {isModelAccess ? (
            <>
              <Button onPress={handleUpgrade} style={{ flex: 1 }}>
                {t('usageLimit.upgradePlan')}
              </Button>
              <Button appearance="outline" tone="neutral" onPress={onDismiss} style={{ flex: 1 }}>
                {t('usageLimit.gotIt')}
              </Button>
            </>
          ) : isCredits ? (
            <>
              <Button onPress={handleBuyCredits} style={{ flex: 1 }}>
                {t('usageLimit.buyCredits')}
              </Button>
              <Button appearance="outline" tone="neutral" onPress={onDismiss} style={{ flex: 1 }}>
                {t('usageLimit.gotIt')}
              </Button>
            </>
          ) : showUpgrade ? (
            <>
              <Button onPress={handleUpgrade} style={{ flex: 1 }}>
                {t('usageLimit.upgradePlan')}
              </Button>
              {countdown > 0 ? (
                <Button appearance="outline" tone="neutral" disabled style={{ flex: 1 }}>
                  {t('usageLimit.tryAgainIn', { time: formatCountdown(countdown) })}
                </Button>
              ) : (
                <Button appearance="outline" tone="neutral" onPress={onDismiss} style={{ flex: 1 }}>
                  {t('usageLimit.tryAgain')}
                </Button>
              )}
            </>
          ) : (
            <Button appearance="outline" tone="neutral" onPress={onDismiss} style={{ flex: 1 }}>
              {countdown > 0
                ? t('usageLimit.tryAgainIn', { time: formatCountdown(countdown) })
                : t('usageLimit.gotIt')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
