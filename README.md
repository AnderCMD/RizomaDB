<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-horizontal-dark.svg">
    <img src="assets/brand/logo-horizontal-light.svg" alt="RizomaDB" width="420">
  </picture>
</p>

**All your databases, one place. Free.**

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/AnderCMD.rizomadb-client?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=AnderCMD.rizomadb-client)
[![License](https://img.shields.io/github/license/AnderCMD/RizomaDB)](LICENSE)

English · [Español](README.es.md)

A multi-engine database client for VS Code (and VSCodium, Cursor, Windsurf): Apache-2.0, no telemetry, no accounts, no locked features. [Documentation site](https://andercmd.github.io/RizomaDB/en/)

> **Status: 1.5.0.** Published on the VS Code Marketplace; each [GitHub release](https://github.com/AnderCMD/RizomaDB/releases) also carries the VSIX, with checksums and a build attestation. It builds, installs and passes its tests against real engines, and the project owner did a manual screen-reader pass on macOS, Windows and Linux with no problems found. Some things are **not confirmed**, above all real cloud accounts: see the honest [acceptance checklist](docs/release/v1-checklist.md).

## What it does
- **Connect** to 25 engines from a screen of logos, with the usual host, port and user already filled in (or paste a JDBC URL); environments (Dev, QA, Staging, Production or your own) with protection; SSH tunnels and HTTP/SOCKS5 proxies; secrets only in VS Code's secret storage (or, if you choose, inside an encrypted connections export). Connections are grouped by type in the tree, with the active one and its database in the status bar, and you can export and import them, encrypted with a passphrase or as plain JSON.
- **Query** in each engine's language with a Run button above every statement, Run all, Explain, parameters, a searchable history screen and notebooks.
- **Explore and edit** in a results grid built for it: sort, filter (in the rows or in the database, with operators such as `>10`, `10..20` or `null`), count rows, resize, hide, record panel, copy/save as CSV/TSV/JSON/Markdown, paging with *Load more*, an editable query line, and **editing a cell in place** (also in tables without a primary key; on Oracle by ROWID) with pending changes you review and apply in one transaction. Rename, retype or drop a column from its menu.
- **Design and move data**: table designer, ER diagrams, schema compare and docs, import/export, backup/restore, data compare/sync and test-data generation.
- **Govern**: layered policies where the strictest wins, one policy and audit point for every write path, column masking, shared catalogs without secrets.
- **Optional extras**: an AI assistant (off by default, schema only) and a read-only MCP server with guardrails.
- **English and Spanish**, switchable inside the extension, and an interactive **guide** that walks you through it.

## Engines
Tested against real servers: PostgreSQL (and CockroachDB, YugabyteDB), MySQL/MariaDB (and TiDB), SQL Server, Oracle (also 11g and other versions before 12.1, through an Oracle JDBC driver that ships with the extension; needs Java 8+), SQLite, MongoDB, Redis/Valkey, ClickHouse, Elasticsearch/OpenSearch, DuckDB, Neo4j, DynamoDB (Local), InfluxDB 2 and 3, Cassandra/ScyllaDB, Firestore (emulator), Trino, and **HydraDB (experimental)**. What each one supports is in the [capability matrix](docs/reference/engine-matrix.md); limits are on each engine's page in [docs/engines](docs/engines/README.md). **Not confirmed:** real cloud accounts (AWS, Google Cloud, MongoDB Atlas and managed PostgreSQL/MySQL services) have never been tested, so test with a read-only user or a throwaway database before relying on them; Redshift, Snowflake and BigQuery are not implemented. See [Cloud and managed services](docs/engines/README.md#cloud-and-managed-services-not-confirmed).

## Install
Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=AnderCMD.rizomadb-client) (`AnderCMD.rizomadb-client`), or run `code --install-extension AnderCMD.rizomadb-client`. To install a specific build instead, download the `.vsix` from the latest [release](https://github.com/AnderCMD/RizomaDB/releases), check it against `SHA256SUMS`, and run `code --install-extension rizomadb-client-1.5.0.vsix`. To build it yourself:
```bash
pnpm install
pnpm --filter rizomadb-client package
code --install-extension apps/extension/rizomadb-client-1.5.0.vsix
```
Then click the RizomaDB icon, or run **RizomaDB: Open the Guide**. Full walk-through: [Getting started](docs/guides/getting-started.md).

## Documentation
[Getting started](docs/guides/getting-started.md) · [Connections](docs/guides/connections.md) · [The query editor](docs/guides/query-editor.md) · [The results grid](docs/guides/results-grid.md) · [Using the keyboard](docs/guides/keyboard.md) · [Editing data](docs/guides/editing-data.md) · [Language and settings](docs/guides/language-and-settings.md) · [Troubleshooting](docs/guides/troubleshooting.md) · [Help test RizomaDB](docs/guides/help-test.md) · [Settings](docs/reference/settings.md) and [commands](docs/reference/commands.md) reference · [Policies](docs/enterprise/policy.md) · [Threat model](docs/security/threat-model.md) · [CI/CD](docs/ci-cd.md) · [Design guide](docs/design/design-guide.md) · [AGENTS.md](AGENTS.md) · [Writing a driver](docs/drivers/authoring.md)

## Development
```bash
pnpm install
docker compose -f test/compose/docker-compose.yml up -d postgres   # or any engine you want to test
pnpm lint && pnpm build && pnpm typecheck && pnpm test
node scripts/gen-reference.mjs        # regenerates the settings/commands/engine reference pages
```
Building needs Node.js, pnpm and a **JDK 9 or later** (`javac`, for the Oracle compatibility bridge); the build downloads the Oracle JDBC driver from Maven Central once and checks its SHA-256.
`dev` is the integration branch and `main` is what is deployed (the docs site); CI runs on both. See [CONTRIBUTING.md](CONTRIBUTING.md), [docs/ci-cd.md](docs/ci-cd.md).

## License
Apache-2.0. Third-party licenses: [docs/legal/third-party-licenses.md](docs/legal/third-party-licenses.md). [Code of conduct](CODE_OF_CONDUCT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md).
