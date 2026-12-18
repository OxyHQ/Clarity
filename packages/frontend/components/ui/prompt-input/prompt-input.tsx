import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Pressable, type TextInputInstance } from 'react-native';
import { KeyboardAvoidingView } from '@/lib/keyboard';
import { Maximize2, Minimize2 } from 'lucide-react-native';
import { Button } from '@oxy.so/bloom/button';
import { cn } from '@/lib/utils';
import { bloomIcon } from '@/lib/bloom-icon';
import { PromptInputContext, type Attachment } from './context';
import { PromptInputTextarea } from './textarea';
import { PromptInputMicButton } from './mic-button';
import { PromptInputAutocomplete } from './autocomplete';
import { PromptInputAttachments } from './attachments';
import { PromptInputSubmitButton } from './submit-button';
import { PromptInputAddMenu } from './add-menu';
import { useTranslation } from '@/hooks/useTranslation';

export type PromptInputProps = {
  isLoading?: boolean;
  value?: string;
  onValueChange?: (value: string) => void;
  maxHeight?: number;
  onSubmit?: () => void;
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  onImagePaste?: (files: File[]) => void;
  // Simple mode props (when no children)
  placeholder?: string;
  autocomplete?: boolean;
  autocompletePosition?: 'top' | 'bottom';
  // Shows the add menu as a standalone button to the left of the input box
  leadingAddMenu?: boolean;
  // Custom left-side actions (replaces default add menu in the actions bar)
  actionsLeft?: React.ReactNode;
  // Custom right-side actions (placed before mic + submit buttons)
  actionsRight?: React.ReactNode;
  // Submit button props
  onStop?: () => void;
  emptyAction?: React.ReactNode;
  // Controlled attachments (optional — uses internal state if omitted)
  attachments?: Attachment[];
  onAddAttachment?: (attachment: Attachment) => void;
  onRemoveAttachment?: (id: string) => void;
  onUpdateAttachment?: (id: string, updates: Partial<Attachment>) => void;
  /** When true, skip the inner KeyboardAvoidingView (use when an outer KeyboardStickyView already handles keyboard). */
  disableKeyboardAvoidance?: boolean;
} & Omit<React.ComponentProps<typeof View>, 'children'>;

export function PromptInput({
  className,
  isLoading = false,
  maxHeight = 240,
  value,
  onValueChange,
  onSubmit,
  children,
  disabled = false,
  onImagePaste,
  placeholder,
  autocomplete = false,
  autocompletePosition = 'top',
  leadingAddMenu = false,
  actionsLeft,
  actionsRight,
  onStop,
  emptyAction,
  attachments: controlledAttachments,
  onAddAttachment,
  onRemoveAttachment,
  onUpdateAttachment,
  disableKeyboardAvoidance = false,
  ...props
}: PromptInputProps) {
  const { t } = useTranslation();
  const [internalValue, setInternalValue] = useState(value || '');
  const [currentHeight, setCurrentHeight] = useState(44);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const [handleCompletionKey, setHandleCompletionKey] = useState<((key: string) => boolean) | null>(
    null,
  );
  const updateHandleCompletionKey = useCallback((handler: ((key: string) => boolean) | null) => {
    setHandleCompletionKey(() => handler);
  }, []);
  const textareaRef = useRef<TextInputInstance>(null);

  // Internal attachment state (used when no controlled props)
  const [internalAttachments, setInternalAttachments] = useState<Attachment[]>([]);
  const attachments = controlledAttachments ?? internalAttachments;

  const addAttachment = useCallback(
    (a: Attachment) => {
      if (onAddAttachment) {
        onAddAttachment(a);
      } else {
        setInternalAttachments((prev) => [...prev, a]);
      }
    },
    [onAddAttachment],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      if (onRemoveAttachment) {
        onRemoveAttachment(id);
      } else {
        setInternalAttachments((prev) => prev.filter((a) => a.id !== id));
      }
    },
    [onRemoveAttachment],
  );

  const updateAttachment = useCallback(
    (id: string, updates: Partial<Attachment>) => {
      if (onUpdateAttachment) {
        onUpdateAttachment(id, updates);
      } else {
        setInternalAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, ...updates } : a)));
      }
    },
    [onUpdateAttachment],
  );

  const handleChange = (newValue: string) => {
    setInternalValue(newValue);
    onValueChange?.(newValue);
  };

  const handleSubmit = () => {
    onSubmit?.();
    if (showFullscreen) setShowFullscreen(false);
  };

  useEffect(() => {
    if (!showFullscreen) setCurrentHeight(44);
  }, [showFullscreen]);

  const showExpandIcon = currentHeight > 100;
  const isSimpleMode = !children;

  const currentValue = value ?? internalValue;
  const currentSetValue = onValueChange ?? handleChange;
  const contextValue = useMemo(
    () => ({
      isLoading,
      value: currentValue,
      setValue: currentSetValue,
      maxHeight,
      onSubmit: handleSubmit,
      disabled,
      textareaRef,
      currentHeight,
      setCurrentHeight,
      isFullscreen: showFullscreen,
      onImagePaste,
      attachments,
      addAttachment,
      removeAttachment,
      updateAttachment,
      handleCompletionKey,
      setHandleCompletionKey: updateHandleCompletionKey,
    }),
    [
      isLoading,
      currentValue,
      currentSetValue,
      maxHeight,
      handleSubmit,
      disabled,
      currentHeight,
      showFullscreen,
      onImagePaste,
      attachments,
      addAttachment,
      removeAttachment,
      updateAttachment,
      handleCompletionKey,
      updateHandleCompletionKey,
    ],
  );

  const content = isSimpleMode ? (
    <>
      <PromptInputAttachments />
      <View className="px-3">
        {/* Input area spanning full width */}
        <View className="overflow-hidden relative flex h-full pb-2 ml-2 mt-1">
          <View className="w-full" style={{ minHeight: 48 }}>
            <PromptInputTextarea
              placeholder={placeholder}
              className="min-h-[44px] text-base bg-transparent border-0 shadow-none"
            />
          </View>
        </View>
        {/* Actions row */}
        <View className="flex-row items-center justify-between gap-2 mt-1.5 mb-1">
          <View className="flex-row items-center gap-1.5 flex-1 min-w-0">
            {actionsLeft ?? <PromptInputAddMenu />}
          </View>
          <View className="flex-row items-center gap-1.5">
            {actionsRight}
            <PromptInputMicButton />
            <PromptInputSubmitButton
              isLoading={isLoading}
              onStop={onStop}
              emptyAction={emptyAction}
            />
          </View>
        </View>
      </View>
    </>
  ) : (
    children
  );

  const inputBox = (
    <Pressable
      onPress={() => {
        if (!disabled) textareaRef.current?.focus();
      }}
      disabled={disabled}
    >
      <View
        className={cn(
          'rounded-[24px] border border-border bg-background relative overflow-hidden',
          disabled && 'opacity-60',
          className,
        )}
        {...props}
      >
        {showExpandIcon && !disabled && (
          <Button
            appearance="plain"
            tone="neutral"
            iconOnly
            size={28}
            iconSize={16}
            icon={bloomIcon(Maximize2)}
            onPress={() => setShowFullscreen(true)}
            accessibilityLabel={t('actions.expand')}
            style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}
          />
        )}
        {content}
      </View>
    </Pressable>
  );

  return (
    <PromptInputContext.Provider value={contextValue}>
      {autocomplete && autocompletePosition === 'top' && !leadingAddMenu && (
        <PromptInputAutocomplete position="top" />
      )}

      {(() => {
        const Wrapper = disableKeyboardAvoidance ? View : KeyboardAvoidingView;
        const wrapperProps = disableKeyboardAvoidance ? {} : { behavior: 'padding' as const };
        return (
          <Wrapper {...wrapperProps}>
            {leadingAddMenu ? (
              <View className="flex-row items-end gap-2">
                <PromptInputAddMenu outlined />
                <View className="flex-1">
                  {autocomplete && autocompletePosition === 'top' && (
                    <PromptInputAutocomplete position="top" />
                  )}
                  {inputBox}
                  {autocomplete && autocompletePosition === 'bottom' && (
                    <PromptInputAutocomplete position="bottom" />
                  )}
                </View>
              </View>
            ) : (
              inputBox
            )}
          </Wrapper>
        );
      })()}

      {autocomplete && autocompletePosition === 'bottom' && !leadingAddMenu && (
        <PromptInputAutocomplete position="bottom" />
      )}

      {showFullscreen && (
        <View className="fixed inset-0 z-[9998] bg-background">
          <Button
            appearance="plain"
            tone="neutral"
            iconOnly
            size={36}
            iconSize={20}
            icon={bloomIcon(Minimize2)}
            onPress={() => setShowFullscreen(false)}
            accessibilityLabel={t('actions.collapse')}
            style={{ position: 'absolute', top: 16, right: 16, zIndex: 50 }}
          />
          <View className="flex-1 flex-col">{content}</View>
        </View>
      )}
    </PromptInputContext.Provider>
  );
}
