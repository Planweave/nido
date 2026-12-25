import { createAnthropic, createGoogleGenerativeAI, createOpenAI, createOpenAICompatible } from './vendor/ai.js'
import type { Provider } from './model-router.js'

/**
 * One AI SDK model per protocol (§4.2). Every request goes through `fetchImpl`, where the router enforces
 * redirect:'error', the response size cap, timeouts and cancellation. The SDK only speaks the protocol.
 */
export function languageModel(p:Provider, entry:{remoteId:string}, apiKey:string, fetchImpl:typeof fetch, headers:Record<string,string>={}) {
  const common = {baseURL:p.endpoint, apiKey, fetch:fetchImpl, headers}
  switch (p.protocol) {
    case 'openai-chat': return createOpenAICompatible({...common, name:'hive', includeUsage:true, supportsStructuredOutputs:true})(entry.remoteId)
    case 'openai-responses': return createOpenAI(common).responses(entry.remoteId)
    case 'anthropic': return createAnthropic(common)(entry.remoteId)
    case 'google': return createGoogleGenerativeAI(common)(entry.remoteId)
  }
}
