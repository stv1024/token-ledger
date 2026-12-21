import { useState } from "react";
import { Text, View, Pressable } from "react-native";
import { openExternalUrl, type PluginSurfaceProps } from "@getpaseo/plugin/client";

export function AuthorFooter({ colors }: { colors: PluginSurfaceProps["theme"]["colors"] }) {
  const [failed, setFailed] = useState(false);
  const links = [
    ["Follow on X", "https://x.com/stv1024"],
    ["More Paseo plugins", "https://paseo.sh/plugins/stv1024"],
  ] as const;

  async function open(url: string) {
    setFailed(false);
    try { await openExternalUrl(url); }
    catch { setFailed(true); }
  }

  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Built by Stephen Zhou</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", maxWidth: "100%", columnGap: 16 }}>
          {links.map(([label, url]) => (
            <Pressable key={url} accessibilityRole="link" onPress={() => void open(url)}
              style={{ maxWidth: "100%", paddingVertical: 8 }}>
              <Text style={{ color: colors.foreground, fontSize: 12, textDecorationLine: "underline" }}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {failed ? <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12 }}>Could not open the link.</Text> : null}
    </View>
  );
}
