import { tokenize, type Dialect } from "./tokenizer.js";

/** Optimizer hints (Oracle /*+ … *\/, --+) and MySQL conditional code (/*! … *\/) change what runs: never removed. */
const meaningful = (c: string) => /^\/\*[+!]|^--\+/.test(c);
/** Only these statements lose their inner comments: in a CREATE PROCEDURE, a view or a trigger the comments are part of the stored source. */
const PLAIN = /^(select|with|insert|update|delete|merge|values|table|explain)$/i;

/**
 * The statement without its comments and the blank lines they leave, so what is shown (and run, and kept in the
 * history) is only the active SQL. Strings, quoted names and dollar-quoted bodies are left exactly as written.
 */
export function stripComments(sql: string, dialect: Dialect = "ansi"): string {
  const toks = tokenize(sql, dialect);
  const first = toks.find((x) => x.type !== "ws" && x.type !== "comment");
  const inner = !!first && first.type === "word" && PLAIN.test(first.text);
  const out: { type: string; text: string }[] = [];
  let seenCode = false;
  for (const x of toks) {
    if (x.type === "comment" && !meaningful(x.text) && (inner || !seenCode)) {
      // A comment that ends a line keeps the line break; trailing spaces before it go too.
      const prev = out.at(-1);
      if (prev?.type === "ws") prev.text = prev.text.replace(/[ \t]+$/, "");
      if (x.text.startsWith("--") || x.text.startsWith("#")) continue;
      // A block comment between two words leaves one space so they do not join.
      out.push({ type: "ws", text: prev && prev.type !== "ws" ? " " : "" });
      continue;
    }
    if (x.type !== "ws" && x.type !== "comment") seenCode = true;
    if (x.type === "ws" && out.at(-1)?.type === "ws") { out.at(-1)!.text += x.text; continue; }
    out.push({ type: x.type, text: x.text });
  }
  // In a plain statement blank lines (left by removed comments or written by hand) collapse to one line break, keeping the next line's indentation.
  return out.map((x) => (inner && x.type === "ws" && x.text.includes("\n") ? `\n${x.text.slice(x.text.lastIndexOf("\n") + 1)}` : x.text)).join("").trim();
}
