// Stands in for @ai-sdk/gateway inside the vendor/ai.js bundle (see build.mjs).
// `ai` imports the Vercel AI Gateway eagerly; it is only reached when a model is given as a string id.
// Hive always passes a provider model object, so the gateway (and the Vercel OIDC and process-spawning
// code it pulls in) is left out. The error classes never match, so `ai`'s instanceof checks fall through.
class Never extends Error {
  static isInstance(_: unknown): boolean { return false }
}
export class GatewayError extends Never {}
export class GatewayAuthenticationError extends Never {}
export class GatewayWebhookVerificationError extends Never {}

function refuse(): never {
  throw Error('MODEL_REQUIRED')
}
const handler: ProxyHandler<typeof refuse> = { get: (target, key) => key in target ? Reflect.get(target, key) : refuse, apply: refuse }
export const gateway = new Proxy(refuse, handler)
export const createGateway = () => gateway
export const verifyGatewayWebhook = refuse
