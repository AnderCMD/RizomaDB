// SPDX-License-Identifier: Apache-2.0
// RizomaDB Oracle compatibility bridge: one JDBC Thin connection, driven by newline-delimited JSON on stdin/stdout.
// Used for Oracle servers older than 12.1, which node-oracledb's Thin mode cannot reach. Java 8 or later.

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.util.*;

public final class RizomaOracleBridge {
  private static PrintWriter out;
  private static Connection conn;
  private static volatile Statement running;
  /** An open result: rows are sent a batch at a time, the next batch only when asked (so the reader sets the pace). */
  private static ResultSet cursor;
  private static Statement cursorStmt;
  private static int cursorCols;
  private static int[] cursorKinds;

  public static void main(String[] args) throws Exception {
    out = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8), false);
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    // Work runs on its own thread so that "cancel" can be read and acted on while a statement runs.
    final java.util.concurrent.LinkedBlockingQueue<Map<String, Object>> work = new java.util.concurrent.LinkedBlockingQueue<>();
    Thread worker = new Thread(() -> {
      while (true) {
        Map<String, Object> m;
        try { m = work.take(); } catch (InterruptedException e) { return; }
        Object id = m.get("id");
        try { handle(m); }
        catch (SQLException e) { error(id, e.getErrorCode(), e.getMessage()); }
        catch (Throwable e) { error(id, 0, String.valueOf(e.getMessage() != null ? e.getMessage() : e)); }
        if ("close".equals(m.get("op"))) { System.exit(0); }
      }
    }, "rizoma-oracle-worker");
    worker.setDaemon(true);
    worker.start();
    String line;
    while ((line = in.readLine()) != null) {
      if (line.isEmpty()) continue;
      @SuppressWarnings("unchecked") Map<String, Object> m = (Map<String, Object>) new Json(line).value();
      if ("cancel".equals(m.get("op"))) { Statement s = running; if (s != null) try { s.cancel(); } catch (SQLException ignored) { } continue; }
      work.put(m);
    }
    // stdin closed: the extension went away.
    try { if (conn != null) conn.close(); } catch (SQLException ignored) { }
    System.exit(0);
  }

  @SuppressWarnings("unchecked")
  private static void handle(Map<String, Object> m) throws Exception {
    Object id = m.get("id");
    String op = (String) m.get("op");
    switch (op) {
      case "connect": {
        Properties p = new Properties();
        p.setProperty("user", str(m.get("user")));
        p.setProperty("password", str(m.get("password")));
        // Old servers often lack the client's time zone region (ORA-01882): send an offset instead.
        p.setProperty("oracle.jdbc.timezoneAsRegion", "false");
        p.setProperty("oracle.net.CONNECT_TIMEOUT", "20000");
        // Cancel with an in-band marker: out-of-band TCP data (the default break) is dropped by many firewalls and NATs.
        p.setProperty("oracle.net.disableOob", "true");
        Object extra = m.get("props");
        if (extra instanceof Map) for (Map.Entry<String, Object> e : ((Map<String, Object>) extra).entrySet()) p.setProperty(e.getKey(), str(e.getValue()));
        DriverManager.setLoginTimeout(30);
        conn = DriverManager.getConnection(str(m.get("url")), p);
        conn.setAutoCommit(true);
        DatabaseMetaData md = conn.getMetaData();
        Map<String, Object> r = reply(id);
        r.put("version", md.getDatabaseProductVersion());
        r.put("major", md.getDatabaseMajorVersion());
        send(r);
        return;
      }
      case "exec": {
        closeCursor();
        String sql = str(m.get("sql"));
        List<Object> params = (List<Object>) m.getOrDefault("params", Collections.emptyList());
        Map<String, Object> named = (Map<String, Object>) m.get("named");
        int batch = ((Number) m.getOrDefault("batch", 500)).intValue();
        Statement st;
        boolean hasResult;
        if (params.isEmpty() && named == null) {
          st = conn.createStatement();
          running = st;
          try { hasResult = st.execute(sql); } finally { running = null; }
        } else {
          PreparedStatement ps = conn.prepareStatement(sql);
          if (named != null) {
            // Named binds (:name) are bound by name, so a name used twice gets one value.
            oracle.jdbc.OraclePreparedStatement ops = ps.unwrap(oracle.jdbc.OraclePreparedStatement.class);
            for (Map.Entry<String, Object> e : named.entrySet()) bindAtName(ops, e.getKey(), e.getValue());
          } else for (int i = 0; i < params.size(); i++) bind(ps, i + 1, params.get(i));
          st = ps;
          running = st;
          try { hasResult = ps.execute(); } finally { running = null; }
        }
        if (!hasResult) {
          Map<String, Object> r = reply(id);
          r.put("affected", st.getUpdateCount());
          r.put("done", true);
          st.close();
          send(r);
          return;
        }
        ResultSet rs = st.getResultSet();
        rs.setFetchSize(Math.max(1, Math.min(batch, 1000)));
        ResultSetMetaData md = rs.getMetaData();
        int n = md.getColumnCount();
        List<Object> cols = new ArrayList<>();
        int[] kinds = new int[n];
        for (int i = 1; i <= n; i++) {
          Map<String, Object> c = new LinkedHashMap<>();
          c.put("name", md.getColumnLabel(i));
          c.put("type", md.getColumnTypeName(i));
          c.put("precision", md.getPrecision(i));
          c.put("scale", md.getScale(i));
          c.put("size", md.getColumnDisplaySize(i));
          cols.add(c);
          kinds[i - 1] = md.getColumnType(i);
        }
        cursor = rs; cursorStmt = st; cursorCols = n; cursorKinds = kinds;
        Map<String, Object> r = reply(id);
        r.put("columns", cols);
        send(r);
        return;
      }
      case "call": {
        // A PL/SQL block whose binds are all OUT, in the order they appear: each entry of "outs" is "clob" or "number".
        List<Object> outs = (List<Object>) m.getOrDefault("outs", Collections.emptyList());
        try (CallableStatement cs = conn.prepareCall(str(m.get("sql")))) {
          for (int i = 0; i < outs.size(); i++) cs.registerOutParameter(i + 1, "clob".equals(outs.get(i)) ? Types.CLOB : Types.NUMERIC);
          running = cs;
          try { cs.execute(); } finally { running = null; }
          List<Object> values = new ArrayList<>();
          for (int i = 0; i < outs.size(); i++) {
            if ("clob".equals(outs.get(i))) {
              Clob c = cs.getClob(i + 1);
              values.add(c == null ? null : c.getSubString(1, (int) c.length()));
              if (c != null) c.free();
            } else {
              BigDecimal d = cs.getBigDecimal(i + 1);
              values.add(d == null ? null : d.toPlainString());
            }
          }
          Map<String, Object> r = reply(id);
          r.put("values", values);
          send(r);
        }
        return;
      }
      case "fetch": fetch(id, ((Number) m.getOrDefault("batch", 500)).intValue()); return;
      case "closeCursor": closeCursor(); send(reply(id)); return;
      case "autoCommit": conn.setAutoCommit(Boolean.TRUE.equals(m.get("value"))); send(reply(id)); return;
      case "commit": conn.commit(); send(reply(id)); return;
      case "rollback": conn.rollback(); send(reply(id)); return;
      case "close": closeCursor(); if (conn != null) conn.close(); send(reply(id)); return;
      default: error(id, 0, "Unknown operation: " + op);
    }
  }

  private static void fetch(Object id, int batch) throws SQLException {
    if (cursor == null) { Map<String, Object> r = reply(id); r.put("rows", Collections.emptyList()); r.put("more", false); send(r); return; }
    List<Object> rows = new ArrayList<>();
    boolean more = true;
    running = cursorStmt;
    try {
      while (rows.size() < batch) {
        if (!cursor.next()) { more = false; break; }
        List<Object> row = new ArrayList<>(cursorCols);
        for (int i = 1; i <= cursorCols; i++) row.add(read(cursor, i, cursorKinds[i - 1]));
        rows.add(row);
      }
    } finally { running = null; }
    if (!more) closeCursor();
    Map<String, Object> r = reply(id);
    r.put("rows", rows);
    r.put("more", more);
    send(r);
  }

  private static void closeCursor() {
    try { if (cursor != null) cursor.close(); } catch (SQLException ignored) { }
    try { if (cursorStmt != null) cursorStmt.close(); } catch (SQLException ignored) { }
    cursor = null; cursorStmt = null;
  }

  /** NUMBER travels as text (no double rounding), dates as epoch milliseconds, binary as base64. */
  private static Object read(ResultSet rs, int i, int kind) throws SQLException {
    switch (kind) {
      case Types.NUMERIC: case Types.DECIMAL: case Types.INTEGER: case Types.BIGINT: case Types.SMALLINT: case Types.TINYINT: {
        BigDecimal b = rs.getBigDecimal(i);
        return b == null ? null : b.toPlainString();
      }
      case Types.FLOAT: case Types.DOUBLE: case Types.REAL: case 100: case 101: {   // 100/101: BINARY_FLOAT/BINARY_DOUBLE
        double d = rs.getDouble(i);
        if (rs.wasNull()) return null;
        if (Double.isNaN(d) || Double.isInfinite(d)) return String.valueOf(d);
        return d;
      }
      case Types.DATE: case Types.TIMESTAMP: {
        Timestamp t = rs.getTimestamp(i);
        if (t == null) return null;
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("$d", t.getTime());
        return o;
      }
      case Types.BINARY: case Types.VARBINARY: case Types.LONGVARBINARY: case Types.BLOB: {
        byte[] b = rs.getBytes(i);
        if (b == null) return null;
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("$b", Base64.getEncoder().encodeToString(b));
        return o;
      }
      default: return rs.getString(i);
    }
  }

  @SuppressWarnings("unchecked")
  private static Object value(Object v) {
    if (v instanceof Map) {
      Map<String, Object> o = (Map<String, Object>) v;
      if (o.containsKey("$d")) return new Timestamp(((Number) o.get("$d")).longValue());
      if (o.containsKey("$b")) return Base64.getDecoder().decode(str(o.get("$b")));
      if (o.containsKey("$n")) return new BigDecimal(str(o.get("$n")));
    }
    return v;
  }
  private static void bind(PreparedStatement ps, int i, Object raw) throws SQLException {
    Object v = value(raw);
    if (v == null) ps.setNull(i, Types.VARCHAR);
    else if (v instanceof Double) { double d = (Double) v; if (d == Math.rint(d) && Math.abs(d) < 9.007199254740992E15) ps.setLong(i, (long) d); else ps.setDouble(i, d); }
    else if (v instanceof Boolean) ps.setInt(i, (Boolean) v ? 1 : 0);
    else ps.setObject(i, v);
  }
  private static void bindAtName(oracle.jdbc.OraclePreparedStatement ps, String name, Object raw) throws SQLException {
    Object v = value(raw);
    if (v == null) ps.setNullAtName(name, Types.VARCHAR);
    else ps.setObjectAtName(name, v);
  }

  private static String str(Object o) { return o == null ? "" : o.toString(); }
  private static Map<String, Object> reply(Object id) { Map<String, Object> r = new LinkedHashMap<>(); r.put("id", id); return r; }
  private static void error(Object id, int code, String message) {
    Map<String, Object> r = reply(id);
    Map<String, Object> e = new LinkedHashMap<>();
    e.put("code", code);
    e.put("message", message == null ? "" : message);
    r.put("error", e);
    send(r);
  }
  private static synchronized void send(Map<String, Object> m) {
    StringBuilder sb = new StringBuilder();
    Json.write(sb, m);
    out.print(sb);
    out.print('\n');
    out.flush();
  }

  /** The small JSON reader and writer this protocol needs (no third-party library). */
  static final class Json {
    private final String s; private int i;
    Json(String s) { this.s = s; }
    Object value() {
      ws();
      char c = s.charAt(i);
      if (c == '{') { i++; Map<String, Object> m = new LinkedHashMap<>(); ws(); if (s.charAt(i) == '}') { i++; return m; }
        while (true) { ws(); String k = string(); ws(); i++; m.put(k, value()); ws(); char d = s.charAt(i++); if (d == '}') return m; } }
      if (c == '[') { i++; List<Object> l = new ArrayList<>(); ws(); if (s.charAt(i) == ']') { i++; return l; }
        while (true) { l.add(value()); ws(); char d = s.charAt(i++); if (d == ']') return l; } }
      if (c == '"') return string();
      if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
      if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
      if (s.startsWith("null", i)) { i += 4; return null; }
      int st = i; while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
      return Double.valueOf(s.substring(st, i));
    }
    private void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
    private String string() {
      StringBuilder b = new StringBuilder(); i++;
      while (true) {
        char c = s.charAt(i++);
        if (c == '"') return b.toString();
        if (c != '\\') { b.append(c); continue; }
        char e = s.charAt(i++);
        switch (e) {
          case 'n': b.append('\n'); break; case 'r': b.append('\r'); break; case 't': b.append('\t'); break;
          case 'b': b.append('\b'); break; case 'f': b.append('\f'); break;
          case 'u': b.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); i += 4; break;
          default: b.append(e);
        }
      }
    }
    @SuppressWarnings("unchecked")
    static void write(StringBuilder b, Object v) {
      if (v == null) b.append("null");
      else if (v instanceof String) quote(b, (String) v);
      else if (v instanceof Boolean || v instanceof Integer || v instanceof Long) b.append(v);
      else if (v instanceof Double) b.append(((Double) v).toString());
      else if (v instanceof Map) { b.append('{'); boolean f = true; for (Map.Entry<String, Object> e : ((Map<String, Object>) v).entrySet()) { if (!f) b.append(','); f = false; quote(b, e.getKey()); b.append(':'); write(b, e.getValue()); } b.append('}'); }
      else if (v instanceof List) { b.append('['); boolean f = true; for (Object o : (List<Object>) v) { if (!f) b.append(','); f = false; write(b, o); } b.append(']'); }
      else quote(b, v.toString());
    }
    private static void quote(StringBuilder b, String s) {
      b.append('"');
      for (int k = 0; k < s.length(); k++) {
        char c = s.charAt(k);
        switch (c) {
          case '"': b.append("\\\""); break; case '\\': b.append("\\\\"); break;
          case '\n': b.append("\\n"); break; case '\r': b.append("\\r"); break; case '\t': b.append("\\t"); break;
          default: if (c < 0x20 || c == 0x2028 || c == 0x2029) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
        }
      }
      b.append('"');
    }
  }
}
