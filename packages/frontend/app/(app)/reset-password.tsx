import { useOxy } from '@oxy.so/services/ui/client';
import { useState, useEffect } from 'react';
import { View, Text } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Button } from '@oxy.so/bloom/button';
import { AuthContainer, AuthLogo, AuthInput, AuthError } from '@/components/auth';
import { useApiClient } from '@/lib/api/use-api-client';
import { toast } from '@oxy.so/bloom/toast';
import { useTranslation } from '@/hooks/useTranslation';

export default function ResetPasswordScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { openAccountDialog } = useOxy();
  const { token } = useLocalSearchParams<{ token: string }>();
  const apiClient = useApiClient();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) {
      setError(t('resetPassword.invalidToken'));
    }
  }, [token]);

  const handleResetPassword = async () => {
    setError('');

    if (!password.trim()) {
      const errorMsg = t('resetPassword.enterNewPassword');
      setError(errorMsg);
      toast.error(errorMsg);
      return;
    }

    if (password.length < 8) {
      const errorMsg = t('errors.passwordTooShort');
      setError(errorMsg);
      toast.error(errorMsg);
      return;
    }

    if (password !== confirmPassword) {
      const errorMsg = t('errors.passwordsDoNotMatch');
      setError(errorMsg);
      toast.error(errorMsg);
      return;
    }

    setLoading(true);

    try {
      await apiClient.post('/auth/reset-password', {
        token,
        password,
      });

      toast.success(t('resetPassword.successMessage'));
      router.replace('/');
      openAccountDialog('signin');
    } catch (error: unknown) {
      console.error('Reset password error:', error);
      const err = error as { message?: string };
      const errorMessage = err.message || t('resetPassword.failedToReset');
      setError(errorMessage);

      toast.error(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthContainer>
      <AuthLogo />

      {/* Header */}
      <View className="space-y-2 mb-6">
        <Text className="text-3xl font-bold text-foreground tracking-tight">
          {t('resetPassword.title')}
        </Text>
        <Text className="text-base text-muted-foreground">{t('resetPassword.subtitle')}</Text>
      </View>

      {/* Form */}
      <View className="gap-3">
        <AuthError message={error} />

        <AuthInput
          placeholder={t('resetPassword.newPasswordPlaceholder')}
          value={password}
          onChangeText={(text) => {
            setPassword(text);
            setError('');
          }}
          secureTextEntry
          editable={!loading && !!token}
        />

        <AuthInput
          placeholder={t('resetPassword.confirmPasswordPlaceholder')}
          value={confirmPassword}
          onChangeText={(text) => {
            setConfirmPassword(text);
            setError('');
          }}
          secureTextEntry
          editable={!loading && !!token}
          onSubmitEditing={handleResetPassword}
        />

        <Button
          size="lg"
          onPress={handleResetPassword}
          disabled={loading || !password || !confirmPassword || !token}
          loading={loading}
          style={{ marginTop: 12 }}
        >
          {t('resetPassword.resetButton')}
        </Button>
      </View>
    </AuthContainer>
  );
}
