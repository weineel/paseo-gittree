import { Text, View, type TextStyle } from "react-native";

export function GitValue({ label, value, style }: { label?: string; value: string; style: TextStyle }) {
  const identifier = <Text selectable style={[style, { flexShrink: 1 }]}>{value}</Text>;
  if (!label) return identifier;
  return <View style={{ flexDirection: "row", flexWrap: "wrap", maxWidth: "100%", alignItems: "baseline", columnGap: 4 }}>
    <Text style={[style, { flexShrink: 1 }]}>{label.trimEnd()}</Text>
    {identifier}
  </View>;
}
