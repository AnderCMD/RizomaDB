<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# Settings reference

Every setting of the extension. Open the settings screen with **RizomaDB: Open Settings** to change them with a form; each change is saved to your user settings as you make it. Settings marked *machine-overridable* can also be set by an administrator.

| Setting | Type | Default | What it does |
|---|---|---|---|
| `rizomadb.language` | string (`auto`, `en`, `es`) | `auto` | Language of the RizomaDB screens and messages: `auto` follows the VS Code display language, or force `en` or `es`. Command and setting names always follow VS Code. |
| `rizomadb.environments` | list | `[]` | Extra environments next to Dev, QA, Staging and Production, e.g. `{ "name": "uat", "protection": "confirm" }`. Protection: `none`, `confirm` (ask before every write) or `readOnly` (block writes). Add one from the New connection screen too. |
| `rizomadb.format.keywordCase` | string (`upper`, `lower`, `preserve`) | `upper` | Letter case of SQL keywords (`SELECT`, `FROM`…) when you format a query. `preserve` keeps them as you typed them. Indentation always follows the editor: `editor.tabSize` and `editor.insertSpaces` (or `[sql]` overrides and detected indentation). Like every `rizomadb.format.*` setting, it can be set per workspace or inside `"[sql]"`. |
| `rizomadb.format.dataTypeCase` | string (`upper`, `lower`, `preserve`) | `preserve` | Letter case of data types (`integer`, `varchar`…) when you format a query. |
| `rizomadb.format.functionCase` | string (`upper`, `lower`, `preserve`) | `preserve` | Letter case of function names (`count`, `coalesce`…) when you format a query. |
| `rizomadb.format.indentStyle` | string (`standard`, `tabularLeft`, `tabularRight`) | `standard` | Layout of formatted queries. `standard` puts each clause on its own line and indents its contents; `tabularLeft` and `tabularRight` align the contents in a column after the keywords (aligned with spaces even when the editor indents with tabs). |
| `rizomadb.format.logicalOperatorNewline` | string (`before`, `after`) | `before` | Whether `AND` and `OR` start a new line (`before`) or end the previous one (`after`) when you format a query. |
| `rizomadb.format.expressionWidth` | number | `50` | Parenthesized expressions up to this many characters stay on one line when you format a query; longer ones are split. |
| `rizomadb.format.linesBetweenQueries` | number | `1` | Empty lines between statements when you format a query. |
| `rizomadb.format.denseOperators` | boolean | `false` | Write operators without spaces around them (`a=1` instead of `a = 1`) when you format a query. |
| `rizomadb.format.newlineBeforeSemicolon` | boolean | `false` | Put each statement's closing `;` on a line of its own when you format a query. |
| `rizomadb.editor.codeLens` | boolean | `true` | Show Run and Explain buttons above each statement in query editors, plus Run all and the connection in use. |
| `rizomadb.editor.highlightStatement` | boolean | `true` | Highlight the statement under the cursor in query editors. |
| `rizomadb.editor.productionBand` | boolean | `true` | Mark editors bound to a Production connection with a red band along the left edge, and the connection in the status bar in red. |
| `rizomadb.explorer.groupByFamily` | boolean | `true` | Group the connections in the tree by engine type (relational, document, key-value…). |
| `rizomadb.results.location` | string (`bottom`, `full`, `beside`) | `bottom` | Where query results and opened tables appear: `bottom` (lower half under the editor, default), `full` (the whole editor area) or `beside` (next to the editor). |
| `rizomadb.security.confirmDestructive` | boolean | `true` | Ask for confirmation before destructive statements (DROP, TRUNCATE, UPDATE/DELETE without WHERE). Read-only blocking is never affected by this setting. |
| `rizomadb.security.prodReadOnlyByDefault` | boolean | `true` | Treat Production connections as read-only. Each one can still be made editable with the lock button (and back to read-only) when you need to change something. |
| `rizomadb.query.pageSize` | number | `1000` | Rows loaded per page of query results. "Load more" in the results view fetches the next page on every engine. |
| `rizomadb.query.keysetPaging` | boolean | `true` | Page tables by their primary key instead of skipping rows. "Load more" then starts right after the last row, so it stays fast on large tables. Opening a table sorts it by its key. SQLite, PostgreSQL, MySQL, SQL Server and Oracle only; other engines and tables without a primary key keep skipping rows. A custom sort in the filter box also keeps skipping rows. |
| `rizomadb.query.maxRows` | number | `100000` | Maximum rows kept in one result view across all loaded pages. |
| `rizomadb.query.timeoutSeconds` | number | `0` | Query timeout in seconds (0 = none). |
| `rizomadb.connections.idleMinutes` | number | `0` | Close a connection nobody has used for this many minutes; it reconnects the next time you use it (0 = never close automatically). |
| `rizomadb.connections.singleActive` | boolean | `true` | Keep one connection open at a time: opening another closes the rest (one that is running a statement stays open until it ends). Each reconnects the next time you use it. |
| `rizomadb.oracle.javaPath` | string | *(empty)* | Java runtime used to connect to Oracle Database older than 12.1 (compatibility mode, through the JDBC driver included with RizomaDB). Leave empty to use `JAVA_HOME` or `java` on the `PATH`. Java 8 or later. |
| `rizomadb.history.enabled` | boolean | `true` | Record executed statements in a local history file (secrets are redacted). |
| `rizomadb.history.retentionDays` | number | `90` | Days to keep history entries. |
| `rizomadb.edit.applyImmediately` | boolean | `false` | Save each cell edit as soon as you confirm it, without pressing Apply. On `dev` connections it applies silently; every other environment still asks first, and policies and read-only rules always apply. |
| `rizomadb.edit.withoutPrimaryKey` | boolean | `true` | Let you edit tables that have no primary key (SQL engines with transactions). Rows are identified by a unique index on NOT NULL columns when there is one, otherwise by the values of their columns (floating-point, date/time, binary, JSON and large-object columns are not compared). Every change must match exactly one row: if two identical rows match, the whole batch is rolled back. |
| `rizomadb.table.openRows` | number | `200` | Rows loaded when opening a table. |
| `rizomadb.policy.team` | object | `{}` | Team policy layer (same format as `.rizomadb/policy.json`). Deploy it through managed VS Code settings; project and user layers can only make it stricter. |
| `rizomadb.catalog.teamFile` | string | *(empty)* | Path of a shared connection catalog file (no secrets). |
| `rizomadb.audit.enabled` | boolean | `true` | Write a local audit trail of every statement (literals are removed). |
| `rizomadb.audit.path` | string | *(empty)* | Audit file path (default: the extension's storage folder). |
| `rizomadb.audit.includeValues` | boolean | `false` | Keep literal values in audit entries. Off by default so the log holds no data. |
| `rizomadb.mcp.autoRegister` | boolean | `false` | Offer the read-only RizomaDB MCP server to VS Code's MCP client when a folder has `.rizomadb/mcp.json` (made by *RizomaDB: Generate MCP Configuration*). Off by default; the database password is asked when the server starts. |
| `rizomadb.ai.enabled` | boolean | `false` | Turn on AI assistance. Off by default: nothing is sent anywhere until you enable it and confirm each remote request. |
| `rizomadb.ai.provider` | string (`openai-compatible`, `anthropic`) | `openai-compatible` | API style: `openai-compatible` (Ollama, LM Studio, OpenAI, …) or `anthropic`. |
| `rizomadb.ai.endpoint` | string | `http://localhost:11434/v1` | Base URL of the model API. Local endpoints (localhost) send nothing off your machine. |
| `rizomadb.ai.model` | string | `llama3.1` | Model name to request. |
| `rizomadb.ai.redactLiterals` | boolean | `true` | Replace literal values in your SQL with `?` before it is included in a request. |

*Generated by `scripts/gen-reference.mjs` from the extension manifest; do not edit by hand.*
