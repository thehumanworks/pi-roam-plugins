import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ASTRA, isAstraEndpoint, isAstraResponses } from "../core/astra.ts";
import type { Route } from "../core/routes.ts";

export const BLOCKED = "Codex mode requires Pi's built-in openai/gpt-6.3-astra on OpenAI Responses with ChatGPT sign-in. Restore that selection or use /persistent off before switching routes.";

/** An unavailable or incompatible ChatGPT selection is not a portable task. */
export function routeFor({ model, modelRegistry }: ExtensionContext): Route | undefined {
  if (model?.provider !== "openai" || model.id !== ASTRA) return "local";
  try {
    const oauth = modelRegistry.isUsingOAuth(model);
    if (oauth === false) return isAstraResponses(model) ? "native" : "local";
    if (oauth === true && isAstraEndpoint(model) &&
        !modelRegistry.getRegisteredProviderIds().includes(model.provider) &&
        modelRegistry.getProvider(model.provider)?.auth.oauth?.isSubscription === true) return "codex";
  } catch {
    // An unknown login type must not enable the API-key beta or the classifier.
  }
}

/**
 * Pi resolves credentials just before before_provider_headers. isUsingOAuth,
 * however, reads an availability snapshot. Refresh only that provider, offline,
 * so a logout in another process cannot silently select an environment key.
 */
export async function verifyChatGPT(ctx: ExtensionContext, headers: object): Promise<boolean> {
  try {
    // Pi's SDK adds its authorization later. Reject explicit header overrides
    // without reading their values or ever asking Pi for a credential.
    if (Object.keys(headers).some(name => name.toLowerCase() === "authorization")) return false;
    const timeout = AbortSignal.timeout(5000);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
    const { aborted, errors } = await ctx.modelRegistry.refresh({ providers: ["openai"], allowNetwork: false, signal });
    return !signal.aborted && !aborted && !errors.size && routeFor(ctx) === "codex";
  } catch {
    return false;
  }
}
