<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# Connections

## The New connection screen
**RizomaDB: New Connection** opens a screen with every engine as a card with its logo, grouped by type. Pick one and fill in the form.

- **Defaults per engine.** Host, port and the usual user are already there (for example PostgreSQL `postgres@localhost:5432/postgres`, MySQL and MariaDB `root`, SQL Server `sa`, Oracle `system` with service `FREEPDB1`, MongoDB and Redis with no user). Fields an engine does not need stay empty and optional.
- **TLS on your own machine.** For `localhost`, `127.0.0.1` and `::1` the TLS box starts unchecked, because local servers rarely speak TLS, and no warning is shown. Change the host to a remote one and it goes back to the engine's default; unchecking TLS for a remote host asks you to confirm.
- **Test connection** connects and pings without keeping anything. **Save connection** stores the profile and connects; if that fails you can fix the fields and retry, or choose **Save without connecting**.
- **Cloud services are not confirmed.** RizomaDB has only been tested against local engines and official emulators, never against a real cloud account (AWS, Google Cloud, Atlas, managed PostgreSQL/MySQL). Try a read-only user or a throwaway database first; see [Engines](../engines/README.md#cloud-and-managed-services-not-confirmed).
- Passwords, tokens and keys go to VS Code's **secret storage**. A shared catalog never contains them: each person types their own.

### Environments and protection
Every connection has an environment: **Dev**, **QA**, **Staging** or **Production** (stored as `dev`, `qa`, `staging` and `prod`, the names policy files use). Production is the only one that is read-only by default, and you can switch each Production connection to editable and back with the lock button; Staging asks before every write. Choose **New environment…** in the form to create your own: give it a name (lowercase letters, digits and dashes) and a protection:

| Protection | Effect |
|---|---|
| Ask before every write | A confirmation for every statement that changes data |
| Block writes | The environment is read-only |
| No protection | Nothing extra |

New environments are saved in the `rizomadb.environments` setting, where you can also edit them. They can only make things stricter than your policy files, never looser. See [Policies](../enterprise/policy.md).

### Network path
By default RizomaDB connects directly. Under **Network path** you can go through an **SSH tunnel** (key file or password, with strict host-key checking and a prompt for unknown hosts) or an **HTTP proxy** / **SOCKS5 proxy** (with optional user and password). A connection uses an SSH tunnel *or* a proxy, not both.

## Paste a JDBC URL
Most engines with a JDBC driver show a **JDBC URL** box at the top of the form. Paste a URL that starts with `jdbc:` and press **Fill the form** (or Enter): the host, port, database, user and options are copied into the fields below, and you can review them before saving. Nothing is connected or saved until you press **Test connection** or **Save connection**.

| Engine | Forms understood |
|---|---|
| Oracle | `jdbc:oracle:thin:@//host:1521/service`, `@host:1521/service`, `@host:1521:SID` (old-style SID), `user/password@…` and a full `(DESCRIPTION=…)` (the first address is used) |
| PostgreSQL, CockroachDB, YugabyteDB | `jdbc:postgresql://host:5432/db?sslmode=…&sslrootcert=…`, also `jdbc:postgresql:db` and several hosts (the first is used) |
| MySQL, MariaDB, TiDB | `jdbc:mysql://…`, `jdbc:mariadb://…` with `sslMode`, `useSSL` and `verifyServerCertificate` |
| SQL Server | `jdbc:sqlserver://host:1433;databaseName=db;user=…;encrypt=…;trustServerCertificate=…` |
| SQLite, DuckDB | `jdbc:sqlite:/path/to/file.db`, `jdbc:duckdb:/path/to/file.db` |
| ClickHouse, Trino, Cassandra, Elasticsearch/OpenSearch, Redis/Valkey, Neo4j, MongoDB | `jdbc:clickhouse://…`, `jdbc:trino://…/catalog/schema`, `jdbc:cassandra://…`, `jdbc:es://…`, `jdbc:redis://…`, `jdbc:neo4j://…`, `jdbc:mongodb://…` |

- **Passwords.** A password inside the URL goes to the password field, never to the URL box, and is kept in VS Code's secret storage only when you save. The box is emptied after filling.
- **What is refused, with a reason.** Oracle OCI (thick) URLs, TNS aliases and TCPS (TLS) are not supported; SQL Server integrated (Windows) security is not supported; a subprotocol RizomaDB has no connection for (for example DB2) is refused. A URL for another kind of database than the one you picked asks you to pick that engine first.
- **Notes.** When something in the URL is not used (for example SQL Server's instance name, Neo4j's Bolt port or an unknown option) the form tells you what was ignored.
- **Tested.** Reading every form above is covered by unit tests. Connecting from a URL was also tested against real PostgreSQL, MySQL, SQL Server and Oracle servers (service name, SID and descriptor); the other engines are tested as before, but not connected from a URL.

The same reader is used by **RizomaDB: Import Connections From Other Tools…** when you give it a `jdbc:` URL or when a DBeaver file contains one.

## Edit a saved connection
In **Saved connections**, press the pencil on a card. The same form opens filled in, with the password and the tunnel or proxy settings; use the eye button next to a password to show or hide it. **Save changes** keeps the connection's id, tags and read-only choice. If the connection is open it is closed so the next connect uses the new values. Press **Test connection** first if you want to check the changes: a failed test never touches the saved connection. Connections that come from a shared catalog cannot be edited here.

## Read-only and editable
The lock button on a saved connection (or **RizomaDB: Toggle Read-Only**) switches it between read-only and editable. Production connections start read-only; switching one to editable asks you to confirm, and every write on it still asks for confirmation. A policy (team, project or user file, or an environment set to "Block writes") that forbids writes cannot be overridden this way: the lock explains that a policy blocks it. The setting *Production is read-only by default* turns the starting state off for all `prod` connections.

An editor bound to a Production connection has a **red band** down its left edge, and the connection shows in red in the status bar; the results of a Production connection have a red band along the top. Turn the editor band and the red status off with `rizomadb.editor.productionBand`.

## Saved connections
The second tab of the same screen lists the connections you have. Each card shows the engine's logo, the environment, whether it is read-only or shared, the target (`host:port`) and its **database**, and whether it is connected. A **● Active** badge marks the one in use. The buttons connect or disconnect, open a new query, toggle read-only and delete.

## The connections tree
- Connections are grouped by engine type (turn this off with `rizomadb.explorer.groupByFamily`).
- Each row carries the engine's logo, the state (`connecting…`, `connected` or `disconnected`), `[ENVIRONMENT]`, the database and a dot for the active one. The state comes first so it is still visible in a narrow sidebar.
- Under a connection: **Tables** (or Collections, Keys, Indices, Labels, Measurements, depending on the engine) with a count, and **Views**.
- Hover a row for quick buttons. The view title has buttons for new connection, refresh, import, settings, the guide and **collapse all**.

## Several connections: which one is used
Nothing connects when VS Code starts: a connection opens the first time you expand it, run a query or press **Connect**, and it can close again on its own when it is idle (see *Connected, connecting, disconnected*). The connection **in use** is the one bound to the query editor you are looking at; with no editor bound it is the last one you ran something on. A new editor asks which connection to use when you first run a query.

To change it, click the connection name in the status bar (bottom left) or run **RizomaDB: Select Connection for This Editor**. The list marks the one in use, the ones already connected and the read-only ones. With a query editor open the choice applies to that editor, so two editors can use two different Oracle databases (with `rizomadb.connections.singleActive` on, switching between them reconnects). If a server does not answer, the attempt is abandoned after 45 seconds instead of staying "connecting".

## Connected, connecting, disconnected
A connection is **disconnected** until you use it, **connecting…** while the server answers, and **connected** afterwards. You see the state in three places: the connections tree, the status bar (a plug when connected, a spinner while connecting, a broken plug when disconnected, with the number of open connections in the tooltip) and the connection picker.

- **Connect** and **Disconnect** are buttons on the row of a connection and in its context menu. **RizomaDB: Disconnect All** (command palette) closes every open connection.
- Disconnecting a connection also collapses it in the tree, so redrawing the tree does not open it again.
- Several connections can be open at the same time: opening an Oracle one does not close a MongoDB one.
- **One connection open at a time.** With `rizomadb.connections.singleActive` (on by default), opening a connection closes the others; one that is running a statement stays open until it ends. A closed connection reconnects the next time you use it.
- **Idle connections stay open.** Set `rizomadb.connections.idleMinutes` to close a connection nobody has used for that many minutes (`0`, the default, never closes it); a notification then says so, with a **Reconnect** button. It is never closed while a statement is running. Oracle sessions also send a keep-alive probe every 2 minutes, so a firewall does not drop them while idle.

## Databases with thousands of tables
A tree node lists the first 2,000 tables and ends with an "…and N more" row. To reach any table, run **Open Table Data** from the command palette: it asks for a connection (and schema), then lets you type to narrow the list. In a schema with more than 1,500 tables, SQL completion knows the table names but not their columns, so it does not read the whole catalogue.

## The connection in use
The *active* connection is the one bound to the query editor you are in, or the last one that ran something. The status bar shows it as `[ENV] name · database`; click it to change the connection of the current editor.

## A read-only account for the server-side guarantee
Marking a connection read-only is enforced by RizomaDB (and by the server where the engine allows it). For a guarantee that does not depend on any client, give the connection a database account that can only read. Right-click the connection and choose **Generate Read-Only User Script…**: you pick the account name and RizomaDB opens a script in an editor. It never runs it and never writes a password: replace the `<choose-a-password>` placeholder and run it with an administrator account. Available for PostgreSQL, MySQL/MariaDB, ClickHouse and Redis/Valkey; each script was run against a real server and the new account was checked to read and to be refused writes (other engines say so instead of guessing).

## Import from other tools
**RizomaDB: Import Connections From Other Tools…** reads connection strings, `~/.pgpass`, `~/.my.cnf`, DBeaver and SQLTools files. See [Migrating](migration.md).

## Export and import connections
**Export Connections…** (in the `…` menu of the Connections view, or the command palette) asks which saved connections to include and writes them in one of two formats:
- **Encrypted with a passphrase (`.rzcat`)**: sealed with a passphrase you choose (AES-256-GCM, key derived with scrypt). Use it to send connections to someone or another machine through any channel; keep the passphrase apart. A wrong passphrase or an altered file is rejected whole.
- **Plain JSON (`.json`)**: readable, and in the same format as a team catalog, so it can be committed as `.rizomadb/connections.json`. Hosts and user names are visible.

**Import Exported Connections…** (same menu, or **Import Connections From Other Tools… → A RizomaDB export**) reads either format. When some connections already exist here (same id, or same name, engine and host), you choose once: skip them and keep yours, replace yours with the file's version (your saved passwords, tags and read-only choice stay), or import them as copies.

By default passwords are not written to either file: they stay in each person's secret storage and new connections ask for them on first connect. In the encrypted format you can choose **Include the saved passwords**: they go only inside the encrypted body, and whoever has the file and its passphrase can use them, so send the passphrase through another channel. On import, a file with passwords asks whether to store them in secure storage or leave them out. The plain JSON format never includes passwords. If a file carries a password or a connection string with credentials in plain text, that value is dropped on import instead of being saved. Importing never makes a connection editable in production.

## Share connections with a team
A catalog file (`.rizomadb/connections.json` in the project, or the file named in `rizomadb.catalog.teamFile`) lists connections without secrets; each person adds their own password the first time. Shared entries are read-only in the interface.
