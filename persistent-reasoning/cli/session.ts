import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { allowedRoute, pinFor } from "../core/routes.ts";
import { transition, type Event, type State } from "../core/state.ts";
import { codex } from "../strategies/codex/cli.ts";
import { native } from "../strategies/native/cli.ts";
import { portable } from "../strategies/portable/cli.ts";
import { NAME, notify, status } from "./commands.ts";
import { BLOCKED, routeFor, verifyChatGPT } from "./route.ts";
import { isControlTool } from "./tools.ts";

/** A session owns the login pin. A user submission owns its deadline and resources. */
export function createSession(pi: ExtensionAPI, now: () => number) {
  let state: State = { phase: "off" };
  let pin: string | undefined;
  let owner: string | undefined;
  let task: AbortController | undefined;
  const added = new Set<string>();
  const session = { now, state: () => state, signal: () => task?.signal, admit, step, render };
  const signedIn = codex(pi, session);
  const hosted = native(pi, session);
  const local = portable(pi, session);

  function step(event: Event): State {
    state = transition(state, event, now());
    return state;
  }

  function selection(ctx: ExtensionContext) {
    return allowedRoute(pin, routeFor(ctx), ctx.sessionManager.getSessionId());
  }

  // Explicit enablement or starting a user task can accept the current selection.
  // Neither a status read nor another enable may undo an existing pin.
  function activate(ctx: ExtensionContext) {
    const id = ctx.sessionManager.getSessionId();
    const candidate = routeFor(ctx);
    pin = pinFor(pin, candidate, id);
    return allowedRoute(pin, candidate, id);
  }

  function describe(ctx: ExtensionContext) {
    return status(state, state.phase === "ready" ? selection(ctx) : undefined, local.phase());
  }

  function render(ctx: ExtensionContext) {
    if (ctx.hasUI) ctx.ui.setStatus(NAME, state.phase === "off" ? undefined : `persistent · ${describe(ctx)}`);
  }

  function clear(ctx: ExtensionContext, type: "disable" | "settle", completed = false) {
    hosted.reset(completed && state.phase === "running" && state.route === "native");
    step({ type });
    if (type === "disable") pin = undefined;
    owner = undefined;
    task?.abort();
    task = undefined;
    local.reset();
    if (added.size) {
      const tools = pi.getActiveTools();
      if (tools.some(name => added.has(name))) pi.setActiveTools(tools.filter(name => !added.has(name)));
      added.clear();
    }
    render(ctx);
  }

  function set(ctx: ExtensionContext, on: boolean) {
    if (on) {
      if (step({ type: "enable" }).phase === "ready") activate(ctx);
      render(ctx);
    } else {
      const running = state.phase === "running";
      clear(ctx, "disable");
      if (running) ctx.abort();
    }
  }

  function stop(ctx: ExtensionContext, reason: "expired" | "incompatible", message: string) {
    step({ type: "stop", reason });
    task?.abort();
    local.reset();
    ctx.abort();
    render(ctx);
    notify(ctx, message, "warning");
  }

  function admit(ctx: ExtensionContext) {
    if (state.phase === "stopped") { ctx.abort(); return; }
    if (ctx.signal?.aborted || (state.phase !== "running" && pin === undefined)) return;
    const route = selection(ctx);
    if (pin !== undefined && route !== "codex") {
      stop(ctx, "incompatible", BLOCKED);
      return;
    }
    if (state.phase !== "running") return;
    const next = step({ type: "check" });
    if (next.phase !== "running") {
      stop(ctx, "expired", "Persistent deadline reached. Submit a new prompt to start another turn.");
      return;
    }
    if (owner !== ctx.model?.provider || next.route !== route || (route === "native" && !hosted.matches(ctx))) {
      stop(ctx, "incompatible", "Provider, login method or session changed. Start a new turn with the selected model.");
      return;
    }
    return next;
  }

  function begin(ctx: ExtensionContext, user: boolean, options: { selectedTools: string[] }) {
    if (state.phase === "running" || state.phase === "stopped") { admit(ctx); return; }
    const ready = state.phase === "ready";
    const route = ready && user ? activate(ctx) : undefined;
    const wanted = route === "codex" ? signedIn.tools : route === "local" ? local.begin(ctx) : [];
    // Reconcile restored declarations, including a CLI restart with the flag off.
    const tools = options.selectedTools;
    const retained = tools.filter(name => !isControlTool(name) || wanted.includes(name));
    if (retained.length !== tools.length) options.selectedTools = retained;
    if (route !== "native") hosted.discardCarry();
    if (!route) {
      if (ready && (user || !selection(ctx))) stop(ctx, "incompatible", BLOCKED);
      return;
    }
    owner = ctx.model?.provider;
    step({ type: "begin", route });
    if (route === "native") hosted.begin(ctx);
    else {
      task = new AbortController();
      const registered = pi.getAllTools();
      for (const name of wanted) {
        const selected = options.selectedTools;
        if (selected.length && !selected.includes(name) && registered.some(tool => tool.name === name)) {
          selected.push(name);
          added.add(name);
        }
      }
    }
    render(ctx);
    if (!ctx.hasUI) notify(ctx, describe(ctx));
    return route;
  }

  async function headers(ctx: ExtensionContext, headers: object) {
    if (pin === undefined || ctx.signal?.aborted) return;
    const active = state;
    if (active.phase === "stopped") return ctx.abort();
    const verified = selection(ctx) === "codex" && await verifyChatGPT(ctx, headers);
    if (state !== active || ctx.signal?.aborted) return;
    if (!verified) stop(ctx, "incompatible", BLOCKED);
    else admit(ctx);
  }

  function request(ctx: ExtensionContext, payload: unknown) {
    const turn = admit(ctx);
    try {
      if (turn?.route === "codex") return signedIn.request(payload, turn.deadline, now());
      if (turn?.route === "native") return hosted.request(payload, ctx);
    } catch (error) {
      // Pi only logs a thrown handler error and can send the original body.
      stop(ctx, "incompatible", error instanceof Error ? error.message : "Unsupported Responses request.");
    }
  }

  return { state: session.state, enabled: () => state.phase !== "off", pinned: () => pin !== undefined,
    set, describe, render, clear, admit, begin, headers, request, local, hosted };
}
