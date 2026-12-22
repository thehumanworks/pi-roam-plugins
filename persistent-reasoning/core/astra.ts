export const ASTRA_BASE = "https://api.openai.com/v1";
export const ASTRA = "gpt-6.3-astra";
export const ENCRYPTED = "reasoning.encrypted_content";
type Selection = { provider: string; api: string; id: string };

export function isAstraResponses(model: Selection | undefined): boolean {
  return model?.id === ASTRA && model.provider === "openai" && model.api === "openai-responses";
}

export function isAstraEndpoint(model: { id: string; api: string; baseUrl: string }) {
  return model.id === ASTRA && model.api === "openai-responses" && model.baseUrl === ASTRA_BASE;
}
