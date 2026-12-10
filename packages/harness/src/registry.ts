/** The provider registry: canonical order (OpenCode first), lookup, and resolution. */
import type { HarnessId, HarnessProvider } from "./types.ts";
import { detectAll, type DetectDeps, type Detection } from "./detect.ts";
import { opencodeProvider } from "./providers/opencode.ts";
import { claudeCodeProvider } from "./providers/claude-code.ts";
import { codexProvider } from "./providers/codex.ts";
import { piProvider } from "./providers/pi.ts";
import { kiloProvider } from "./providers/kilo.ts";
import { clineProvider } from "./providers/cline.ts";
import { kiroProvider } from "./providers/kiro.ts";
import { imgProvider } from "./providers/img.ts";

export const PROVIDERS: readonly HarnessProvider[] = [
  opencodeProvider,
  claudeCodeProvider,
  codexProvider,
  piProvider,
  kiloProvider,
  clineProvider,
  kiroProvider,
  imgProvider,
];

export const HARNESS_IDS: readonly HarnessId[] = PROVIDERS.map((p) => p.id);

const BY_ID = new Map<HarnessId, HarnessProvider>(PROVIDERS.map((p) => [p.id, p]));

export function providerById(id: string): HarnessProvider {
  const provider = BY_ID.get(id as HarnessId);
  if (!provider) throw new Error(`unknown harness "${id}"; valid ids: ${HARNESS_IDS.join(", ")}`);
  return provider;
}

export function isHarnessId(value: string): value is HarnessId {
  return BY_ID.has(value as HarnessId);
}

/**
 * Resolve the harness to use: the explicit id when given (validated), else
 * the first detected provider in registry order. Auto-detection never picks
 * the img slot (it has no capabilities to drive with).
 */
export function resolveProvider(explicit: string | undefined, deps: DetectDeps & { readonly homeDir?: string; readonly configDir?: string } = {}): { provider: HarnessProvider; detections: Detection[] } {
  const detections = detectAll(PROVIDERS, deps);
  if (explicit) return { provider: providerById(explicit), detections };
  for (const detection of detections) {
    if (detection.found && detection.id !== "img") return { provider: BY_ID.get(detection.id) as HarnessProvider, detections };
  }
  throw new Error(`no harness detected on PATH (looked for: ${PROVIDERS.flatMap((p) => p.binaries).join(", ")}); pass --harness explicitly`);
}
