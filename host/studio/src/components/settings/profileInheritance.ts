import type { HostIdentity, ProfileEntry } from "../../api/v2Client";

type Scope = "base" | "os" | "host" | "app";

const SCOPE_ORDER: Scope[] = ["base", "os", "host", "app"];

const includesIgnoreCase = (list: string[] | undefined, value: string) =>
  (list ?? []).some((v) => v.toLowerCase() === value.toLowerCase());

function scopeOf(p: ProfileEntry): Scope {
  if (p.id === "default") return "base";
  if (p.match_apps?.length) return "app";
  if (p.match_hosts?.length) return "host";
  return p.match_os?.length ? "os" : "app";
}

/**
 * The profiles `profile` is layered on, nearest first. Follows the daemon's `evaluate_profiles`:
 * default, then this computer's OS profile, then its computer profile, then app-scoped parents.
 */
export function inheritedLayers(
  profiles: ProfileEntry[],
  profile: ProfileEntry,
  host: HostIdentity | null,
): ProfileEntry[] {
  const layers: ProfileEntry[] = [];
  const scope = scopeOf(profile);

  if (scope === "app") {
    const seen = new Set([profile.id]);
    let parent = profiles.find((p) => p.id === profile.parent);
    while (parent && scopeOf(parent) === "app" && !seen.has(parent.id) && seen.size < 8) {
      seen.add(parent.id);
      layers.push(parent);
      const nextId: string | null | undefined = parent.parent;
      parent = profiles.find((p) => p.id === nextId);
    }
  }

  const below = (s: Scope) => SCOPE_ORDER.indexOf(s) < SCOPE_ORDER.indexOf(scope);
  if (host && below("host")) {
    const computer = profiles.find(
      (p) =>
        p.enabled &&
        scopeOf(p) === "host" &&
        (!p.match_os?.length || includesIgnoreCase(p.match_os, host.os)) &&
        (includesIgnoreCase(p.match_hosts, host.host_id) || includesIgnoreCase(p.match_hosts, host.host_name)),
    );
    if (computer) layers.push(computer);
  }
  if (host && below("os")) {
    const os = profiles.find((p) => p.enabled && scopeOf(p) === "os" && includesIgnoreCase(p.match_os, host.os));
    if (os) layers.push(os);
  }
  if (below("base")) {
    const base = profiles.find((p) => p.id === "default");
    if (base) layers.push(base);
  }
  return layers;
}

/** The value `profile` inherits for a module setting from the profiles below it, if any sets one. */
export function inheritedOverride(
  profiles: ProfileEntry[],
  profile: ProfileEntry,
  host: HostIdentity | null,
  moduleId: string,
  key: string,
): unknown {
  for (const layer of inheritedLayers(profiles, profile, host)) {
    const value = layer.module_overrides?.[moduleId]?.[key];
    if (value !== undefined) return value;
  }
  return undefined;
}
