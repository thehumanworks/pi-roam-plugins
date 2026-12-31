---------------------------- MODULE Delivery ----------------------------
EXTENDS Naturals
\* One parent, request key and normalized plan, with one Roam worker.
\* Swarm models scheduling and cancellation. Here we follow the same
\* task and child conversation through replay, without explicit cancel.
VARIABLES run, caller, row, grant, prepared, phase, submitted, signal, up
vars == <<run, caller, row, grant, prepared, phase, submitted, signal, up>>
Results == {"ok", "failed"}
Done == phase \in Results \/ phase = "denied"
Init ==
  /\ run = 0 /\ caller = "detached"
  /\ row = "absent" /\ grant = TRUE /\ prepared = FALSE
  /\ phase = "create" /\ submitted = 0 /\ signal = "none" /\ up = TRUE

\* A retry may change wait mode. The session document supplies the same
\* coordinator id even when a fresh allocation would give another id.
Start ==
  /\ caller # "waiting"
  /\ \E fresh \in {1, 2} : run' = IF run = 0 THEN fresh ELSE run
  /\ caller' \in {"waiting", "detached"}
  /\ UNCHANGED <<row, grant, prepared, phase, submitted, signal, up>>
Create ==
  /\ phase = "create" /\ phase' = "submit"
  /\ UNCHANGED <<run, caller, row, grant, prepared, submitted, signal, up>>

\* The host commits addAgent separately. An archived or mismatched row
\* is stale. A grant can disappear even while the harness is closed.
HostChange ==
  /\ (grant /\ grant' = FALSE /\ UNCHANGED row)
      \/ (row = "exact" /\ row' = "stale" /\ UNCHANGED grant)
  /\ UNCHANGED <<run, caller, prepared, phase, submitted, signal, up>>
Register ==
  /\ phase = "submit" /\ row = "absent" /\ grant
  /\ row' = "exact"
  /\ UNCHANGED <<run, caller, grant, prepared, phase, submitted, signal, up>>
Prepare ==
  /\ phase = "submit" /\ ~prepared /\ (row # "absent" \/ ~grant)
  /\ prepared' = (grant /\ row = "exact")
  /\ phase' = IF prepared' THEN "submit" ELSE "denied"
  /\ UNCHANGED <<run, caller, row, grant, submitted, signal, up>>

\* One Durable commit admits swarm-<task id> and installs the signal
\* wait. Count admissions, since provider calls themselves may repeat.
Admit ==
  /\ phase = "submit" /\ prepared
  /\ submitted' = submitted + 1 /\ phase' = "collect" /\ prepared' = FALSE
  /\ UNCHANGED <<run, caller, row, grant, signal, up>>
Settle ==
  /\ submitted = 1 /\ signal = "none" /\ signal' \in Results
  /\ UNCHANGED <<run, caller, row, grant, prepared, phase, submitted, up>>
Collect ==
  /\ phase = "collect" /\ signal \in Results /\ phase' = signal
  /\ UNCHANGED <<run, caller, row, grant, prepared, submitted, signal, up>>

\* A caller may abandon its own wait. Only an explicit cancel would
\* abort the background coordinator. A restart also loses prepare().
Leave ==
  /\ caller = "waiting" /\ caller' = "detached"
  /\ UNCHANGED <<run, row, grant, prepared, phase, submitted, signal, up>>
Return ==
  /\ up /\ Done /\ caller = "waiting" /\ caller' = "returned"
  /\ UNCHANGED <<run, row, grant, prepared, phase, submitted, signal, up>>
Restart ==
  /\ up' = ~up /\ prepared' = FALSE /\ caller' = "detached"
  /\ UNCHANGED <<run, row, grant, phase, submitted, signal>>

Step == up /\ IF run = 0 THEN Start
              ELSE Create \/ Register \/ Prepare \/ Admit \/ Settle \/ Collect
Next == Step \/ Restart \/ HostChange \/ Return \/ (up /\ (Start \/ Leave))
\* Eventually the harness stays open. A continuously enabled worker
\* step (including provider settlement) and caller return are fair.
Spec == Init /\ [][Next]_vars /\ <>[]up /\ WF_vars(Step) /\ WF_vars(Return)

Once == submitted = (IF phase = "collect" \/ phase \in Results THEN 1 ELSE 0)
Receipt ==
  /\ phase \in Results => signal = phase
  /\ phase = "denied" => (~grant \/ row = "stale")
  /\ caller = "returned" => Done
Stable == [][ /\ run # 0 => run' = run
              /\ row # "absent" => row' # "absent"
              /\ submitted' >= submitted
              /\ signal # "none" => signal' = signal
              /\ Done => phase' = phase ]_vars
\* The live check occurs at prepare, before a separate Durable commit.
\* A later revocation need not undo a successful check in this process.
Authorized == [][ /\ (row # "exact" /\ row' = "exact") => (grant /\ row = "absent")
                  /\ (~prepared /\ prepared') => (grant /\ row = "exact")
                  /\ ~up' => ~prepared'
                  /\ submitted' > submitted => prepared ]_vars
Progress == <>Done
WaitEnds == (caller = "waiting") ~> (caller # "waiting")
=========================================================================
