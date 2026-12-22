----------------------------- MODULE Session ------------------------------
EXTENDS Policy

\* Multiple submissions. Time is relative to the current submission. The host
\* supplies a stable first id on retry and a distinct one on a new user turn.
CONSTANT Budget
VARIABLES host, candidate, session, phase, pin, route, now, deadline, wake
turn == <<route, now, deadline, wake>>
mode == <<phase, pin, turn>>
vars == <<host, candidate, session, mode>>
Sessions == {"A", "B"}
Candidates == Routes \cup {None}
Requests == {"hosted", "client", "portable"}
Active == Requests \cup {"running", "sleep", "recovery"}
Empty == route = None /\ now = 0 /\ deadline = 0 /\ wake = 0
Reset == route' = None /\ now' = 0 /\ deadline' = 0 /\ wake' = 0

Init == /\ host \in {"cli", "roam"} /\ candidate \in Candidates /\ session \in Sessions
        /\ phase = "off" /\ pin = None /\ Empty

\* Observing a different selection (including status/render) is not consent.
Observe == /\ candidate' \in Candidates /\ session' \in Sessions /\ UNCHANGED mode
\* CLI flag or explicit on (including repeated on); an eligible Roam click.
Enable == /\ phase \in {"off", "ready"}
          /\ (host = "cli" \/ (phase = "off" /\ candidate = "codex"))
          /\ phase' = "ready" /\ pin' = PinFor(pin, candidate, session)
          /\ UNCHANGED turn
Disable == /\ phase' = "off" /\ pin' = None /\ Reset
Begin == /\ phase = "ready" /\ pin' = PinFor(pin, candidate, session)
         /\ route' = AllowedRoute(pin', candidate, session)
         /\ phase' = IF route' = None THEN "closed" ELSE "running"
         /\ now' = 0 /\ wake' = 0 /\ deadline' = TurnDeadline(0, 0, 1, 0, Budget)
Settle == /\ phase = "closed" /\ phase' = "ready" /\ Reset /\ UNCHANGED pin
Cancel == /\ phase \in Active /\ phase' = "closed" /\ UNCHANGED <<pin, turn>>

\* Revalidate at admission. The selection and time may change in flight.
Valid == AllowedRoute(pin, candidate, session) = route /\ ~Expired(deadline, now)
Request == /\ phase = "running"
           /\ phase' = IF Valid THEN Protocol(route) ELSE "closed"
           /\ UNCHANGED <<pin, turn>>
Finish(offered) == /\ phase \in Requests
                   /\ deadline' = Cutoff(route, deadline, offered)
                   /\ phase' \in IF Expired(deadline', now) THEN {"closed"}
                                                          ELSE {"closed", "running"}
                   /\ UNCHANGED <<pin, route, now, wake>>
Tick == /\ phase \in Active /\ now <= Budget /\ now' = now + 1
        /\ UNCHANGED <<phase, pin, route, deadline, wake>>

\* One client wait, including loss and recovery of the worker. A pending
\* message may interrupt it. Returning from a wait never bypasses Request.
Sleep(duration) == /\ phase = "client" /\ Valid /\ phase' = "sleep"
                   /\ wake' = SleepUntil(deadline, now, duration)
                   /\ UNCHANGED <<pin, route, now, deadline>>
Wake(input) == /\ phase = "sleep" /\ (input \/ now >= wake)
               /\ phase' = "running" /\ wake' = 0
               /\ UNCHANGED <<pin, route, now, deadline>>
Recover == /\ host = "roam" /\ phase \in {"running", "sleep"} /\ phase' = "recovery"
           /\ UNCHANGED <<pin, turn>>
Resume == /\ phase = "recovery" /\ phase' = IF wake = 0 THEN "running" ELSE "sleep"
          /\ deadline' = TurnDeadline(1, deadline, 1, now, Budget)
          /\ wake' = wake /\ UNCHANGED <<pin, route, now>>

Next == /\ UNCHANGED host
        /\ \/ Observe
           \/ /\ UNCHANGED <<candidate, session>>
              /\ (Enable \/ Disable \/ Begin \/ Settle \/ Cancel \/ Request \/ Tick
                  \/ (\E d \in 0..(Budget + 1) : Finish(d))
                  \/ (\E duration \in 1..2 : Sleep(duration))
                  \/ (\E input \in BOOLEAN : Wake(input)) \/ Recover \/ Resume)
Spec == Init /\ [][Next]_vars

Consistent == /\ phase \in Active \cup {"off", "ready", "closed"}
              /\ (phase \in {"off", "ready"} => Empty)
              /\ (phase = "off" => pin = None)
              /\ (host = "roam" /\ phase # "off" => pin \in Sessions)
              /\ (phase \in Active => route \in Routes /\ ((pin # None) <=> (route = "codex")))
              /\ (phase = "sleep" => wake > 0)
              /\ (wake > 0 => route = "codex" /\ wake <= deadline)
              /\ deadline \in 0..Budget /\ now \in 0..(Budget + 1)
Activating == (phase = "off" /\ phase' = "ready") \/
              (phase = "ready" /\ phase' \in {"running", "closed"})
Activation == [][(Activating /\ pin = None) =>
                   pin' = IF candidate \in {"codex", None} THEN session ELSE None]_vars
PinPersists == [][(pin # None /\ phase' # "off") => pin' = pin]_vars
ReadOnly == [][(candidate' # candidate \/ session' # session) => UNCHANGED mode]_vars
\* Check the independently specified permission at the moment of dispatch,
\* not against a later observation of the account or clock.
Dispatch == phase' \in Requests /\ phase' # phase
Isolated == [][Dispatch => /\ phase = "running" /\ candidate = route
                           /\ (pin # None => session = pin /\ phase' = "client")
                           /\ (phase' = "hosted" => route = "native")
                           /\ (phase' = "portable" => route = "local")
                           /\ (phase' = "client" => route = "codex")]_vars
NewWait == phase = "client" /\ phase' = "sleep"
WaitAdmitted == [][NewWait => /\ candidate = "codex" /\ session = pin
                               /\ now < wake' /\ wake' <= now + 2]_vars
BeforeExpiry == [][(Dispatch \/ NewWait) => now < deadline]_vars
NoExtension == [][(phase \in Active /\ phase' \in Active) =>
                    /\ route' = route /\ now' >= now /\ deadline' <= deadline
                    /\ (route # "native" => deadline' = deadline)]_vars
KeepWake == [][(phase = "recovery" /\ phase' \in Active) \/
                (phase = "sleep" /\ phase' = "recovery")
                => /\ wake' = wake
                   /\ (wake > 0 => phase' \in {"sleep", "recovery"})]_vars
Stopped == [][phase = "closed" => phase' \in {"closed", "ready", "off"}]_vars
=============================================================================
