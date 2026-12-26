import type { ReactNode } from "react";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";

/**
 * Paseo attaches its panel-aware native gesture to horizontal SDK scroll views.
 * Register it from touch-down, before either the WebView or a crop handle moves.
 * The outer viewport never scrolls or claims the JS responder. Its children own
 * all pan, pinch and drawing gestures. Keep this wrapper stable across modes.
 */
export function NativeViewerSurface({ visual, children }: { visual: boolean; children: ReactNode }) {
  if (!visual) return <View style={{ flex: 1 }}>{children}</View>;
  return (
    <ScrollView
      horizontal
      scrollEnabled={false}
      disableScrollViewPanResponder
      removeClippedSubviews={false}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      bounces={false}
      overScrollMode="never"
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, minWidth: 0, minHeight: 0 }}
      contentContainerStyle={{ width: "100%", height: "100%", flexGrow: 1 }}
      testID="dark-doc-visual-viewport"
    >
      <View collapsable={false} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {children}
      </View>
    </ScrollView>
  );
}
