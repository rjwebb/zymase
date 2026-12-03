/**
 * A small Markdown renderer for drafts and issue bodies: headings, paragraphs,
 * lists (nested, ordered, task), fenced code, blockquotes, rules, and inline
 * code, bold, italics and links. It builds React elements and never raw HTML,
 * so text from an issue cannot inject markup; HTML in the text shows as text.
 */

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

const indentOf = (line) => line.match(/^\s*/)[0].length;
const startsBlock = (line) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);

/** Markdown lines to block nodes. */
function parseBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted = [];
      while (i < lines.length && QUOTE.test(lines[i])) quoted.push(lines[i++].replace(QUOTE, ""));
      blocks.push({ type: "quote", children: parseBlocks(quoted) });
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      const base = item[1].length;
      const ordered = /\d/.test(item[2]);
      const items = [];
      let current = null;
      let contentIndent = 0;
      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(ITEM);
        if (m && m[1].length === base && /\d/.test(m[2]) === ordered) {
          current = { lines: [m[3]] };
          items.push(current);
          contentIndent = base + m[2].length + 1;
          i++;
        } else if (!l.trim()) {
          const next = lines.slice(i + 1).find((x) => x.trim());
          if (next === undefined || indentOf(next) <= base) {
            const nm = next?.match(ITEM);
            if (!(nm && nm[1].length === base && /\d/.test(nm[2]) === ordered)) break;
          }
          current.lines.push("");
          i++;
        } else if (indentOf(l) > base) {
          current.lines.push(l.slice(Math.min(indentOf(l), contentIndent)));
          i++;
        } else if (!startsBlock(l) && current.lines.at(-1)?.trim()) {
          current.lines.push(l); // a lazy continuation of the item's text
          i++;
        } else break;
      }
      blocks.push({
        type: "list",
        ordered,
        start: ordered ? Number.parseInt(item[2], 10) : 1,
        items: items.map((it) => parseBlocks(it.lines)),
      });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !startsBlock(lines[i])))
      para.push(lines[i++].trim());
    blocks.push({ type: "paragraph", text: para.join("\n") });
  }
  return blocks;
}

const INLINE =
  /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*(?!\s)([\s\S]+?)\*|(?<![\w])_(?!\s)([\s\S]+?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)]+[^\s<>).,;:!?'"])|\n/;
const SAFE_URL = /^(https?:|mailto:|#|\/|\.)/i;

/** Inline Markdown to React children. */
function inline(text, keyPrefix = "") {
  const out = [];
  let rest = text;
  let n = 0;
  while (rest) {
    const m = rest.match(INLINE);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const key = `${keyPrefix}${n++}`;
    if (m[1]) out.push(<code key={key}>{m[2].replace(/^ (.*) $/, "$1")}</code>);
    else if (m[3] || m[4]) out.push(<strong key={key}>{inline(m[3] ?? m[4], `${key}.`)}</strong>);
    else if (m[5] || m[6]) out.push(<em key={key}>{inline(m[5] ?? m[6], `${key}.`)}</em>);
    else if (m[7]) {
      out.push(
        SAFE_URL.test(m[8]) ? (
          <a key={key} href={m[8]} target="_blank" rel="noreferrer">
            {inline(m[7], `${key}.`)}
          </a>
        ) : (
          m[0]
        ),
      );
    } else if (m[9])
      out.push(
        <a key={key} href={m[9]} target="_blank" rel="noreferrer">
          {m[9]}
        </a>,
      );
    else out.push(<br key={key} />);
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

/** A list item's blocks; a lone paragraph renders without its <p>, as a tight list. */
function ItemBody({ blocks }) {
  const [first, ...more] = blocks;
  const task = first?.type === "paragraph" && first.text.match(/^\[([ xX])\]\s+([\s\S]*)$/);
  if (task) {
    return (
      <>
        <input type="checkbox" checked={task[1] !== " "} readOnly disabled /> {inline(task[2])}
        <Blocks blocks={more} />
      </>
    );
  }
  if (first?.type === "paragraph") {
    return (
      <>
        {inline(first.text)}
        <Blocks blocks={more} />
      </>
    );
  }
  return <Blocks blocks={blocks} />;
}

function Blocks({ blocks }) {
  return blocks.map((b, i) => {
    const key = `${b.type}${i}`;
    switch (b.type) {
      case "heading": {
        const H = `h${Math.min(b.level + 2, 6)}`;
        return <H key={key}>{inline(b.text)}</H>;
      }
      case "code":
        return (
          <pre key={key}>
            <code>{b.text}</code>
          </pre>
        );
      case "rule":
        return <hr key={key} />;
      case "quote":
        return (
          <blockquote key={key}>
            <Blocks blocks={b.children} />
          </blockquote>
        );
      case "list": {
        const List = b.ordered ? "ol" : "ul";
        return (
          <List key={key} start={b.ordered && b.start !== 1 ? b.start : undefined}>
            {b.items.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: items have no identity but their place
              <li key={j}>
                <ItemBody blocks={item} />
              </li>
            ))}
          </List>
        );
      }
      default:
        return <p key={key}>{inline(b.text)}</p>;
    }
  });
}

/**
 * `text` without HTML comments (`<!-- factory-packet … -->`), which GitHub
 * does not show either; a comment inside a code block is kept.
 */
function withoutComments(text) {
  let inCode = false;
  return text
    .replace(/\r\n?/g, "\n")
    .split(/(^(?:```|~~~).*$)/m)
    .map((chunk) => {
      if (/^(```|~~~)/.test(chunk)) {
        inCode = !inCode;
        return chunk;
      }
      return inCode ? chunk : chunk.replace(/<!--[\s\S]*?-->\n?/g, "");
    })
    .join("");
}

/** `text` as Markdown. */
export function Markdown({ text, className = "" }) {
  return (
    <div className={`markdown ${className}`}>
      <Blocks blocks={parseBlocks(withoutComments(text).split("\n"))} />
    </div>
  );
}
