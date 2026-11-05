import { Script } from "node:vm";

export function assertClassicWidgetHtml(html) {
  if (typeof html !== "string" || !html.trim()) throw new Error("Widget HTML is empty.");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  if (scripts.length === 0) throw new Error("Widget HTML contains no inline scripts.");

  for (const [index, [, attributes, source]] of scripts.entries()) {
    if (/\bsrc\s*=/i.test(attributes)) throw new Error("Widget HTML contains an external script.");
    if (/\btype\s*=\s*["']module["']/i.test(attributes)) {
      throw new Error("Widget HTML contains a module script; Codex requires classic scripts.");
    }
    try {
      new Script(source, { filename: `native-widget-script-${index + 1}.js` });
    } catch (cause) {
      throw new Error(`Widget classic script ${index + 1} does not parse: ${cause.message}`, { cause });
    }
  }

  const shellMarkup = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "");
  for (const [pattern, label] of [
    [/<link\b[^>]+\bhref\s*=/i, "external link tag"],
    [/<iframe\b/i, "iframe tag"],
    [/<(?:object|embed|base)\b/i, "embedded/base tag"],
  ]) {
    if (pattern.test(shellMarkup)) throw new Error(`Widget HTML contains an unsupported ${label}.`);
  }
  for (const [, , rawValue] of shellMarkup.matchAll(/\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi)) {
    const value = rawValue.trim();
    if (value && !/^(?:#|data:|blob:|about:blank\b)/i.test(value)) {
      throw new Error(`Widget HTML contains an external resource: ${value}`);
    }
  }
  if (/\bfetch\s*\(/i.test(html) && !html.includes("__COWART_WIDGET_FETCH_GUARD__")) {
    throw new Error("Widget HTML contains fetch() without the widget fetch guard.");
  }
  return { scriptCount: scripts.length, bytes: Buffer.byteLength(html) };
}
