import { parseProfile, type ConnectionProfile } from "@rizomadb/core";
import { findSecrets } from "./catalog.js";
import { SEALED_FORMAT } from "./encryptedCatalog.js";

/**
 * Plain export and import of saved connections. The plain file uses the shared catalog format (`.rizomadb/connections.json`),
 * so an export can be committed as a team catalog as is. Secrets are never written, and secret values found in a file are dropped
 * on import (the key is kept in `secretKeys`, so the user is asked on first connect) instead of reaching settings or state.
 */
export class TransferError extends Error { constructor(readonly code: "not-connections" | "invalid") { super(code); } }

export type TransferFormat = "sealed" | "plain";

export function toPlain(profiles: ConnectionProfile[]): string {
  return `${JSON.stringify({ version: 1, connections: profiles.map(withoutSecretValues) }, null, 2)}\n`;
}

/** Sealed or plain, by content rather than by file name. */
export function detectFormat(text: string): TransferFormat | undefined {
  let f: unknown;
  try { f = JSON.parse(text); } catch { return undefined; }
  if (!f || typeof f !== "object" || Array.isArray(f)) return undefined;
  const o = f as { format?: unknown; version?: unknown; connections?: unknown };
  if (o.format === SEALED_FORMAT) return "sealed";
  if (o.version === 1 && Array.isArray(o.connections)) return "plain";
  return undefined;
}

/** Reads a plain file; any entry that is not a valid profile rejects the whole file, so nothing is imported half-read. */
export function parsePlain(text: string): ConnectionProfile[] {
  if (detectFormat(text) !== "plain") throw new TransferError("not-connections");
  const list = (JSON.parse(text) as { connections: unknown[] }).connections;
  try { return list.map((x) => parseProfile(x)); } catch { throw new TransferError("invalid"); }
}

/** Drops secret values held in plain text; the keys move to `secretKeys` so they are asked for on first connect. */
export function withoutSecretValues(p: ConnectionProfile): ConnectionProfile {
  const hits = findSecrets(p);
  if (!hits.length) return p;
  const options = Object.fromEntries(Object.entries(p.options).filter(([k]) => !hits.includes(k)));
  return { ...p, options, secretKeys: [...new Set([...p.secretKeys, ...hits])] };
}

export type ConflictMode = "skip" | "replace" | "copy";

/** `sourceId` is the id the entry had in the file, to find its passwords in a sealed export. */
export type Planned = ConnectionProfile & { sourceId: string };

export interface ImportPlan {
  /** Profiles to save as given (new ids, or copies with a fresh id and name). */
  add: Planned[];
  /** Profiles that overwrite a saved connection: `id` is the saved one, so its stored secrets stay unless the file brings new ones. */
  replace: Planned[];
  skipped: number;
  /** Entries whose plain-text secret values were dropped. */
  secretsDropped: number;
}

const host = (p: ConnectionProfile) => String(p.options.host ?? p.options.path ?? p.options.file ?? "");
/** The saved connection an incoming one would duplicate: same id, or same name, engine and host. */
export function findDuplicate(p: ConnectionProfile, existing: ConnectionProfile[]): ConnectionProfile | undefined {
  return existing.find((e) => e.id === p.id) ?? existing.find((e) => e.name === p.name && e.driver === p.driver && host(e) === host(p));
}

/**
 * Decides what each incoming connection becomes. `isShared` connections come from a team or project catalog and are never overwritten.
 * `copyName` gives the visible name of a copy; `newId` the id of anything that would clash.
 */
export function planImport(
  incoming: ConnectionProfile[], existing: ConnectionProfile[], mode: ConflictMode,
  opts: { isShared: (id: string) => boolean; newId: () => string; copyName: (name: string) => string },
): ImportPlan {
  const plan: ImportPlan = { add: [], replace: [], skipped: 0, secretsDropped: 0 };
  const taken = new Set(existing.map((e) => e.id));
  const names = new Set(existing.map((e) => e.name));
  const seen = new Set<string>(), replaced = new Set<string>();
  for (const raw of incoming) {
    const p = withoutSecretValues(raw);
    if (p !== raw) plan.secretsDropped++;
    if (seen.has(p.id)) { plan.skipped++; continue; } // the same entry twice in one file
    seen.add(p.id);
    const dup = findDuplicate(p, existing);
    if (!dup) {
      const id = taken.has(p.id) ? opts.newId() : p.id;
      plan.add.push({ ...p, id, sourceId: p.id }); taken.add(id); names.add(p.name);
      continue;
    }
    if (mode === "skip" || (mode === "replace" && opts.isShared(dup.id))) { plan.skipped++; continue; }
    if (mode === "replace") {
      if (replaced.has(dup.id)) { plan.skipped++; continue; }
      replaced.add(dup.id); plan.replace.push({ ...p, id: dup.id, sourceId: p.id }); continue;
    }
    let name = opts.copyName(p.name);
    for (let n = 2; names.has(name); n++) name = `${opts.copyName(p.name)} ${n}`;
    const id = opts.newId();
    plan.add.push({ ...p, id, name, sourceId: p.id }); taken.add(id); names.add(name);
  }
  return plan;
}

/** How many incoming connections already exist here, to ask about conflicts only when there are some. */
export function countDuplicates(incoming: ConnectionProfile[], existing: ConnectionProfile[]) {
  return incoming.filter((p) => findDuplicate(p, existing)).length;
}
