----------------------------- MODULE Completion -----------------------------
EXTENDS Policy

\* One submission. The host may start a new instance only after settlement.
CONSTANT Budget
VARIABLES phase, left, route, available, gate, checked, sent, answers, pending, stale
turn == <<phase, left, gate, checked, sent, answers, pending>>
vars == <<turn, route, available, stale>>

Active == {"work","action","check"}
Closing == {"reply","blocked","aborted"}
\* Two identities distinguish a current reservation from one delayed response.
\* 0 means no owner. A cancelled owner cannot match its successor.
Ids == {1, 2}
Init == /\ phase = "work" /\ left = Budget
        /\ route \in Routes /\ available \in SUBSET Providers
        /\ gate = "open" /\ checked = 0 /\ sent = None /\ answers = 0
        /\ pending = 0 /\ stale = 0

\* "reply" includes a direct answer. A blocker is a single user-facing reply.
Finish == /\ phase = "work" /\ phase' \in {"reply","blocked"}
          /\ answers' = answers + 1 /\ UNCHANGED <<left,gate,checked,sent,pending,stale>>
Act == /\ phase = "work" /\ phase' = "action"
       /\ UNCHANGED <<left,gate,checked,sent,answers,pending,stale>>
Result == /\ phase = "action" /\ phase' = "work"
          /\ UNCHANGED <<left,answers,pending,stale>>
          /\ \/ /\ gate' = Gate(gate,"evidence") /\ checked' = 0 /\ sent' = None
             \/ UNCHANGED <<gate,checked,sent>> \* a clock read, duplicate, or checkpoint

\* Synchronous reservation and selection. Only the working model can act or finish.
Check == /\ phase = "work" /\ route = "local" /\ gate = "open"
         /\ phase' = "check" /\ gate' = Gate(gate,"claim")
         /\ checked' = checked + 1 /\ sent' = Choose(available)
         /\ pending' \in Ids \ {stale} /\ UNCHANGED <<left,answers,stale>>

\* A callback may arrive after steering, after a new claim or after settlement.
\* Dropping a stale callback must not even release the current reservation.
Resolve(id) ==
    /\ phase \notin Closing /\ id \in {pending, stale}
    /\ stale' = IF id = stale THEN 0 ELSE stale
    /\ IF id = pending
       THEN /\ phase' = "work" /\ gate' = Gate(gate,"resolve") /\ pending' = 0
            /\ UNCHANGED <<left,checked,sent,answers>>
       ELSE UNCHANGED turn
Invalidate == /\ stale' = IF pending = 0 THEN stale ELSE pending
              /\ pending' = 0
Supersede == /\ phase = "check" /\ phase' = "work" /\ gate' = Gate(gate,"resolve")
             /\ Invalidate /\ UNCHANGED <<left,checked,sent,answers>>
Cancel == /\ phase \in Active /\ phase' = "aborted" /\ Invalidate
          /\ UNCHANGED <<left,gate,checked,sent,answers>>
Tick == /\ phase \in Active /\ left > 0 /\ left' = left - 1
        /\ IF left = 1 THEN /\ phase' = "aborted" /\ Invalidate
                       ELSE UNCHANGED <<phase,pending,stale>>
        /\ UNCHANGED <<gate,checked,sent,answers>>
Settle == /\ phase \in Closing /\ phase' = "settled"
          /\ UNCHANGED <<left,gate,checked,sent,answers,pending,stale>>

Next == /\ UNCHANGED <<route,available>>
        /\ (Finish \/ Act \/ Result \/ Check \/ (\E i \in Ids : Resolve(i))
            \/ Supersede \/ Cancel \/ Tick \/ Settle
            \/ (phase = "settled" /\ UNCHANGED vars))
Spec == /\ Init /\ [][Next]_vars
        /\ WF_vars(Tick /\ UNCHANGED <<route,available>>)
        /\ WF_vars(Settle /\ UNCHANGED <<route,available>>)

Safe == /\ phase \in Active \cup Closing \cup {"settled"} /\ gate \in Gates
        /\ left \in 0..Budget /\ (phase \in Active => left > 0)
        /\ answers \in 0..1 /\ (answers = 1 => phase \in {"reply","blocked","settled"})
        /\ checked \in 0..1 /\ (checked = 1 => route = "local")
        /\ (phase \in Active => ((gate = "pending") <=> (phase = "check")))
        /\ ((pending # 0) <=> (phase = "check")) /\ (pending # 0 => pending # stale)
        /\ ((gate = "open") <=> (checked = 0))
        /\ (checked = 1 => sent = Choose(available))
        /\ (sent \in Providers => route = "local" /\ sent \in available)
        /\ (sent = "self" => available = {})
        /\ (sent = "gemini" => "luna" \notin available)
        /\ (sent = "jev" => available = {"jev"})
StaleIgnored == [][(stale # 0 /\ stale' = 0) => UNCHANGED turn]_vars
NoRenewal == [][left' <= left]_vars
Terminal == [][(phase \in Closing \cup {"settled"} => phase' = "settled")]_vars
EventuallySettles == <>(phase = "settled")
=============================================================================
