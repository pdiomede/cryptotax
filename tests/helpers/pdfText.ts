import { inflateSync } from "node:zlib";

/**
 * Text of a PDF made by react-pdf with the built-in Helvetica fonts: inflates every
 * content stream and decodes the hex strings of its Tj/TJ operators. One line per
 * text run, so wrapped table cells come out as several lines.
 */
export function pdfText(buf: Buffer): string {
  const raw = buf.toString("latin1");
  const lines: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    let content: string;
    try {
      content = inflateSync(buf.subarray(start, end)).toString("latin1");
    } catch {
      continue;
    }
    for (const op of content.matchAll(/\[(.*?)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g)) {
      const body = op[1] ?? `<${op[2]}>`;
      let line = "";
      for (const h of body.matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], "hex").toString("latin1");
      lines.push(line);
    }
  }
  return lines.join("\n");
}
