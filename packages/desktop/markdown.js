// Shows Markdown results as a readable page. Every piece of text is escaped, so
// HTML inside a result is displayed and never run.
import { esc } from './timeline/timeline.js'

function inline(text) {
  // Code is taken out first: markers inside it are literal.
  return text
    .split(/(`[^`]+`)/)
    .map((part) =>
      /^`[^`]+`$/.test(part)
        ? `<code>${esc(part.slice(1, -1))}</code>`
        : esc(part)
            .replace(
              /\[([^\]]+)\]\((https?:[^\s)]+)\)/g,
              '<a href="$2" title="$2" target="_blank" rel="noopener noreferrer">$1</a>',
            )
            .replace(/\*\*(?=\S)(.+?\S|\S)\*\*/g, '<strong>$1</strong>')
            .replace(/~~(?=\S)(.+?)~~/g, '<del>$1</del>')
            .replace(/(^|[^*\w])\*(?=\S)([^*]*\S)\*(?![*\w])/g, '$1<em>$2</em>'),
    )
    .join('')
}

const cells = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'))
const divider = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const bullet = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const special = /^\s*(#{1,6}\s|>|```|~~~|([-*_])(\s*\2){2,}\s*$)/

function list(rows) {
  // Rows are { depth, ordered, start, text }. Deeper rows nest inside the row before them.
  let html = ''
  for (let i = 0; i < rows.length; ) {
    const { depth, ordered, start } = rows[i]
    const tag = ordered ? 'ol' : 'ul'
    html += ordered && start !== 1 ? `<ol start="${start}">` : `<${tag}>`
    while (i < rows.length && rows[i].depth <= depth && rows[i].ordered === ordered) {
      const row = rows[i++]
      const nested = []
      while (i < rows.length && rows[i].depth > depth) nested.push(rows[i++])
      const task = row.text.match(/^\[([ xX])\]\s+(.*)$/s)
      html += `<li>${task ? (task[1] === ' ' ? '☐ ' : '☑ ') : ''}${inline(task ? task[2] : row.text)}${nested.length ? list(nested) : ''}</li>`
    }
    html += `</${tag}>`
  }
  return html
}

export function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const html = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = line.match(/^\s*(```|~~~)/)
    if (fence) {
      const body = []
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i])
      i++
      html.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`)
      continue
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/)
    if (heading) {
      html.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html.push('<hr>')
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const body = []
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      html.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`)
      continue
    }
    if (line.includes('|') && divider.test(lines[i + 1] ?? '')) {
      const head = cells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(cells(lines[i++]))
      html.push(
        `<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => {
            // Extra cells are kept: a result must never lose text on screen.
            const width = Math.max(head.length, r.length)
            return `<tr>${Array.from({ length: width }, (_, n) => `<td>${inline(r[n] ?? '')}</td>`).join('')}</tr>`
          })
          .join('')}</tbody></table></div>`,
      )
      continue
    }
    if (bullet.test(line)) {
      const rows = []
      while (i < lines.length) {
        const item = lines[i].match(bullet)
        if (item && !special.test(lines[i])) {
          rows.push({
            depth: item[1].replace(/\t/g, '    ').length,
            ordered: /\d/.test(item[2]),
            start: parseInt(item[2]) || 1,
            text: item[3],
          })
        } else if (/^\s+\S/.test(lines[i]) && !special.test(lines[i])) {
          rows.at(-1).text += '\n' + lines[i].trim()
        } else if (!lines[i].trim() && bullet.test(lines[i + 1] ?? '')) {
          // A blank line between items does not end the list.
        } else break
        i++
      }
      html.push(list(rows))
      continue
    }
    const body = [line]
    for (i++; i < lines.length && lines[i].trim() && !special.test(lines[i]) && !bullet.test(lines[i]); i++) {
      if (lines[i].includes('|') && divider.test(lines[i + 1] ?? '')) break
      body.push(lines[i])
    }
    html.push(`<p>${inline(body.join('\n'))}</p>`)
  }
  return html.join('')
}

/** The first line of real text, without markers. */
export function excerpt(text, length = 90) {
  const line =
    String(text ?? '')
      .split('\n')
      .map((l) => l.replace(/^[\s#>*+-]+|[*`|]/g, '').trim())
      .find(Boolean) ?? ''
  return line.length > length ? line.slice(0, length) + '…' : line
}
