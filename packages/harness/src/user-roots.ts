/**
 * User home and XDG config root resolution shared by the CLI and detection.
 * `$HOME` wins over the passwd entry unless blank; a relative XDG_CONFIG_HOME is
 * ignored per the XDG spec so global paths never resolve against the CWD.
 */
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function resolveHomeDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const fromEnv = env.HOME?.trim();
  return fromEnv ? fromEnv : homedir();
}

export function resolveConfigDir(homeDir: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg && isAbsolute(xdg) ? xdg : join(homeDir, ".config");
}
