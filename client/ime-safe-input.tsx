import { TextInput as PaseoTextInput } from "@getpaseo/plugin/client/ui";
import { type MutableRefObject, useEffect, useRef } from "react";
import { TextInput as RNTextInput, type TextInputProps } from "react-native";
import { computeNonEmptyTransition } from "../shared/ime-input";

const HostTextInput = typeof PaseoTextInput === "function" ? PaseoTextInput : RNTextInput;

export { computeNonEmptyTransition };

export interface ImeSafeTextInputProps
  extends Omit<TextInputProps, "value" | "defaultValue" | "onChangeText"> {
  /** Initial text applied ONLY when `resetKey` changes (never pushed back on every keystroke). */
  initialValue: string;
  /** Increment/change ONLY when switching target blocks or clearing/prefilling programmatically. */
  resetKey: string | number;
  /** Optional ref kept synchronously up-to-date with the native input buffer. */
  valueRef?: MutableRefObject<string>;
  /** Fires ONLY when `Boolean(text.trim())` flips between empty and non-empty. */
  onNonEmptyChange?: (nonEmpty: boolean) => void;
  /** Optional live change callback (input stays uncontrolled so Android IME is never clobbered). */
  onValueChange?: (text: string) => void;
}

/**
 * Uncontrolled TextInput wrapper safe for Android CJK / Pinyin IMEs on React Native Fabric.
 *
 * Passing a controlled `value` prop to `<TextInput>` on Android causes Fabric's asynchronous
 * JS->UI reconciliation (`ReactEditText.maybeSetTextFromState`) to overwrite the native
 * `SpannableStringBuilder` while the IME is composing or right after mid-sentence deletions,
 * jumping the cursor and scrambling or dropping characters. Using `defaultValue` + `key={resetKey}`
 * lets Android `EditText` own cursor and IME composition state cleanly.
 */
export function ImeSafeTextInput({
  initialValue,
  resetKey,
  valueRef,
  onNonEmptyChange,
  onValueChange,
  autoCorrect = false,
  ...rest
}: ImeSafeTextInputProps) {
  const lastNonEmptyRef = useRef(initialValue.trim().length > 0);
  const appliedResetKeyRef = useRef<string | number>(resetKey);
  const onNonEmptyRef = useRef(onNonEmptyChange);
  const onValueRef = useRef(onValueChange);
  onNonEmptyRef.current = onNonEmptyChange;
  onValueRef.current = onValueChange;

  useEffect(() => {
    if (appliedResetKeyRef.current !== resetKey) {
      appliedResetKeyRef.current = resetKey;
      if (valueRef) valueRef.current = initialValue;
      const nextNonEmpty = initialValue.trim().length > 0;
      if (nextNonEmpty !== lastNonEmptyRef.current) {
        lastNonEmptyRef.current = nextNonEmpty;
        onNonEmptyRef.current?.(nextNonEmpty);
      }
    }
  }, [resetKey, initialValue, valueRef]);

  return (
    <HostTextInput
      key={String(resetKey)}
      {...rest}
      defaultValue={initialValue}
      autoCorrect={autoCorrect}
      onChangeText={(next) => {
        if (valueRef) valueRef.current = next;
        onValueRef.current?.(next);
        const flipped = computeNonEmptyTransition(lastNonEmptyRef.current, next);
        if (flipped !== null) {
          lastNonEmptyRef.current = flipped;
          onNonEmptyRef.current?.(flipped);
        }
      }}
    />
  );
}
