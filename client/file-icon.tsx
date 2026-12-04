import { Icon } from "@getpaseo/plugin/client/ui";

const codeFile = /\.(py|ts|tsx|js|jsx|rs|go|java|vue)$/i;

export function FileIcon({ path }: { path: string }) {
  return <Icon name={codeFile.test(path) ? "FileCode2" : "FileText"} size={15} color="#478fc4" />;
}
