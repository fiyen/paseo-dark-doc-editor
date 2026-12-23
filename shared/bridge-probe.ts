export interface BridgePingResult {
  ok?: boolean;
  bridgeId?: string;
}

export interface BridgeProbeResponse {
  ok: boolean;
  json(): Promise<unknown>;
}

export type BridgeFetchFn = (
  url: string,
  init?: { cache?: string; signal?: AbortSignal },
) => Promise<BridgeProbeResponse>;

export interface ProbeBridgeOptions {
  candidates: readonly string[];
  expectedBridgeId?: string | null;
  preferredOrigin?: string | null;
  preferredHost?: string | null;
  /** Give preferredOrigin / preferredHost a brief head start before probing all other candidates in parallel. */
  headStartMs?: number;
  /** Per-probe timeout in milliseconds so blackholed LAN IPs never hang indefinitely. */
  timeoutMs?: number;
  fetchFn?: BridgeFetchFn;
}

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export function extractOriginHost(origin: string): string | null {
  const m = /^https?:\/\/([^/:?#]+)/i.exec(origin.trim());
  return m?.[1]?.toLowerCase() ?? null;
}

/**
 * Reorder candidate origins so any previously working origin / host is tried first,
 * deduplicated and normalized without trailing slashes.
 */
export function orderBridgeCandidates(
  candidates: readonly string[],
  hints?: { preferredOrigin?: string | null; preferredHost?: string | null },
): string[] {
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const norm = normalizeOrigin(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(norm);
  }
  if (cleaned.length <= 1) return cleaned;

  const prefOrigin = hints?.preferredOrigin ? normalizeOrigin(hints.preferredOrigin) : null;
  const prefHost = hints?.preferredHost ? hints.preferredHost.trim().toLowerCase() : null;

  const prioritized: string[] = [];
  const rest: string[] = [];
  for (const o of cleaned) {
    if (prefOrigin && o === prefOrigin) {
      prioritized.unshift(o);
    } else if (prefHost && extractOriginHost(o) === prefHost) {
      prioritized.push(o);
    } else {
      rest.push(o);
    }
  }
  return [...prioritized, ...rest];
}

/**
 * Race candidate bridge origins with strict per-request AbortController timeout.
 * - Resolves immediately on the FIRST valid `{ ok: true, bridgeId }` response instead of waiting for blackholed IPs.
 * - Immediately aborts all losing in-flight probes once a winner is found.
 * - When a preferred origin/host is available, gives it a short head start (default 250ms) so warm reconnects
 *   never even touch unreachable LAN interfaces.
 */
export async function probeFastestBridgeOrigin(options: ProbeBridgeOptions): Promise<string | null> {
  const ordered = orderBridgeCandidates(options.candidates, {
    preferredOrigin: options.preferredOrigin,
    preferredHost: options.preferredHost,
  });
  if (ordered.length === 0) return null;

  const expectedId = options.expectedBridgeId ?? null;
  const timeoutMs = Math.max(300, options.timeoutMs ?? 3500);
  const headStartMs = Math.max(0, options.headStartMs ?? 250);
  const fetchFn: BridgeFetchFn | undefined =
    options.fetchFn ?? (typeof globalThis.fetch === "function" ? (globalThis.fetch as unknown as BridgeFetchFn) : undefined);
  if (!fetchFn) return null;

  const hasPreferredFirst =
    ordered.length > 1 &&
    headStartMs > 0 &&
    ((options.preferredOrigin && ordered[0] === normalizeOrigin(options.preferredOrigin)) ||
      (options.preferredHost && extractOriginHost(ordered[0]!) === options.preferredHost.trim().toLowerCase()));

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let remaining = ordered.length;
    let fanoutStarted = !hasPreferredFirst;
    let fanoutTimer: ReturnType<typeof setTimeout> | null = null;
    const controllers = new Set<AbortController>();
    const timers = new Set<ReturnType<typeof setTimeout>>();

    const cleanupAll = () => {
      if (fanoutTimer !== null) {
        clearTimeout(fanoutTimer);
        fanoutTimer = null;
      }
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const c of controllers) {
        try {
          c.abort();
        } catch {
          // ignore
        }
      }
      controllers.clear();
    };

    const finish = (winner: string | null) => {
      if (settled) return;
      settled = true;
      cleanupAll();
      resolve(winner);
    };

    const launchProbe = (origin: string) => {
      if (settled) return;
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) controllers.add(ctrl);
      const timer = setTimeout(() => {
        try {
          ctrl?.abort();
        } catch {
          // ignore
        }
      }, timeoutMs);
      timers.add(timer);

      void Promise.resolve()
        .then(() =>
          fetchFn(`${origin}/__dde__/ping`, {
            cache: "no-store",
            ...(ctrl ? { signal: ctrl.signal } : {}),
          }),
        )
        .then(async (res) => {
          if (settled || !res.ok) return false;
          const data = (await res.json()) as BridgePingResult;
          if (data?.ok && (!expectedId || data.bridgeId === expectedId)) {
            finish(origin);
            return true;
          }
          return false;
        })
        .catch(() => false)
        .finally(() => {
          clearTimeout(timer);
          timers.delete(timer);
          if (ctrl) controllers.delete(ctrl);
          if (settled) return;
          remaining -= 1;
          // If the head-start preferred probe failed fast (e.g. ECONNREFUSED), fan out rest immediately!
          if (!fanoutStarted) {
            fanoutStarted = true;
            if (fanoutTimer !== null) {
              clearTimeout(fanoutTimer);
              fanoutTimer = null;
            }
            for (let i = 1; i < ordered.length; i += 1) {
              launchProbe(ordered[i]!);
            }
            return;
          }
          if (remaining <= 0) {
            finish(null);
          }
        });
    };

    if (hasPreferredFirst) {
      launchProbe(ordered[0]!);
      fanoutTimer = setTimeout(() => {
        if (settled || fanoutStarted) return;
        fanoutStarted = true;
        fanoutTimer = null;
        for (let i = 1; i < ordered.length; i += 1) {
          launchProbe(ordered[i]!);
        }
      }, headStartMs);
    } else {
      for (const origin of ordered) {
        launchProbe(origin);
      }
    }
  });
}
