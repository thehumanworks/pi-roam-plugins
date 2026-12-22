// A signed-in activation stays pinned to this Pi session until disabled.
// Undefined is an unconfirmed Astra selection, never permission to use a key.
export type Route = "native" | "codex" | "local";

export function pinFor(current: string | undefined, candidate: Route | undefined, session: string) {
  return current ?? (candidate === "codex" || candidate === undefined ? session : undefined);
}

export function allowedRoute(pin: string | undefined, candidate: Route | undefined, session: string) {
  return pin === undefined || (pin === session && candidate === "codex") ? candidate : undefined;
}
