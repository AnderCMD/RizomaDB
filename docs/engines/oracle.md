<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# Oracle Database

**Level:** 1 · **Versions tested in CI:** Oracle Free 23ai (Thin mode and compatibility mode) and Oracle Database 11g XE 11.2 (compatibility mode); 12c–21c expected, not tested

## Authentication and transport
user/password via thin mode (no Oracle Client needed); wallet/Kerberos NOT implemented. Connect with a **service name** or, for old databases, a **SID**; both can be filled from a `jdbc:oracle:thin:` URL (see [Connections](../guides/connections.md#paste-a-jdbc-url)). TCPS (TLS), TNS aliases and OCI URLs are NOT supported. Tested against Oracle Free 23ai by service name, SID and descriptor, and against Oracle 11g XE by SID. The Oracle Client "thick" mode is NOT supported.

## Oracle 11g and older: compatibility mode
The Thin mode reaches Oracle Database 12.1 and later. When a server answers that it is older (NJS-138), RizomaDB switches by itself to its **compatibility mode**: a small Java process (`rizoma-oracle-bridge.jar`, RizomaDB's own code) that uses Oracle's JDBC Thin driver `ojdbc8` 19.33, which ships inside the extension. Nothing is downloaded, and the database does not have to change.

- **Needs Java 8 or later** on the machine. RizomaDB uses `rizomadb.oracle.javaPath` if set, else `JAVA_HOME`, else (macOS) `/usr/libexec/java_home`, else `java` on the `PATH`. Without Java the connection fails with a message that says so.
- **Connect through Java (JDBC)** in the connection form forces this mode for any server (useful when the Thin mode cannot negotiate, for example an old password verifier).
- On servers before 12c, the `FETCH FIRST n ROWS ONLY` that RizomaDB writes is rewritten with `ROWNUM`, and the schema list leaves out the database's own accounts by name (there is no `ORACLE_MAINTAINED` column).
- Cancel sends an in-band break (`oracle.net.disableOob`), because the out-of-band one is dropped by many firewalls and by Docker's port forwarding.
- Tested against Oracle Database 11g XE 11.2.0.2 (`gvenzl/oracle-xe:11-slim`) with the conformance kit (streaming, cancel, transactions, parameters, 64-bit integers, dictionary) in `packages/drivers/oracle/src/jdbc.test.ts`, and the grid's statements in `apps/extension/src/lib/oracleGrid.integration.test.mts`. Oracle 9i and 10g: not tested (ojdbc8 supports 11.2 and later).

## Capabilities
Same as PostgreSQL; EXPLAIN via PLAN_TABLE. Synonyms are listed in the tree (a **Synonyms** group per schema: the schema's own, plus public synonyms of user schemas under the current one) and completed like the tables they name.

## PL/SQL: output, compilation errors and stored code
* **DBMS_OUTPUT** is enabled for every session (`dbms_output.enable(null)`). After each statement that is not a query, and after one that fails, RizomaDB reads the pending lines in one round trip and shows them in the results' **Messages** panel. Up to 200,000 characters are kept per statement; the panel says how many lines were left out.
* **Compilation errors**: after `CREATE … PROCEDURE | FUNCTION | PACKAGE [BODY] | TRIGGER | TYPE [BODY]`, RizomaDB reads `ALL_ERRORS` for that unit and lists each error with its line and column. Oracle itself only says "created with compilation errors".
* **Stored code in the tree**: each schema has **Procedures**, **Functions** and **Packages** groups (from `ALL_OBJECTS`); a unit that does not compile is marked *invalid* (a package when its spec or body is). **Open Source** builds `CREATE OR REPLACE …` from `ALL_SOURCE` (a package gives its spec and its body, each ended by `/`), in an editor bound to the connection, so running it recompiles the unit.

All three are tested against Oracle Free 23ai in Thin mode and through JDBC, and against Oracle 11g XE (`packages/drivers/oracle/src/plsql.test.ts`). Triggers and types are compiled and checked but not listed in the tree.

## Editing tables without a primary key
A unique index on `NOT NULL` columns identifies rows when there is one; otherwise RizomaDB edits by **ROWID**: the grid reads `ROWIDTOCHAR(ROWID)` as a hidden column named `ROWID`, and each change is `… WHERE ROWID = CHARTOROWID(:n)`. That reaches one row exactly, also with duplicate rows and LOB columns; a row deleted meanwhile is reported as a conflict and nothing is applied. Tested against Oracle Free 23ai in `packages/core/src/editing.test.ts`.

## Dictionary reads
Schema, completion and the tree read the data dictionary (`ALL_*` views) through the same session as your statements, so each read is limited to 30 seconds (a timeout is reported as such, not as a hang). A failed or slow schema read is not retried for 2 minutes. On a server with more than 50 schemas, completion first reads your own schema and a few more; typing `OTHER_SCHEMA.` reads that schema then, once.

## Type notes
NUMBER read as text and converted (exact); CLOB and NCLOB as text, BLOB as bytes. Column types show their size: `VARCHAR2(10)`, `NUMBER(10,2)`, `RAW(16)`

## Read-only enforcement
No session read-only mode: client-side statement guard. `DBMS_SESSION.SLEEP` cannot be interrupted by cancel; CPU-bound queries can

## External tools
none (Data Pump needs vendor tools)

## Driver license
oracledb thin (Apache-2.0 OR UPL-1.0). Compatibility mode: Oracle JDBC Thin `ojdbc8` 19.33.0.0 under the Oracle Free Use Terms and Conditions, shipped unmodified with its license text (`dist/jdbc/ojdbc8-LICENSE.txt` in the extension); see [Third-party licenses](../legal/third-party-licenses.md)

## Table screen (filter, paging, column menu)
Verified against a real server in `apps/extension/src/lib/engines.integration.test.mts`: Oracle Free 23ai (filter, paging, column rename/type/default/NOT NULL/add/drop; names are the upper-case ones Oracle stores).

## Running the integration tests
`docker compose -f test/compose/docker-compose.yml up -d oracle oracle11` then `RZ_ENGINES=oracle pnpm test` (`oracle11` is an x86 image: on Apple Silicon it runs emulated and takes a few minutes to start; see `test/compose/docker-compose.yml` for ports and `packages/test-engines` for the helpers).
