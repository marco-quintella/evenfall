---------------------------- MODULE EventGrouping ----------------------------
(***************************************************************************)
(* What this model checks.                                                 *)
(*                                                                         *)
(* The harm: when two workers group the same error event at the same time  *)
(* (a duplicated job or a retried delivery), the issue's event_count must  *)
(* still grow by exactly one. A double count inflates every alert and      *)
(* every "events in the last 24h" number the operator trusts.              *)
(*                                                                         *)
(* The promise in apps/worker/src/worker.ts (processEventGroup):            *)
(*   1. BEGIN and SELECT ... FROM error_events WHERE id = $1 FOR UPDATE    *)
(*   2. if the row already has processed_at set, return without counting  *)
(*   3. otherwise UPDATE error_issues SET event_count = event_count + 1    *)
(*      and mark the event processed, then COMMIT (releasing the row lock) *)
(*                                                                         *)
(* The model treats each of those statements as its own step. With the row *)
(* lock held, a second worker waits at Lock until Unlock and then sees     *)
(* processed[event] = TRUE in Check. Without the lock, both workers can    *)
(* pass Check before either marks the event processed.                     *)
(*                                                                         *)
(* Verified: ExactlyOnce - after both workers finish, count equals the     *)
(* number of distinct events marked processed.                             *)
(* Not covered: issue creation for a brand new fingerprint (the unique     *)
(* constraint path), alert fan-out and delivery, and the queue claim       *)
(* (packages/db claimJob with SKIP LOCKED). Those are covered by tests.    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Events,   \* distinct error event rows sharing one issue fingerprint
  Workers   \* concurrent worker processes calling processEventGroup

ASSUME Cardinality(Events) >= 1 /\ Cardinality(Workers) >= 2

(* --algorithm EventGrouping
variables
  count = 0;                              \* error_issues.event_count
  processed = [e \in Events |-> FALSE];   \* error_events.processed_at is set
  rowLock = [e \in Events |-> 0];         \* SELECT ... FOR UPDATE holder per event

process worker \in Workers
variables
  event = CHOOSE e \in Events : TRUE;
  sawProcessed = FALSE;
begin
  Pick:
    \* a job names an event; two jobs may name the same event after a retry
    with e \in Events do
      event := e;
    end with;
  Lock:
    \* SELECT * FROM error_events WHERE id = $1 FOR UPDATE
    await rowLock[event] = 0 \/ rowLock[event] = self;
    rowLock[event] := self;
  Check:
    \* if (event.processed_at) return { duplicate: true }
    sawProcessed := processed[event];
  Guard:
    if ~sawProcessed then
      Count:
        \* UPDATE error_issues SET event_count = event_count + 1
        \* UPDATE error_events SET processed_at = now()
        count := count + 1;
        processed[event] := TRUE;
    end if;
  Unlock:
    \* COMMIT
    rowLock[event] := 0;
end process;
end algorithm; *)
\* BEGIN TRANSLATION (chksum(pcal) = "81862871" /\ chksum(tla) = "8ad1d216")
VARIABLES pc, count, processed, rowLock, event, sawProcessed

vars == << pc, count, processed, rowLock, event, sawProcessed >>

ProcSet == (Workers)

Init == (* Global variables *)
        /\ count = 0
        /\ processed = [e \in Events |-> FALSE]
        /\ rowLock = [e \in Events |-> 0]
        (* Process worker *)
        /\ event = [self \in Workers |-> CHOOSE e \in Events : TRUE]
        /\ sawProcessed = [self \in Workers |-> FALSE]
        /\ pc = [self \in ProcSet |-> "Pick"]

Pick(self) == /\ pc[self] = "Pick"
              /\ \E e \in Events:
                   event' = [event EXCEPT ![self] = e]
              /\ pc' = [pc EXCEPT ![self] = "Lock"]
              /\ UNCHANGED << count, processed, rowLock, sawProcessed >>

Lock(self) == /\ pc[self] = "Lock"
              /\ rowLock[event[self]] = 0 \/ rowLock[event[self]] = self
              /\ rowLock' = [rowLock EXCEPT ![event[self]] = self]
              /\ pc' = [pc EXCEPT ![self] = "Check"]
              /\ UNCHANGED << count, processed, event, sawProcessed >>

Check(self) == /\ pc[self] = "Check"
               /\ sawProcessed' = [sawProcessed EXCEPT ![self] = processed[event[self]]]
               /\ pc' = [pc EXCEPT ![self] = "Guard"]
               /\ UNCHANGED << count, processed, rowLock, event >>

Guard(self) == /\ pc[self] = "Guard"
               /\ IF ~sawProcessed[self]
                     THEN /\ pc' = [pc EXCEPT ![self] = "Count"]
                     ELSE /\ pc' = [pc EXCEPT ![self] = "Unlock"]
               /\ UNCHANGED << count, processed, rowLock, event, sawProcessed >>

Count(self) == /\ pc[self] = "Count"
               /\ count' = count + 1
               /\ processed' = [processed EXCEPT ![event[self]] = TRUE]
               /\ pc' = [pc EXCEPT ![self] = "Unlock"]
               /\ UNCHANGED << rowLock, event, sawProcessed >>

Unlock(self) == /\ pc[self] = "Unlock"
                /\ rowLock' = [rowLock EXCEPT ![event[self]] = 0]
                /\ pc' = [pc EXCEPT ![self] = "Done"]
                /\ UNCHANGED << count, processed, event, sawProcessed >>

worker(self) == Pick(self) \/ Lock(self) \/ Check(self) \/ Guard(self)
                   \/ Count(self) \/ Unlock(self)

(* Allow infinite stuttering to prevent deadlock on termination. *)
Terminating == /\ \A self \in ProcSet: pc[self] = "Done"
               /\ UNCHANGED vars

Next == (\E self \in Workers: worker(self))
           \/ Terminating

Spec == Init /\ [][Next]_vars

Termination == <>(\A self \in ProcSet: pc[self] = "Done")

\* END TRANSLATION 

(***************************************************************************)
(* The rule the operator cares about: exactly one increment per event.     *)
(***************************************************************************)
DistinctProcessed == {e \in Events : processed[e]}

ExactlyOnce == count = Cardinality(DistinctProcessed)

\* A final state is one where no worker can move: every worker has finished.
====
