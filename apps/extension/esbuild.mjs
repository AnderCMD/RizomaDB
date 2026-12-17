import { build } from "esbuild";
import { cpSync, existsSync } from "node:fs";

const common = { bundle: true, minify: false, sourcemap: true, logLevel: "info" };
await build({
  ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js",
  platform: "node", format: "cjs", target: "node22", external: ["vscode", "pg-native", "cpu-features"],
});
// Driver child process: runs drivers outside the extension host.
await build({
  ...common, entryPoints: ["src/worker/driverWorker.ts"], outfile: "dist/driverWorker.cjs",
  platform: "node", format: "cjs", target: "node22", external: ["pg-native", "@duckdb/node-api", "@duckdb/node-bindings"],
});
// MCP server: an opt-in standalone process the user wires into an MCP client (never started by the extension).
await build({ ...common, entryPoints: ["../../packages/mcp/src/bin.ts"], outfile: "dist/mcp-server.cjs", platform: "node", format: "cjs", target: "node22", external: ["pg-native", "oracledb"] });
// Webview script runs in the browser sandbox: no Node APIs, no eval.
await build({
  ...common, entryPoints: ["src/ui/webview/main.ts"], outfile: "dist/webview.js",
  platform: "browser", format: "iife", target: "es2022",
});
await build({
  ...common, entryPoints: ["src/ui/webview/plan.ts"], outfile: "dist/plan.js",
  platform: "browser", format: "iife", target: "es2022",
});
for (const name of ["er", "designer", "metrics", "connect", "settings", "history", "guide"]) {
  await build({ ...common, entryPoints: [`src/ui/webview/${name}.ts`], outfile: `dist/${name}.js`, platform: "browser", format: "iife", target: "es2022" });
}
cpSync("src/ui/webview/webview.css", "dist/webview.css");
// Oracle compatibility mode (servers before 12.1): the JDBC bridge and Oracle's JDBC driver, built by the driver package.
const jdbc = "../../packages/drivers/oracle/dist/jdbc";
if (!existsSync(`${jdbc}/ojdbc8.jar`)) throw new Error("Build @rizomadb/driver-oracle first: its dist/jdbc is missing");
cpSync(jdbc, "dist/jdbc", { recursive: true });
