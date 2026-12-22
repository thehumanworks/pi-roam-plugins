// Embed the actual TypeScript decisions as finite proof obligations for TLC.
import { activeDeadline, MAX_SLEEP_MS, WINDOW_MS, isExpired, sleepUntil, turnDeadline } from "../core/budget.ts";
import { allowedRoute, pinFor } from "../core/routes.ts";
import { transition } from "../core/state.ts";
import { astraRequest } from "../strategies/codex/request.ts";
import { persistentRequest } from "../strategies/native/responses.ts";
import { decide, policy, verdict } from "../strategies/portable/decision.ts";

function tla(value) {
  if (value === undefined) return "None";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return JSON.stringify(value);
}
function observe(expr, value) {
  console.log(`ASSUME (${expr}) = ${tla(value)}`);
}

console.log("---- MODULE Runtime ----\nEXTENDS Completion");
for (const gate of ["open", "pending", "spent"]) {
  const state = { phase: "running", route: "local", deadline: 2, gate };
  for (const type of ["claim", "resolve", "evidence"]) {
    const next = transition(state, { type }, 1);
    if (next.phase !== "running" || next.deadline !== 2 || next.route !== "local") throw Error("Unexpected state");
    console.log(`ASSUME Gate("${gate}", "${type}") = "${next.gate}"`);
  }
}
const candidates = new Map([
  ["openai/gpt-6-luna", "luna"],
  ["google/gemini-decision-2", "gemini"],
  ["typesafe/jev-latest", "jev"],
]);
for (let mask = 0; mask < 8; mask++) {
  const enabled = [...candidates].filter((_, i) => mask & (1 << i));
  const registry = {
    findOfType: () => true,
    getAvailableOfType: (_, provider) => enabled.map(([name]) => {
      const [owner, id] = name.split("/");
      return { provider: owner, id };
    }).filter(model => model.provider === provider),
    classify: () => ({ stopReason: "stop", answers: { proceed: { type: "bool", probability: 1 } } }),
  };
  const result = await decide(registry, {}, {}, new AbortController().signal, 100, () => 0);
  const available = enabled.map(([, tag]) => JSON.stringify(tag)).join(",");
  const selected = result.model ? candidates.get(result.model) : "self";
  console.log(`ASSUME Choose({${available}}) = "${selected}"`);
}
const { threshold } = policy({});
for (let p = 0; p <= 100; p++) {
  console.log(`ASSUME Verdict(${p}) = "${verdict(p / 100, threshold)}"`);
}

// Both sessions, including a change of session under an existing pin. Unknown
// selection and no pin are values, not omitted combinations.
const routes = ["native", "codex", "local"];
for (const session of ["A", "B"]) {
  for (const pin of [undefined, "A", "B"]) {
    for (const candidate of [...routes, undefined]) {
      const args = [pin, candidate, session].map(tla).join(", ");
      observe(`PinFor(${args})`, pinFor(pin, candidate, session));
      observe(`AllowedRoute(${args})`, allowedRoute(pin, candidate, session));
    }
  }
}

// Finite epoch values small enough for TLC's integer arithmetic. Check both
// sides of the exclusive cutoff and a resumed vs a genuinely fresh turn.
observe("86400000", WINDOW_MS);
observe("43200000", MAX_SLEEP_MS);
// A lost run-end notification must not keep a clock or busy indicator alive.
for (const saved of [0, 1]) {
  for (const first of [undefined, 0, 1, 2]) {
    observe(`ActiveDeadline(${saved}, 3, ${first ?? 0})`, activeDeadline({ first: saved, deadline: 3 }, first));
  }
}
for (const now of [0, 2, 3, 4]) {
  observe(`Expired(3, ${now})`, isExpired(3, now));
  for (const first of [1, 2]) {
    observe(`TurnDeadline(1, 3, ${first}, ${now}, 86400000)`, turnDeadline({ first: 1, deadline: 3 }, first, now));
  }
  for (const duration of [1, 2, MAX_SLEEP_MS]) {
    observe(`SleepUntil(3, ${now}, ${duration})`, sleepUntil(3, now, duration));
  }
}
for (const route of routes) {
  const begin = transition({ phase: "ready" }, { type: "begin", route }, 1);
  if (begin.phase !== "running" || begin.route !== route) throw Error("Unexpected begin");
  observe("TurnDeadline(0, 0, 1, 1, 86400000)", begin.deadline);
  const state = { ...begin, deadline: 3 };
  for (const now of [2, 3, 4]) {
    const result = transition(state, { type: "check" }, now);
    observe(`IF Expired(3, ${now}) THEN "expired" ELSE "running"`, result.reason ?? result.phase);
  }
  for (const cutoff of [1, 2, 3, 4]) {
    const result = transition(state, { type: "deadline", cutoff }, 1);
    const d = `Cutoff("${route}", 3, ${cutoff})`;
    observe(`IF Expired(${d}, 1) THEN 0 ELSE ${d}`, result.reason === "expired" ? 0 : result.deadline);
  }
}

// Observe each strategy's wire representation, not the host's routing label.
function protocol(body) {
  const hosted = body.tools.filter(t => t.type === "clock");
  const client = body.tools.filter(t => t.type === "namespace" && t.name === "clock");
  const beta = body.reasoning?.experimental?.persistent;
  if (hosted.length === 1 && !client.length && beta?.deadline === "24h" && !body.reasoning.effort) return "hosted";
  if (!hosted.length && !beta && client.length === 1 && body.reasoning.effort === "disabled" &&
      client[0].tools.map(t => t.name).sort().join() === "curr_time,sleep") return "client";
  return "invalid";
}
const payload = { model: "gpt-6.3-astra", input: [], reasoning: { effort: "high" } };
observe('Protocol("native")', protocol(persistentRequest(payload)));
const tools = ["curr_time", "sleep"].map(name => ({ type: "function", name }));
const forms = {
  stateless: {},
  stored: { store: true },
  hostedClock: { tools: [{ type: "clock" }] },
  hostedDeadline: { reasoning: { experimental: { persistent: { deadline: "24h" } } } },
  malformedTool: { tools: [...tools, null] },
  malformedReasoning: { reasoning: { experimental: 1 } },
};
for (const now of [2, 3, 4]) {
  for (const [form, patch] of Object.entries(forms)) {
    let body;
    try { body = astraRequest({ ...payload, tools, ...patch }, 3, now); } catch { /* refused */ }
    observe(`Astra("${form}", 3, ${now})`, body && protocol(body));
  }
}

// Force cancellation/expiry at each asynchronous boundary with a synthetic
// registry. A cancelled call may reject; it must not send or use late advice.
for (const fault of ["ok", "cancel", "expire"]) {
  for (const boundary of ["lookup", "reply"]) {
    let now = 0, calls = 0;
    const controller = new AbortController();
    function inject(at) {
      if (at !== boundary) return;
      if (fault === "cancel") controller.abort();
      if (fault === "expire") now = 10;
    }
    const registry = {
      findOfType: () => true,
      getAvailableOfType: () => {
        inject("lookup");
        return [{ provider: "openai", id: "gpt-6-luna" }];
      },
      classify: () => {
        calls++;
        inject("reply");
        return { stopReason: "stop", answers: { proceed: { type: "bool", probability: 1 } } };
      },
    };
    const result = await decide(registry, {}, {}, controller.signal, 10, () => now).catch(error => {
      if (error.name !== "AbortError") throw error;
    });
    const live = `Live(${tla(fault === "cancel")}, 10, ${fault === "expire" ? 10 : 0})`;
    observe(`IF ${boundary === "lookup" ? live : "TRUE"} THEN 1 ELSE 0`, calls);
    observe(live, !!result && result.decision !== "self");
  }
}
console.log("====");
