export const BUILTIN_ENVIRONMENTS = ["dev", "qa", "staging", "prod"] as const;
/** How an environment is shown: the built-in ids keep their stored names (profiles and policies use them), only the label changes. */
export function envName(id: string, production: string): string {
  return id === "dev" ? "Dev" : id === "qa" ? "QA" : id === "staging" ? "Staging" : id === "prod" ? production : id;
}
export type Protection = "none" | "confirm" | "readOnly";
export interface CustomEnvironment { name: string; protection: Protection }

export const ENV_NAME = /^[a-z0-9-]{1,24}$/;

/** Built-in environments with their own policy rules (QA has none, so a setting may still give it protection). */
const RULED = ["dev", "staging", "prod"];

/** The environments the user added or protected in settings (valid, not one with built-in rules, one entry per name). */
export function customEnvironments(raw: unknown): CustomEnvironment[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(RULED);
  const out: CustomEnvironment[] = [];
  for (const x of raw as { name?: unknown; protection?: unknown }[]) {
    const name = typeof x?.name === "string" ? x.name.trim().toLowerCase() : "";
    if (!ENV_NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, protection: x.protection === "readOnly" || x.protection === "confirm" ? x.protection : "none" });
  }
  return out;
}

/** A policy layer for those environments: "confirm" asks before every write, "readOnly" blocks writes. Layers can only add strictness. */
export function customEnvironmentPolicy(raw: unknown): unknown {
  const environments: Record<string, { readOnly?: boolean; confirmDestructive?: boolean; confirmWrites?: boolean }> = {};
  for (const e of customEnvironments(raw)) {
    if (e.protection === "confirm") environments[e.name] = { confirmDestructive: true, confirmWrites: true };
    else if (e.protection === "readOnly") environments[e.name] = { readOnly: true, confirmDestructive: true, confirmWrites: true };
  }
  return Object.keys(environments).length ? { version: 1, environments } : undefined;
}
