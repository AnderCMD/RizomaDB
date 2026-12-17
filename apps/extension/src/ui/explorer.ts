import * as vscode from "vscode";
import { envLabel } from "../lib/envLabel.js";
import type { ConnectionManager } from "../lib/connections.js";
import type { ConnectionProfile } from "@rizomadb/core";
import type { RoutineInfo, SynonymInfo, TableInfo } from "@rizomadb/driver-api";
import { t } from "../i18n.js";
import { ENGINES, FAMILY_ORDER, type EngineFamily } from "../engineCatalog.js";
import { ENGINE_LOGOS } from "../engineLogos.js";
import { logoDataUri } from "../lib/logoSvg.js";
import { databaseOf } from "../lib/connectionInfo.js";
import { friendly } from "./driverMessages.js";

export type Node =
  | { kind: "group"; family: EngineFamily; profiles: ConnectionProfile[] }
  | { kind: "connection"; profile: ConnectionProfile }
  | { kind: "schema"; profile: ConnectionProfile; schema: string }
  | { kind: "category"; profile: ConnectionProfile; schema?: string; views: boolean; items: TableInfo[]; synonyms?: SynonymInfo[]; routines?: RoutineInfo[]; routineType?: RoutineInfo["type"] }
  | { kind: "routine"; profile: ConnectionProfile; schema?: string; name: string; type: RoutineInfo["type"]; valid: boolean }
  /** `alias`: the synonym this node was reached through (schema and name are then those of the table it names). */
  | { kind: "table"; profile: ConnectionProfile; schema?: string; name: string; isView: boolean; alias?: string }
  | { kind: "column"; label: string; detail: string; pk: boolean };

const envColor: Record<string, string> = { prod: "charts.red", staging: "charts.yellow", dev: "charts.green" };
const iconCache = new Map<string, { light: vscode.Uri; dark: vscode.Uri }>();

/** Short on purpose: the tree row is narrow and long group names get cut off. */
const familyLabel = (f: EngineFamily) => ({
  relational: t("Relational"), analytics: t("Analytics"), document: t("Documents"), keyvalue: t("Key-value"),
  search: t("Search"), graph: t("Graphs"), timeseries: t("Time series"), widecolumn: t("Wide-column"),
})[f];
const familyColor: Record<EngineFamily, string> = { relational: "charts.blue", analytics: "charts.orange", document: "charts.green", keyvalue: "charts.red", search: "charts.yellow", graph: "charts.purple", timeseries: "charts.blue", widecolumn: "charts.orange" };
/** What a driver calls its top-level objects. */
const objectsLabel = (driver: string) => ({
  mongodb: t("Collections"), firestore: t("Collections"), redis: t("Keys"), elasticsearch: t("Indices"), neo4j: t("Labels"), influxdb: t("Measurements"),
} as Record<string, string>)[driver] ?? t("Tables");

const routinesLabel = (type: RoutineInfo["type"]) => ({ procedure: t("Procedures"), function: t("Functions"), package: t("Packages") })[type];
const routineIcon = (type: RoutineInfo["type"]) => ({ procedure: "symbol-method", function: "symbol-function", package: "package" })[type];

/** The engine entry a profile was created from (remembered in a tag), or the first one that uses its driver. */
export function engineOf(p: ConnectionProfile) {
  const key = p.tags.find((x) => x.startsWith("engine:"))?.slice(7);
  return ENGINES.find((e) => e.key === key) ?? ENGINES.find((e) => e.driver === p.driver);
}

/** How long after activation a collapsed-then-restored node is not connected automatically. */
const RESTORE_GRACE_MS = 5000;
/** Most tables listed under one node. */
const MAX_TREE_ITEMS = 2000;

export class Explorer implements vscode.TreeDataProvider<Node> {
  private ev = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.ev.event;
  /** Which connection is active right now (set by the extension). */
  activeId: () => string | undefined = () => undefined;
  private readonly startedAt = Date.now();
  /** Part of every connection node id: VS Code re-expands nodes it remembers by id, and connecting every remembered connection at start-up is what froze the window. */
  private readonly session = Math.random().toString(36).slice(2, 8);
  /** What each open connection answered, so a refresh caused by another connection does not query every expanded node again. */
  private cache = new WeakMap<object, Map<string, Node[]>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  // Connecting, disconnecting or editing fires many changes in a row (and one per connection when the window restores them): redraw once.
  constructor(private mgr: ConnectionManager) { mgr.onChange(() => { clearTimeout(this.timer); this.timer = setTimeout(() => this.ev.fire(undefined), 150); }); }
  /** Redraw the tree (icons, active marker) without asking the databases again. */
  /** Bumped when a connection is closed on purpose: a new tree id makes VS Code show the node collapsed again, so redrawing does not reopen (and so reconnect) it. */
  private epoch = new Map<string, number>();
  collapse(id?: string) {
    if (id) this.epoch.set(id, (this.epoch.get(id) ?? 0) + 1);
    else for (const p of this.mgr.list()) this.epoch.set(p.id, (this.epoch.get(p.id) ?? 0) + 1);
    this.redraw();
  }
  redraw() { clearTimeout(this.timer); this.timer = setTimeout(() => this.ev.fire(undefined), 150); }
  /** Explicit refresh (the user asked, or a schema change happened): forget the cached answers too. */
  refresh() { this.cache = new WeakMap(); clearTimeout(this.timer); this.ev.fire(undefined); }

  private icon(p: ConnectionProfile): { light: vscode.Uri; dark: vscode.Uri } | vscode.ThemeIcon {
    const e = engineOf(p), logo = e && !ENGINE_LOGOS[e.key]?.wordmark ? ENGINE_LOGOS[e.key] : undefined;
    if (!e || !logo) return new vscode.ThemeIcon(this.mgr.isReadOnly(p) ? "lock" : "database", new vscode.ThemeColor(envColor[p.environment] ?? "charts.blue"));
    let u = iconCache.get(e.key);
    if (!u) { u = { light: vscode.Uri.parse(logoDataUri(logo, e.key, "light")), dark: vscode.Uri.parse(logoDataUri(logo, e.key, "dark")) }; iconCache.set(e.key, u); }
    return u;
  }

  getTreeItem(n: Node): vscode.TreeItem {
    if (n.kind === "group") {
      const it = new vscode.TreeItem(familyLabel(n.family), vscode.TreeItemCollapsibleState.Expanded);
      it.description = String(n.profiles.length); it.iconPath = new vscode.ThemeIcon(n.family === "relational" ? "table" : n.family === "analytics" ? "graph" : n.family === "keyvalue" ? "key" : n.family === "search" ? "search" : n.family === "graph" ? "type-hierarchy" : n.family === "timeseries" ? "pulse" : n.family === "widecolumn" ? "list-flat" : "json", new vscode.ThemeColor(familyColor[n.family]));
      it.contextValue = "group"; return it;
    }
    if (n.kind === "connection") {
      const p = n.profile, ro = this.mgr.isReadOnly(p), connected = this.mgr.isConnected(p.id), connecting = this.mgr.isConnecting(p.id);
      const it = new vscode.TreeItem(p.name, vscode.TreeItemCollapsibleState.Collapsed);
      it.id = `${p.id}@${this.session}.${this.epoch.get(p.id) ?? 0}`;
      // Environment is conveyed by text as well as colour (WCAG: not colour alone).
      const src = this.mgr.sourceOf(p.id);
      const db = databaseOf(p), isActive = this.activeId() === p.id;
      const state = connected ? t("connected") : connecting ? t("connecting…") : t("disconnected");
      it.description = `${isActive ? "● " : ""}${state} · [${envLabel(p.environment)}]${db ? ` · ${db}` : ""}${src ? ` · ${src}` : ""}${ro ? " · " + t("read-only") : ""}`;
      it.iconPath = this.icon(p);
      it.contextValue = connected ? "connection.on" : "connection.off";
      it.tooltip = `${p.name} (${engineOf(p)?.name ?? p.driver}) — ${envLabel(p.environment)}${db ? ` — ${db}` : ""}${isActive ? ` — ${t("Active connection")}` : ""} — ${connected ? t("Connected") : connecting ? t("Connecting…") : t("disconnected")}`;
      return it;
    }
    if (n.kind === "schema") {
      const it = new vscode.TreeItem(n.schema, vscode.TreeItemCollapsibleState.Collapsed);
      it.iconPath = new vscode.ThemeIcon("database"); it.contextValue = "schema"; return it;
    }
    if (n.kind === "category" && n.routines) {
      const it = new vscode.TreeItem(routinesLabel(n.routineType!), vscode.TreeItemCollapsibleState.Collapsed);
      const bad = n.routines.filter((r) => !r.valid).length;
      it.description = bad ? `(${n.routines.length}, ${t("{0} invalid", bad)})` : `(${n.routines.length})`;
      it.iconPath = new vscode.ThemeIcon(routineIcon(n.routineType!), new vscode.ThemeColor("charts.orange"));
      it.contextValue = "category"; return it;
    }
    if (n.kind === "routine") {
      const it = new vscode.TreeItem(n.name, vscode.TreeItemCollapsibleState.None);
      it.iconPath = new vscode.ThemeIcon(routineIcon(n.type), n.valid ? undefined : new vscode.ThemeColor("list.errorForeground"));
      if (!n.valid) { it.description = t("invalid"); it.tooltip = t("{0} does not compile: open it to see and fix its source", n.name); }
      it.contextValue = "routine";
      it.command = { command: "rizomadb.openSource", title: t("Open Source"), arguments: [n] };
      return it;
    }
    if (n.kind === "category") {
      const it = new vscode.TreeItem(n.synonyms ? t("Synonyms") : n.views ? t("Views") : objectsLabel(n.profile.driver), vscode.TreeItemCollapsibleState.Collapsed);
      it.description = `(${n.synonyms?.length ?? n.items.length})`;
      it.iconPath = new vscode.ThemeIcon(n.synonyms ? "references" : n.views ? "eye" : "list-flat", new vscode.ThemeColor(n.synonyms ? "charts.green" : n.views ? "charts.blue" : "charts.purple"));
      it.contextValue = "category"; return it;
    }
    if (n.kind === "table") {
      const it = new vscode.TreeItem(n.alias ?? n.name, vscode.TreeItemCollapsibleState.Collapsed);
      if (n.alias) { it.description = `→ ${n.schema ? `${n.schema}.` : ""}${n.name}`; it.tooltip = t("Synonym of {0}", `${n.schema ? `${n.schema}.` : ""}${n.name}`); }
      it.iconPath = new vscode.ThemeIcon(n.alias ? "references" : n.isView ? "eye" : n.profile.driver === "redis" ? "key" : n.profile.driver === "mongodb" ? "json" : "table");
      it.contextValue = n.profile.driver === "redis" || n.profile.driver === "mongodb" ? `table.${n.profile.driver}` : "table";
      it.command = { command: "rizomadb.openTable", title: t("Open"), arguments: [n] };
      return it;
    }
    const it = new vscode.TreeItem(n.label, vscode.TreeItemCollapsibleState.None);
    it.description = n.detail; it.iconPath = new vscode.ThemeIcon(n.pk ? "key" : "symbol-field"); return it;
  }

  async getChildren(n?: Node): Promise<Node[]> {
    if (!n) {
      const all = this.mgr.list();
      if (!vscode.workspace.getConfiguration("rizomadb").get<boolean>("explorer.groupByFamily", true)) return all.map((profile) => ({ kind: "connection", profile }));
      return FAMILY_ORDER.flatMap((family) => { const profiles = all.filter((p) => (engineOf(p)?.family ?? "relational") === family); return profiles.length ? [{ kind: "group" as const, family, profiles }] : []; });
    }
    if (n.kind === "group") return n.profiles.map((profile) => ({ kind: "connection", profile }));
    try {
      if (n.kind === "column" || n.kind === "routine") return [];
      if (n.kind === "category" && n.routines) return n.routines.map((r): Node => ({ kind: "routine", profile: n.profile, ...(n.schema ? { schema: n.schema } : {}), name: r.name, type: r.type, valid: r.valid }));
      if (n.kind === "category") {
        // A database with tens of thousands of tables would freeze the window while the tree is built: show a first slice and say how to reach the rest.
        const shown = n.synonyms
          ? n.synonyms.slice(0, MAX_TREE_ITEMS).map((y): Node => ({ kind: "table", profile: n.profile, ...(y.target.schema ? { schema: y.target.schema } : {}), name: y.target.name, isView: false, alias: y.schema === "PUBLIC" ? `PUBLIC.${y.name}` : y.name }))
          : n.items.slice(0, MAX_TREE_ITEMS).map((x): Node => ({ kind: "table", profile: n.profile, ...(n.schema ? { schema: n.schema } : {}), name: x.name, isView: x.kind === "view" }));
        const total = n.synonyms?.length ?? n.items.length;
        if (total > MAX_TREE_ITEMS) shown.push({ kind: "column", label: t("…and {0} more", total - MAX_TREE_ITEMS), detail: t("run Open Table Data to search all of them"), pk: false });
        return shown;
      }
      // VS Code re-expands the nodes that were open last time as soon as the view appears. Connecting every one of them (tunnels, TLS,
      // drivers) at startup made the window slow, so in the first seconds a connection that is not open yet shows nothing: expanding it again connects.
      if (!this.mgr.isConnected(n.profile.id) && Date.now() - this.startedAt < RESTORE_GRACE_MS) return [];
      const conn = await this.mgr.connect(n.profile.id);
      const driver = await this.mgr.loadDriver(n.profile.driver);
      const key = n.kind === "connection" ? "c" : n.kind === "schema" ? `s:${n.schema}` : `t:${n.schema ?? ""}:${n.kind === "table" ? `${n.name}:${n.alias ?? ""}` : ""}`;
      let store = this.cache.get(conn);
      if (!store) { store = new Map(); this.cache.set(conn, store); }
      const hit = store.get(key); if (hit) return hit;
      const remember = (r: Node[]) => { store!.set(key, r); return r; };
      const categories = async (schema?: string): Promise<Node[]> => {
        const list = await conn.introspect().listTables(schema);
        const tables = list.filter((x) => x.kind !== "view"), views = list.filter((x) => x.kind === "view");
        const mk = (items: TableInfo[], isViews: boolean): Node => ({ kind: "category", profile: n.profile, ...(schema ? { schema } : {}), views: isViews, items });
        // Only Oracle has synonyms; a dictionary that refuses to list them leaves the rest of the tree intact.
        const synonyms = n.profile.driver === "oracle" ? await conn.introspect().synonyms?.(schema).catch(() => []) ?? [] : [];
        // Stored code (Oracle): one group per kind that has any.
        const routines = n.profile.driver === "oracle" ? await conn.introspect().routines?.(schema).catch(() => []) ?? [] : [];
        const code = (["procedure", "function", "package"] as const).flatMap((type) => {
          const of = routines.filter((r) => r.type === type);
          return of.length ? [{ kind: "category" as const, profile: n.profile, ...(schema ? { schema } : {}), views: false, items: [], routines: of, routineType: type }] : [];
        });
        return [mk(tables, false), ...(views.length ? [mk(views, true)] : []), ...(synonyms.length ? [{ kind: "category" as const, profile: n.profile, ...(schema ? { schema } : {}), views: false, items: [], synonyms }] : []), ...code];
      };
      if (n.kind === "connection") {
        if (driver.capabilities.schemas) return remember((await conn.introspect().listSchemas()).map((schema) => ({ kind: "schema", profile: n.profile, schema })));
        return remember(await categories());
      }
      if (n.kind === "schema") return remember(await categories(n.schema));
      const info = await conn.introspect().describeTable({ name: n.name, ...(n.schema ? { schema: n.schema } : {}) });
      return remember((info.columns ?? []).map((c) => ({ kind: "column", label: c.name, detail: `${c.nativeType}${c.nullable ? "" : " NOT NULL"}`, pk: c.primaryKey })));
    } catch (e) {
      void vscode.window.showErrorMessage(t("RizomaDB: {0}", friendly((e as Error).message)));
      return [];
    }
  }
}
