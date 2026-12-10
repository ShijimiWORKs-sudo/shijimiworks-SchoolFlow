import type { ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from "react-native";

export const palette = {
  ink: "#183D38",
  green: "#205F54",
  muted: "#61736D",
  background: "#F5F6F0",
  surface: "#FFFFFF",
  border: "#D9E2D9",
  light: "#E9F0E6",
  amber: "#806020",
  amberLight: "#FCF3E2",
  danger: "#A32F34",
  dangerLight: "#FFF0EF",
};
export function Copy({ children, style, ...props }: TextProps) {
  return (
    <Text allowFontScaling {...props} style={[ui.copy, style]}>
      {children}
    </Text>
  );
}
export function Heading({
  children,
  level = 1,
  testID,
}: {
  children: ReactNode;
  level?: 1 | 2 | 3;
  testID?: string;
}) {
  return (
    <Copy
      accessibilityRole="header"
      testID={testID}
      style={level === 1 ? ui.h1 : level === 2 ? ui.h2 : ui.h3}
    >
      {children}
    </Copy>
  );
}
export function Eyebrow({ children }: { children: ReactNode }) {
  return <Copy style={ui.eyebrow}>{children}</Copy>;
}
export function Panel({
  children,
  style,
}: {
  children: ReactNode;
  style?: ViewStyle;
}) {
  return <View style={[ui.panel, style]}>{children}</View>;
}
export function Button({
  children,
  onPress,
  disabled,
  tone = "primary",
  testID,
}: {
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  tone?: "primary" | "secondary" | "danger" | "text";
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        ui.button,
        tone === "primary"
          ? ui.primary
          : tone === "danger"
            ? ui.danger
            : tone === "secondary"
              ? ui.secondary
              : ui.textButton,
        disabled && ui.disabled,
        pressed && !disabled && ui.pressed,
      ]}
    >
      <Copy
        style={[
          ui.buttonText,
          (tone === "primary" || tone === "danger") && ui.buttonWhite,
          tone === "text" && { color: palette.green },
        ]}
      >
        {children}
      </Copy>
    </Pressable>
  );
}
export function Check({
  label,
  checked,
  onChange,
  disabled,
  testID,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled: !!disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={[ui.check, disabled && ui.disabled]}
    >
      <View style={[ui.checkBox, checked && ui.checked]}>
        <Copy style={ui.checkMark}>{checked ? "✓" : ""}</Copy>
      </View>
      <Copy style={ui.checkLabel}>{label}</Copy>
    </Pressable>
  );
}
export function Field({
  label,
  hint,
  error,
  ...props
}: TextInputProps & { label: string; hint?: string; error?: string }) {
  return (
    <View style={ui.field}>
      <Copy style={ui.fieldLabel}>{label}</Copy>
      <TextInput
        {...props}
        allowFontScaling
        accessibilityLabel={label}
        placeholderTextColor="#7B877D"
        style={[
          ui.input,
          props.multiline && ui.multiline,
          props.editable === false && ui.disabled,
          props.style,
        ]}
      />
      {!!hint && <Copy style={ui.note}>{hint}</Copy>}
      {!!error && (
        <Copy accessibilityLiveRegion="polite" style={ui.errorText}>
          {error}
        </Copy>
      )}
    </View>
  );
}
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <View style={ui.field}>
      <Copy style={ui.fieldLabel}>{label}</Copy>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={ui.choices}
      >
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{
              checked: option.value === value,
              disabled: !!disabled,
            }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={[
              ui.choice,
              option.value === value && ui.choiceActive,
              disabled && ui.disabled,
            ]}
          >
            <Copy
              style={[
                ui.choiceText,
                option.value === value && {
                  color: palette.green,
                  fontWeight: "700",
                },
              ]}
            >
              {option.label}
            </Copy>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
export function Feedback({
  message,
  error,
}: {
  message?: string;
  error?: string;
}) {
  if (!message && !error) return null;
  return (
    <View
      style={[
        ui.feedback,
        error
          ? { backgroundColor: palette.dangerLight }
          : { backgroundColor: palette.light },
      ]}
    >
      <Copy
        accessibilityLiveRegion="polite"
        style={error ? ui.errorText : undefined}
      >
        {error || message}
      </Copy>
    </View>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Panel>
      <Heading level={2}>{title}</Heading>
      <Copy style={ui.muted}>{children}</Copy>
    </Panel>
  );
}

export const ui = StyleSheet.create({
  copy: { fontSize: 15, lineHeight: 23, color: palette.ink, flexShrink: 1 },
  h1: { fontSize: 28, lineHeight: 37, fontWeight: "700", marginBottom: 12 },
  h2: { fontSize: 20, lineHeight: 29, fontWeight: "700", marginBottom: 12 },
  h3: { fontSize: 17, lineHeight: 25, fontWeight: "700", marginBottom: 9 },
  eyebrow: {
    fontSize: 11,
    lineHeight: 18,
    color: palette.green,
    letterSpacing: 1.6,
    fontWeight: "700",
    marginBottom: 8,
  },
  panel: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 19,
    marginBottom: 16,
  },
  button: {
    minHeight: 49,
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 17,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 9,
  },
  primary: { backgroundColor: palette.green },
  secondary: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderWidth: 1,
  },
  danger: { backgroundColor: palette.danger },
  textButton: { backgroundColor: "transparent" },
  buttonText: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: "700",
    textAlign: "center",
  },
  buttonWhite: { color: "#FFF" },
  pressed: { opacity: 0.76 },
  disabled: { opacity: 0.46 },
  check: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 12,
    minHeight: 48,
  },
  checkBox: {
    width: 26,
    height: 26,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: "#7D9687",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    marginTop: 2,
  },
  checked: { backgroundColor: palette.green, borderColor: palette.green },
  checkMark: { color: "#FFF", fontSize: 18, lineHeight: 23, fontWeight: "700" },
  checkLabel: { flex: 1 },
  field: { marginVertical: 10 },
  fieldLabel: {
    fontSize: 14,
    lineHeight: 22,
    fontWeight: "700",
    marginBottom: 7,
  },
  input: {
    minHeight: 50,
    backgroundColor: "#FCFDF9",
    color: palette.ink,
    borderWidth: 1,
    borderColor: "#B9CABD",
    borderRadius: 10,
    fontSize: 16,
    lineHeight: 24,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  multiline: { minHeight: 100, textAlignVertical: "top" },
  note: { fontSize: 12, lineHeight: 19, color: palette.muted, marginTop: 6 },
  errorText: { color: palette.danger },
  muted: { color: palette.muted },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: {
    minHeight: 46,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 13,
    paddingVertical: 11,
    justifyContent: "center",
  },
  choiceActive: { backgroundColor: palette.light, borderColor: "#82A78F" },
  choiceText: { fontSize: 14, lineHeight: 22 },
  feedback: { borderRadius: 12, padding: 14, marginBottom: 16 },
  divider: { height: 1, backgroundColor: palette.border, marginVertical: 17 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  badge: {
    backgroundColor: palette.light,
    color: palette.green,
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 7,
    fontSize: 12,
    lineHeight: 19,
    alignSelf: "flex-start",
    marginBottom: 8,
  },
  warning: {
    backgroundColor: palette.amberLight,
    borderRadius: 10,
    padding: 14,
    marginVertical: 12,
  },
  quote: {
    padding: 13,
    borderLeftWidth: 3,
    borderLeftColor: "#A9C2A7",
    backgroundColor: "#F3F6EF",
    marginVertical: 10,
  },
});
