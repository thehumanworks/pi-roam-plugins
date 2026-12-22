------------------------------ MODULE Policy ------------------------------
EXTENDS Naturals

\* Pure decisions shared by both models. Runtime.tla supplies observations,
\* not definitions. None represents both an absent pin and an unknown route.
None == "none"
Routes == {"native", "codex", "local"}
PinFor(pin, candidate, session) ==
    IF pin = None /\ candidate \in {"codex", None} THEN session ELSE pin
AllowedRoute(pin, candidate, session) ==
    IF pin = None \/ (pin = session /\ candidate = "codex") THEN candidate ELSE None
Protocol(route) == CASE route = "codex" -> "client"
                      [] route = "native" -> "hosted"
                      [] route = "local" -> "portable"

Expired(d, t) == t >= d
Live(cancelled, d, t) == ~cancelled /\ ~Expired(d, t)
Astra(form, d, t) == IF form = "stateless" /\ ~Expired(d, t) THEN Protocol("codex") ELSE None
Earlier(a, b) == IF a < b THEN a ELSE b
TurnDeadline(old, d, first, t, window) == IF first = old THEN d ELSE t + window
ActiveDeadline(saved, d, first) == IF first # 0 /\ first = saved THEN d ELSE 0
SleepUntil(d, t, duration) == Earlier(d, t + duration)
Cutoff(route, d, offered) == IF route = "native" THEN Earlier(d, offered) ELSE d

Providers == {"luna", "gemini", "jev"}
Choose(s) == IF "luna" \in s THEN "luna"
             ELSE IF "gemini" \in s THEN "gemini"
             ELSE IF "jev" \in s THEN "jev" ELSE "self"
Verdict(p) == IF p >= 85 THEN "continue" ELSE IF p <= 15 THEN "stop" ELSE "self"
Gates == {"open", "pending", "spent"}
Gate(g, e) == CASE g = "open" /\ e = "claim" -> "pending"
                [] g = "pending" /\ e = "resolve" -> "spent"
                [] g = "spent" /\ e = "evidence" -> "open"
                [] OTHER -> g
=============================================================================
