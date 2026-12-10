import { useState, type ReactNode } from 'react';
import { L } from './i18n';
import { copyText } from './native';

type Part =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'term'; code: string }
  | { kind: 'table'; rows: string[][] };

const TERMINAL = /^(sh|bash|zsh|console|shell|terminal|output|log|powershell|ps1|cmd)$/i;

/**
 * Imported Codex replies carry markup meant for Codex's own renderer: file citations become the
 * file's name, and memory citations (internal bookkeeping, nothing to read) are dropped.
 */
function clean(text: string) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g, '')
    .replace(/:codex-file-citation\{[^}]*?path="([^"]+)"[^}]*\}/g, (_, p: string) => '`' + p.split(/[\\/]/).pop() + '`')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Codex saves a user turn with the editor context it sent along ("# Files mentioned by the user",
 * "# Context from my IDE setup") ahead of a "## My request" heading, and attached images as
 * <image> tags. Codex shows only the request, so imported turns do too.
 */
export function userText(text: string) {
  let s = text.replace(/\r\n/g, '\n');
  if (/^# (Files mentioned by the user|Context from my IDE setup)/.test(s)) {
    const at = [...s.matchAll(/^## My request(?: for Codex)?:[ \t]*$/gm)].pop();
    if (at) s = s.slice(at.index! + at[0].length);
  }
  return s
    .replace(/<image name=\[?([^\]>]+?)\]?(?:\s+path="[^"]*")?\s*>[\s\S]*?<\/image>/g, '[$1]')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parse(text: string): Part[] {
  const parts: Part[] = [];
  const lines = clean(text).split('\n');
  let i = 0;
  const para: string[] = [];
  const flush = () => {
    if (para.length) parts.push({ kind: 'p', text: para.join(' ').trim() });
    para.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+-]*)/);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      const code = body.join('\n');
      parts.push(TERMINAL.test(fence[1]) ? { kind: 'term', code } : { kind: 'code', lang: fence[1], code });
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const list = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)/);
    if (list) {
      flush();
      const ordered = /\d/.test(list[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*([-*•]|\d+[.)])\s+(.*)/);
        if (m) items.push(m[2]);
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) items[items.length - 1] += ' ' + lines[i].trim();
        else break;
        i++;
      }
      parts.push({ kind: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i]))
          rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      parts.push({ kind: 'table', rows });
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) {
      flush();
      parts.push({ kind: 'h', text: h[1] });
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      parts.push({ kind: 'quote', text: line.replace(/^>\s?/, '') });
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return parts;
}
/** Text units a search can land on, with the element id each renders under. */
export function units(text: string, key: string): [string, string][] {
  const out: [string, string][] = [];
  parse(text).forEach((p, i) => {
    if (p.kind === 'p' || p.kind === 'h' || p.kind === 'quote') out.push([plain(p.text), key + '-' + i]);
    if (p.kind === 'ul' || p.kind === 'ol') p.items.forEach((t, j) => out.push([plain(t), key + '-' + i + '-' + j]));
  });
  return out;
}
const plain = (t: string) => t.replace(/\*\*(.+?)\*\*/g, '$1');

export function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  text.split('`').forEach((seg, i) => {
    if (i % 2) out.push(<code className="ic" key={i}>{seg}</code>);
    else
      seg.split(/\*\*(.+?)\*\*/g).forEach((s, j) =>
        out.push(j % 2 ? <strong key={i + '-' + j}>{s}</strong> : s),
      );
  });
  return <>{out}</>;
}
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="codeb">
      <div className="codeh">
        <span>{lang || L('代码', 'Code')}</span>
        <button
          className="btn btn-g sm"
          aria-label={L('复制代码', 'Copy code')}
          onClick={() =>
            void copyText(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? L('已复制', 'Copied') : L('复制', 'Copy')}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
function Terminal({ code, title }: { code: string; title?: string }) {
  const lines = code.split('\n').length;
  const [open, setOpen] = useState(false);
  const long = lines > 6;
  return (
    <div className={'codeb term' + (long && !open ? ' clamp' : '')}>
      <div className="codeh">
        <span>{title ?? L('终端输出 · ' + lines + ' 行', 'Terminal output · ' + lines + ' lines')}</span>
        {long && (
          <button className="btn btn-g sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? L('收起', 'Collapse') : L('展开全部', 'Show all')}
          </button>
        )}
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
export { Terminal };
export function Prose({ text, id }: { text: string; id: string }) {
  return (
    <div className="prose">
      {parse(text).map((p, i) => {
        const key = id + '-' + i;
        switch (p.kind) {
          case 'p':
            return (
              <p key={i} id={key}>
                <Inline text={p.text} />
              </p>
            );
          case 'h':
            return (
              <h3 key={i} id={key}>
                <Inline text={p.text} />
              </h3>
            );
          case 'quote':
            return (
              <blockquote key={i} id={key}>
                <Inline text={p.text} />
              </blockquote>
            );
          case 'ul':
          case 'ol': {
            const Tag = p.kind;
            return (
              <Tag key={i}>
                {p.items.map((t, j) => (
                  <li key={j} id={key + '-' + j}>
                    <Inline text={t} />
                  </li>
                ))}
              </Tag>
            );
          }
          case 'code':
            return <CodeBlock key={i} lang={p.lang} code={p.code} />;
          case 'term':
            return <Terminal key={i} code={p.code} />;
          case 'table':
            return (
              <table key={i} className="md-table">
                <tbody>
                  {p.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) =>
                        j === 0 ? (
                          <th key={k}>
                            <Inline text={c} />
                          </th>
                        ) : (
                          <td key={k}>
                            <Inline text={c} />
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
        }
      })}
    </div>
  );
}
/** Cuts an excerpt at word boundaries, about 38 characters before the hit and 54 after. */
export function excerpt(txt: string, i: number, n: number) {
  let a = Math.max(0, i - 38);
  if (a > 0) {
    const s = txt.indexOf(' ', a);
    a = s >= 0 && s < i ? s + 1 : a;
  }
  let b = Math.min(txt.length, i + n + 54);
  if (b < txt.length) {
    const s = txt.lastIndexOf(' ', b);
    b = s > i + n ? s : b;
  }
  return {
    pre: (a > 0 ? '…' : '') + txt.slice(a, i),
    hit: txt.slice(i, i + n),
    post: txt.slice(i + n, b) + (b < txt.length ? '…' : ''),
  };
}
