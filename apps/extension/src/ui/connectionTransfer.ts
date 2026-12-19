import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import type { ConnectionProfile } from "@rizomadb/core";
import type { ConnectionManager } from "../lib/connections.js";
import { seal, unseal, SealedCatalogError, MIN_PASSPHRASE, type SealedSecrets } from "../lib/encryptedCatalog.js";
import { countDuplicates, detectFormat, parsePlain, planImport, toPlain, TransferError, withoutSecretValues, type ConflictMode, type Planned } from "../lib/connectionTransfer.js";
import { envLabel } from "../lib/envLabel.js";
import { engineOf } from "./explorer.js";
import { t } from "../i18n.js";

const MAX_BYTES = 5_000_000;

/**
 * Export and import of saved connections: sealed with a passphrase (.rzcat) or as a plain catalog (.json).
 * Passwords leave the secret store only into a sealed file, only when the user opts in at export, and are stored again only when they opt in at import.
 */
export function registerConnectionTransfer(mgr: ConnectionManager, reg: (id: string, fn: (...a: never[]) => unknown) => void, refresh: () => void) {
  reg("rizomadb.exportCatalog", async () => {
    const mine = mgr.list().filter((p) => !mgr.isShared(p.id));
    if (!mine.length) { void vscode.window.showInformationMessage(t("You have no saved connections yet")); return; }
    const picked = await vscode.window.showQuickPick(mine.map((p) => ({ label: p.name, description: `${engineOf(p)?.name ?? p.driver} · ${envLabel(p.environment)}`, picked: true, p })), { canPickMany: true, title: t("Choose the connections to export") });
    if (!picked?.length) return;
    const chosen = picked.map((x) => withoutSecretValues(x.p));
    const format = await vscode.window.showQuickPick([
      { label: t("Encrypted with a passphrase (.rzcat)"), detail: t("Recommended to send to someone: only who has the passphrase can read hosts and user names."), v: "sealed" as const },
      { label: t("Plain JSON (.json)"), detail: t("Readable, and works as a shared catalog (.rizomadb/connections.json). Hosts and user names are visible."), v: "plain" as const },
    ], { title: t("Export format") });
    if (!format) return;
    let text: string, withSecrets = false;
    if (format.v === "sealed") {
      const secrets: SealedSecrets = {};
      for (const p of chosen) { const v = await mgr.secretValues(p.id); if (Object.keys(v).length) secrets[p.id] = v; }
      if (Object.keys(secrets).length) {
        const a = await vscode.window.showQuickPick([
          { label: t("Leave the passwords out (recommended)"), detail: t("Each person enters them on first connect."), v: false },
          { label: t("Include the saved passwords"), detail: t("Anyone with this file and its passphrase can use them. Send the passphrase through another channel."), v: true },
        ], { title: t("Passwords in the encrypted file") });
        if (!a) return; withSecrets = a.v;
      }
      const ask = (title: string) => vscode.window.showInputBox({ title, password: true, ignoreFocusOut: true, validateInput: (v) => (v.length >= MIN_PASSPHRASE ? undefined : t("Use at least {0} characters.", MIN_PASSPHRASE)) });
      const pass = await ask(t("Passphrase to seal the connections (needed to open the file)")); if (!pass) return;
      if ((await ask(t("Repeat the passphrase"))) !== pass) { void vscode.window.showErrorMessage(t("The passphrases do not match.")); return; }
      text = seal(chosen, pass, withSecrets ? secrets : undefined);
    } else text = toPlain(chosen);
    const ext = format.v === "sealed" ? "rzcat" : "json";
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(`rizomadb-connections.${ext}`), filters: format.v === "sealed" ? { [t("Sealed connections")]: ["rzcat"] } : { JSON: ["json"] } });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(text, "utf8"));
    void vscode.window.showInformationMessage(withSecrets
      ? t("Exported {0} connections with their passwords. Keep the file and its passphrase apart.", String(chosen.length))
      : t("Exported {0} connections. Passwords are not included: they are asked for on first connect.", String(chosen.length)));
  });

  reg("rizomadb.importCatalog", async () => {
    const file = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { [t("RizomaDB connections")]: ["rzcat", "json"] } }); if (!file?.[0]) return;
    const bytes = await vscode.workspace.fs.readFile(file[0]);
    const text = bytes.byteLength > MAX_BYTES ? "" : Buffer.from(bytes).toString("utf8");
    const kind = detectFormat(text);
    if (!kind) { void vscode.window.showErrorMessage(t("This is not a RizomaDB connections file.")); return; }
    let list: ConnectionProfile[], secrets: SealedSecrets = {};
    if (kind === "sealed") {
      const pass = await vscode.window.showInputBox({ title: t("Passphrase of the sealed file"), password: true, ignoreFocusOut: true }); if (!pass) return;
      try { ({ connections: list, secrets } = unseal(text, pass)); } catch (e) {
        const c = e instanceof SealedCatalogError ? e.code : "invalid";
        void vscode.window.showErrorMessage(c === "wrong-passphrase" ? t("Wrong passphrase, or the file was altered.") : c === "not-sealed" ? t("This is not a RizomaDB connections file.") : t("The file is damaged or has unsupported content."));
        return;
      }
    } else {
      try { list = parsePlain(text); } catch (e) {
        void vscode.window.showErrorMessage(e instanceof TransferError && e.code === "not-connections" ? t("This is not a RizomaDB connections file.") : t("The file is damaged or has unsupported content."));
        return;
      }
    }
    if (!list.length) { void vscode.window.showInformationMessage(t("The file has no connections.")); return; }
    let keepSecrets = false;
    if (Object.keys(secrets).length) {
      const a = await vscode.window.showQuickPick([
        { label: t("Store the passwords in secure storage"), v: true },
        { label: t("Leave the passwords out"), detail: t("Each connection asks for its password on first connect."), v: false },
      ], { title: t("The file includes passwords") });
      if (!a) return; keepSecrets = a.v;
    }
    let mode: ConflictMode = "skip";
    const dups = countDuplicates(list, mgr.list());
    if (dups) {
      const a = await vscode.window.showQuickPick([
        { label: t("Skip them and keep mine"), v: "skip" as const },
        { label: t("Replace mine with the file's version"), detail: keepSecrets ? t("Your tags and read-only choice stay; the file's passwords replace yours.") : t("Your saved passwords, tags and read-only choice stay."), v: "replace" as const },
        { label: t("Import them as copies"), v: "copy" as const },
      ], { title: t("{0} of {1} connections already exist here", dups, list.length) });
      if (!a) return; mode = a.v;
    }
    const plan = planImport(list, mgr.list(), mode, { isShared: (id) => mgr.isShared(id), newId: randomUUID, copyName: (n) => t("{0} (copy)", n) });
    // A file never turns a protected connection editable: `writable` is left out, so production stays read-only by default.
    const values = (p: Planned) => ({ ...p.options, ...(keepSecrets ? secrets[p.sourceId] ?? {} : {}) });
    for (const p of plan.add) await mgr.add({ id: p.id, name: p.name, driver: p.driver, environment: p.environment, readOnly: p.readOnly, tags: p.tags, secretKeys: p.secretKeys, values: values(p) });
    for (const p of plan.replace) await mgr.replace(p.id, { name: p.name, driver: p.driver, environment: p.environment, secretKeys: p.secretKeys, values: values(p) });
    refresh();
    const parts = [t("Imported {0}, replaced {1}, skipped {2}.", plan.add.length, plan.replace.length, plan.skipped)];
    if (plan.secretsDropped) parts.push(t("{0} had passwords in plain text: those values were not imported.", plan.secretsDropped));
    if (keepSecrets) parts.push(t("The passwords from the file were saved in secure storage."));
    else if (plan.add.length) parts.push(t("New connections ask for their password on first connect."));
    void vscode.window.showInformationMessage(parts.join(" "));
  });
}
