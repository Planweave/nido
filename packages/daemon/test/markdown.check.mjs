import assert from 'node:assert/strict'
import test from 'node:test'
import { excerpt, renderMarkdown } from '../../../dist/connect/app/web/markdown.js'

test('成果按标题、表格、列表和代码排版', () => {
  const html = renderMarkdown(
    '# 结论\n\n**先做**缓存 `a*b*`\n\n| 项 | 值 |\n| --- | --- |\n| 登录 | 1 | 多出 |\n\n1. 甲\n   - 乙\n2. 丙\n\n```\n**原样**\n```\n> 引用',
  )
  assert.match(html, /<h1>结论<\/h1>/)
  assert.match(html, /<strong>先做<\/strong>缓存 <code>a\*b\*<\/code>/)
  assert.match(html, /<th>项<\/th>.*<td>登录<\/td><td>1<\/td><td>多出<\/td>/)
  assert.match(html, /<ol><li>甲<ul><li>乙<\/li><\/ul><\/li><li>丙<\/li><\/ol>/)
  assert.match(html, /<pre><code>\*\*原样\*\*<\/code><\/pre>/)
  assert.match(html, /<blockquote><p>引用<\/p><\/blockquote>/)
  assert.equal(excerpt('\n## **结论**\n正文'), '结论')
})

test('成果里的网页代码只显示不执行', () => {
  const html = renderMarkdown(
    '<img src=x onerror=alert(1)>\n\n[点我](javascript:alert(1)) [x](https://a.b/"onmouseover="alert(1))\n\n- <script>1</script>\n\n| <b>a</b> |\n| --- |\n| `<i>` |',
  )
  assert.doesNotMatch(html, /<(img|script|b|i)\b|href="javascript|" ?onmouseover="/)
  assert.match(html, /&lt;img/)
})

test('任何内容都不会丢失或卡住', () => {
  for (const text of ['-', '- ', '* * *', '|', '| a |\n|---|', '```\n没有结尾', '>', '   - 深\n- 浅\n1. 换', '-a\n  b', '#', '1)', '**', '- x\n\n\ny']) {
    const shown = renderMarkdown(text).replace(/<[^>]+>/g, '')
    for (const word of text.match(/[a-z\u4e00-\u9fff]+/g) ?? []) assert(shown.includes(word), text)
  }
})
