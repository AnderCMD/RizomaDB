// Builds dist/jdbc: Oracle's JDBC Thin driver (fetched at build time, checked against a pinned SHA-256, never at run time)
// and the RizomaDB bridge compiled for Java 8. Used for Oracle servers older than 12.1.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OJDBC = { version: "19.33.0.0", sha256: "1f15511f90948c560966c4b1d1e3f5628c20778a170ecd336e5937a3c295c205" };
const url = `https://repo1.maven.org/maven2/com/oracle/database/jdbc/ojdbc8/${OJDBC.version}/ojdbc8-${OJDBC.version}.jar`;
const cache = join(root, ".cache", `ojdbc8-${OJDBC.version}.jar`);
const out = join(root, "dist", "jdbc");
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

if (!existsSync(cache) || sha(cache) !== OJDBC.sha256) {
  mkdirSync(dirname(cache), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download ${url}: HTTP ${res.status}`);
  writeFileSync(cache, Buffer.from(await res.arrayBuffer()));
  if (sha(cache) !== OJDBC.sha256) { rmSync(cache); throw new Error(`ojdbc8 ${OJDBC.version} does not match its pinned SHA-256`); }
}
mkdirSync(out, { recursive: true });
copyFileSync(cache, join(out, "ojdbc8.jar"));

const javac = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "javac") : "javac";
const classes = join(root, ".cache", "classes");
rmSync(classes, { recursive: true, force: true }); mkdirSync(classes, { recursive: true });
try {
  execFileSync(javac, ["--release", "8", "-nowarn", "-encoding", "UTF-8", "-cp", cache, "-d", classes, join(root, "jdbc", "RizomaOracleBridge.java")], { stdio: "inherit" });
} catch (e) {
  throw new Error(`Building the Oracle bridge needs a JDK (javac, 9 or later) on PATH or in JAVA_HOME: ${e.message}`, { cause: e });
}
const jar = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "jar") : "jar";
// Oracle's license terms travel with the driver they cover: they are taken from the jar itself.
const meta = join(root, ".cache", "meta");
rmSync(meta, { recursive: true, force: true }); mkdirSync(meta, { recursive: true });
execFileSync(jar, ["--extract", "--file", cache, "META-INF/license.txt"], { cwd: meta });
copyFileSync(join(meta, "META-INF", "license.txt"), join(out, "ojdbc8-LICENSE.txt"));
execFileSync(jar, ["--create", "--file", join(out, "rizoma-oracle-bridge.jar"), "-C", classes, "."], { stdio: "inherit" });
console.log(`oracle jdbc: ${out}`);
