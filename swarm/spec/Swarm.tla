----------------------------- MODULE Swarm -----------------------------
EXTENDS Naturals, FiniteSets, TLC
CONSTANT Cap \* 0 is unbounded
Workers == {"a", "b", "review", "other"}
Runs == {1, 2}
Owner(w) == IF w = "other" THEN 2 ELSE 1
Deps(w) == IF w = "review" THEN {"a", "b"} ELSE {}
Final == {"ok", "failed", "blocked", "cancelled"}
Active == {"reserved", "running"}
VARIABLES state, submitted, inputs, notes, stopped, up
vars == <<state, submitted, inputs, notes, stopped, up>>
Busy == {w \in Workers : state[w] \in Active}
Good == {w \in Workers : state[w] = "ok"}
Done == \A w \in Workers : state[w] \in Final
Init ==
  /\ state = [w \in Workers |-> "queued"]
  /\ submitted = [w \in Workers |-> 0]
  /\ inputs = [w \in Workers |-> {}]
  /\ notes = {}
  /\ stopped = {}
  /\ up = TRUE
Reserve(w) ==
  /\ state[w] = "queued" /\ Deps(w) \subseteq Good
  /\ Cap = 0 \/ Cardinality(Busy) < Cap
  /\ state' = [state EXCEPT ![w] = "reserved"]
  /\ inputs' = [inputs EXCEPT ![w] = Deps(w)]
  /\ UNCHANGED <<submitted, notes, stopped, up>>
Admit(w) ==
  /\ state[w] = "reserved"
  /\ state' = [state EXCEPT ![w] = "running"]
  /\ submitted' = [submitted EXCEPT ![w] = @ + 1]
  /\ UNCHANGED <<inputs, notes, stopped, up>>
Finish(w) ==
  /\ state[w] = "running"
  /\ \E result \in {"ok","failed"} : state' = [state EXCEPT ![w] = result]
  /\ UNCHANGED <<submitted, inputs, notes, stopped, up>>
Block(w) ==
  /\ state[w] = "queued"
  /\ \E p \in Deps(w) : state[p] \in {"blocked", "failed"}
  /\ state' = [state EXCEPT ![w] = "blocked"]
  /\ UNCHANGED <<submitted, inputs, notes, stopped, up>>
Step == up /\ \E w \in Workers : Reserve(w) \/ Admit(w) \/ Finish(w) \/ Block(w)
Post(w) ==
  /\ state[w] = "running" /\ w \notin notes /\ Owner(w) = 1
  /\ notes' = notes \cup {w}
  /\ UNCHANGED <<state, submitted, inputs, stopped, up>>
Stop(r) ==
  /\ \E w \in Workers : Owner(w) = r /\ state[w] \notin Final
  /\ stopped' = stopped \cup {r}
  /\ state' = [w \in Workers |-> IF Owner(w) = r /\ state[w] \notin Final
                                   THEN "cancelled" ELSE state[w]]
  /\ UNCHANGED <<submitted, inputs, notes, up>>
Crash == /\ up /\ up' = FALSE /\ UNCHANGED <<state, submitted, inputs, notes, stopped>>
Recover == /\ ~up /\ up' = TRUE /\ UNCHANGED <<state, submitted, inputs, notes, stopped>>
Next == Step \/ Crash \/ Recover \/ (up /\ ((\E r \in Runs : Stop(r)) \/ (\E w \in Workers : Post(w))))
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ SF_vars(Step)
Slots == Cap = 0 \/ Cardinality(Busy) <= Cap
Once == \A w \in Workers : submitted[w] \in 0..1
Handoff == \A w \in Workers :
  /\ inputs[w] \subseteq Good
  /\ inputs[w] \subseteq Deps(w)
  /\ (state[w] \in Active \/ submitted[w] = 1) => inputs[w] = Deps(w)
  /\ state[w] = "blocked" => submitted[w] = 0
Stopped == \A w \in Workers : Owner(w) \in stopped => state[w] \in Final
Attribution == \A w \in notes : Owner(w) = 1 /\ submitted[w] = 1
Stable == [][\A w \in Workers : state[w] \in Final => state'[w] = state[w]]_vars
Progress == <>Done
=============================================================================
