// Developer-only step: refresh packages/desktop/providers.json from the open models.dev catalog (MIT).
// The app never fetches this at runtime. Usage: node scripts/update-presets.mjs [api.json path or URL]
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = process.argv[2] ?? 'https://models.dev/api.json'
const catalog = /^https:\/\//.test(source) ? await (await fetch(source)).json() : JSON.parse(readFileSync(source, 'utf8'))

// Ten common services first. Chinese names and aliases make the search box work in both languages.
const picks = [
  ['openai', 'OpenAI', ['GPT', 'ChatGPT']],
  ['anthropic', 'Anthropic', ['Claude']],
  ['google', '谷歌 Gemini', ['Gemini', 'Google AI Studio']],
  ['deepseek', '深度求索 DeepSeek', ['DeepSeek']],
  ['moonshotai-cn', '月之暗面 Kimi', ['Moonshot', 'Kimi']],
  ['zhipuai', '智谱 GLM', ['Zhipu', 'GLM', 'BigModel']],
  ['alibaba-cn', '阿里云百炼 通义千问', ['Qwen', 'DashScope', 'Bailian']],
  ['volcengine', '火山方舟 豆包', ['Doubao', 'Volcengine', 'Ark']],
  ['siliconflow-cn', '硅基流动', ['SiliconFlow']],
  ['openrouter', 'OpenRouter', ['OpenRouter']],
]
const defaults = {
  '@ai-sdk/openai': ['openai-responses', 'https://api.openai.com/v1'],
  '@ai-sdk/anthropic': ['anthropic', 'https://api.anthropic.com/v1'],
  '@ai-sdk/google': ['google', 'https://generativelanguage.googleapis.com/v1beta'],
}
const providers = []
for (const [id, zh, aliases] of picks) {
  const p = catalog[id]
  if (!p) { console.warn('skip missing', id); continue }
  const [protocol, base] = defaults[p.npm] ?? ['openai-chat', p.api]
  const api = String(p.api ?? base ?? '').replace(/\/+$/, '')
  if (!/^https:\/\//.test(api)) { console.warn('skip without https api', id); continue }
  const models = Object.values(p.models ?? {})
    .filter((m) => m.status !== 'deprecated')
    .sort((a, b) => String(b.release_date ?? '').localeCompare(String(a.release_date ?? '')))
    .slice(0, 40)
    .map((m) => ({
      id: m.id,
      name: m.name ?? m.id,
      tool_call: !!m.tool_call,
      structured_output: !!m.structured_output,
      reasoning: !!m.reasoning,
      limit: { context: m.limit?.context ?? null, output: m.limit?.output ?? null },
      cost: m.cost ? { input: m.cost.input ?? null, output: m.cost.output ?? null } : null,
    }))
  providers.push({ id, name: zh, aliases: [p.name, ...aliases], api, npm: p.npm, protocol, doc: p.doc ?? null, models })
}
const out = resolve(import.meta.dirname, '../packages/desktop/providers.json')
writeFileSync(out, JSON.stringify({ version: new Date().toISOString().slice(0, 10), source: 'https://models.dev (MIT)', providers }, null, 1) + '\n')
console.log('wrote', out, providers.length, 'providers')
