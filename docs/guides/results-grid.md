<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# The results grid

Opening a table or running a query shows the rows in a grid built for exploring. Every button is an icon with a label when you hover or focus it.

## Anatomy
1. **Header**: the connection (logo, name, environment), the table, and a status such as `1 000 rows · 12 ms · more rows available`.
2. **Tabs** (only for tables): **Data**, **Properties**, **Relations**, **DDL**.
3. **Query line**: the statement that produced the rows. **It is editable.**
4. **Filter bar** (tables and single-`SELECT` queries of the supported engines): filter and order in the database. The button is hidden where it does not apply.
5. **Toolbar**: find, filters per column, show/hide columns, record panel, compact rows, copy, save, run again, shortcuts.
6. **Edit bar** (editable results): edit, add row, delete, undo, redo, review SQL, discard, **Apply**.
7. **Messages** (only when there are some): what the server printed beside the result, such as Oracle `DBMS_OUTPUT` or compilation errors. It can be copied or hidden, and it is cleared by the next run.
8. **Grid**, then a **footer** with the row count (and **Count rows**, for the total in the database), time and statistics of the selected column. Results of a **Production** connection have a red band along the top.

## The query line
The line shows only the active statement: comments and blank lines are left out (optimizer hints such as `/*+ … */` stay), and that is also what runs and what the history keeps. Comments inside stored code (a procedure, a trigger) are kept. Change the text and press the play button or **Ctrl/⌘+Enter** to run it; **Esc** puts the original back. Edited text is a **new query**: its result is editable only when it still reads one table whole (`SELECT * FROM table …`). If you have pending edits you are asked before they are discarded. Unchanged text just re-runs the table view. The other two buttons copy the query or open it in a normal editor.

## Filtering in the database
The condition and order boxes are folded to leave room for the results: press the filter-and-order button in the toolbar to open them. A filter that is active keeps them open. A query you ran is filtered by reading it as a subquery (`SELECT * FROM (your query) …`).

The **filters per column** narrow the rows already loaded as you type. On SQL engines, press **Enter** in one to search the **whole table** in the database instead: each column's text becomes a condition, added to the filter box so you can see and edit it.

| You type | Keeps the rows where the column… |
|---|---|
| `abc` | contains `abc` (case-insensitive where the engine allows it); `_` and `%` are plain characters here |
| `!abc` | does not contain `abc` (empty cells are kept) |
| `ab%`, `%ab`, `a%b` | matches the pattern: `%` stands for any text, so `ab%` starts with `ab` and `%ab` ends with it; `!ab%` leaves those out |
| `=a\|b\|c`, `!=a\|b` | is one of the values / none of them (`IN` / `NOT IN`) |
| `=abc`, `!=abc` (or `<>abc`) | is exactly / is not `abc` |
| `>10`, `>=10`, `<10`, `<=10` | compares with the value: numbers as numbers, `2024-01-31` (optionally with a time) as a date on date columns, the rest as text |
| `10..20` | is between both values, both included |
| `null` (or `empty`, `vacío`) / `!null` | is empty (NULL, or empty text) / is not |

The same operators apply to the rows already loaded. A large text or binary column (an Oracle CLOB, for example) can be searched but not compared.

## Counting rows
When you open a table on PostgreSQL, MySQL, SQL Server or Oracle, the footer first shows an **approximate** count, `≈ N in the table`, read from the engine's table statistics (`pg_class.reltuples`, `information_schema.tables.table_rows`, `sys.partitions`, `ALL_TABLES.NUM_ROWS`) without reading the table. Statistics can be out of date, and a table never analyzed has none, so nothing is shown then. The footer's **Count rows** button runs `SELECT COUNT(*)` over the whole table or query in the database, with the filter applied, and shows the total. It runs only when you press it (a count can be slow on a big table), through the same connection and policy as your statements.

For tables, a bar under the query line changes the statement itself, so paging and editing keep working:

| Engine | Filter box | Order box |
|---|---|---|
| SQL engines | a condition: `age > 30 AND city = 'Lima'` | `name DESC` |
| MongoDB | a Mongo query: `{ "status": "A" }` | a sort: `{ "total": -1 }` |
| Elasticsearch / OpenSearch | search text: `level:error` | `timestamp:desc` |
| Neo4j | a condition on `n`: `n.age > 30` | `n.name` |

Press Enter (or the check button) to apply and **Esc** (or the cross) to clear. The text is placed in a statement by one checked function: `;`, comments and unpaired brackets are refused, and the statement still goes through the policy. This is different from the **funnel in the toolbar**, which filters only the rows already loaded.

## Working with columns
Click a column name to **sort** (ascending, descending, none). Drag the edge to **resize** (double-click fits the content). The **⋮** menu of a header, or a right-click on it, offers: sort, clear sorting, filter this column, fit width, hide, **column statistics…**, copy name, copy values. *Column statistics* opens a small panel with the number of values, nulls and distinct values, the minimum and maximum (plus average and sum for numbers) and a bar chart: the most frequent values, or a histogram for a numeric column with many distinct values. It is computed over the rows shown in the grid (filters apply), not over the whole table. Hidden columns come back from the columns button. Widths and hidden columns are remembered per result shape.

For SQL tables the same menu can change the structure: **Rename column…**, **Change type…**, **Toggle NOT NULL**, **Set default…**, **Add column…**, **Drop column…**. Each shows the exact SQL and asks for confirmation; destructive changes are flagged and policies apply. SQLite cannot alter some things in place and tells you so.

## Cells, rows and the record panel
- Right-click a cell: copy, copy row as JSON, filter by this value, open the record panel, edit, set NULL, set to empty text, delete row.
- Click the number at the left of a row to select it; Ctrl/⌘ toggles and Shift selects a range. **Select all** is the check in the corner.
- **Record panel** (Alt+Enter): one row as a form, with previous/next, copy as JSON, per-field copy and NULL buttons and JSON formatting.
- Booleans show ✓/✗, numbers are right-aligned, NULL and DEFAULT are marked, and key (🔑) and NOT NULL (*) are marked in the header.

## Copy and save
The copy and save buttons export **what you see** (visible columns, current order and filter) or only the selected rows, as **CSV, TSV, JSON or Markdown**. For very large results use **Export Data…**, which streams to a file.

## Paging
A table opens with a first page (`rizomadb.table.openRows`, 200); a query starts with `rizomadb.query.pageSize` (1000). If more rows exist, the footer shows **Load N more** and **Load all**; the new rows are appended without losing your sort, filters or selection. `rizomadb.query.maxRows` (100 000) is the most rows kept in one view; past it the footer tells you to refine the query or export.

How it works, honestly: the query is run again and the rows already shown are skipped, which works on **every** engine. The database does the work again up to that point, so very deep pages are slower, and without an `ORDER BY` the engine is not obliged to return rows in the same order twice. For a stable result on a changing table, sort it. If you have pending edits you must apply or discard them before loading more.

On by default (turn off with `rizomadb.query.keysetPaging`): a table is opened sorted by its primary key, and *Load more* asks the database for the rows **after** the last key instead of skipping rows, so deep pages stay as fast as the first. It is tested on SQLite, PostgreSQL, MySQL, SQL Server and Oracle; other engines, tables without a primary key, keys that are not numbers or text, and a custom sort typed in the filter box keep skipping rows. Because the table is then ordered by its key, the row order differs from the engine's natural order. Without it, every *Load more* would run the statement again and read and discard all the rows already shown, which gets slow on tables with millions of rows.

## Pin a results tab
Press the **pin** in the results toolbar (or run **RizomaDB: Pin Results Tab**) to keep the results you are looking at. The tab stays as it is and the next query opens in a new results tab. A pinned tab has a 📌 in its title; close it when you no longer need it.

## Where results open
`rizomadb.results.location`: `bottom` (the lower half under the editor, the default), `full` (the whole editor area) or `beside`.

## Shortcuts
| Keys | Action |
|---|---|
| Arrows, Home/End, PageUp/PageDown | Move between cells |
| Shift + ↑/↓ | Extend the row selection |
| Space | Select or unselect the row |
| Ctrl/⌘ + A | Select all rows |
| Enter, F2, double-click | Edit the cell |
| Delete | Set NULL, or delete the selected rows |
| Ctrl/⌘ + Z / Y | Undo / redo |
| Ctrl/⌘ + C | Copy the cell or the selected rows |
| Ctrl/⌘ + F | Find in results |
| Alt + Enter | Record panel |
| Shift + F10 | Context menu |
| Esc | Clear the selection |

The keyboard button in the toolbar lists them in the application.
