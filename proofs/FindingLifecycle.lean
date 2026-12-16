/-
  FindingLifecycle.lean — Lean 4 model and proofs for `stepFindingTransition`
  in `packages/core/src/index.ts`.

  The state machine in the code has three statuses (open, fixed, ignored) and
  four inputs: whether the finding already exists and its status, whether the
  existing ignore window is still active (`ignoredUntil` in the future), whether
  the finding is present in the current scan, and whether an ignore rule matches.

  `step` below is the same decision tree as the TypeScript function. The
  theorems state the properties the UI and alerts rely on:

  - `present_never_fixed`        a finding seen in the scan is never fixed
  - `absent_open_becomes_fixed`  an open finding missing from the scan is fixed
  - `absent_fixed_stays_fixed`   a fixed finding stays fixed while absent
  - `absent_ignored_stays_ignored` an ignored finding stays ignored while its
                                 ignore is still active or a rule still ignores it
  - `rule_ignored_present_is_ignored` a rule match ignores the finding
  - `fixed_regresses_when_present` a fixed finding seen again reopens as regressed
  - `ignored_stays_ignored_under_rule` ignoring twice does not raise newlyIgnored twice
  - `created_iff_new_and_present` created is true exactly for a seen finding with no row yet
  - `absent_no_flags`            an absent finding never carries regression flags

  The proofs cover the decision function, not the SQL update around it; the
  repository, worker and e2e tests cover the persistence side.
-/

inductive Status where
  | open
  | fixed
  | ignored
  deriving DecidableEq, Repr

structure Existing where
  status : Status
  /-- True when `ignoredUntil` is set and not yet expired at `now`
      (the code's `existingIgnoreActive`). -/
  ignoreActive : Bool
  deriving DecidableEq, Repr

structure Transition where
  status : Status
  created : Bool
  regressed : Bool
  newlyIgnored : Bool
  deriving DecidableEq, Repr

/-- The code's `ignoreActive = ruleIgnored || existingIgnoreActive`. -/
def resolveIgnore (existing : Option Existing) (ruleIgnored : Bool) : Bool :=
  ruleIgnored ||
    match existing with
    | some e => e.ignoreActive
    | none => false

/-- Mirrors `stepFindingTransition` branch for branch. -/
def step (existing : Option Existing) (present : Bool) (ruleIgnored : Bool) : Transition :=
  let ignoreActive := resolveIgnore existing ruleIgnored
  match existing with
  | none =>
      if present then
        if ignoreActive then
          { status := .ignored, created := true, regressed := false, newlyIgnored := true }
        else
          { status := .open, created := true, regressed := false, newlyIgnored := false }
      else
        { status := .fixed, created := false, regressed := false, newlyIgnored := false }
  | some e =>
      if present then
        if ignoreActive then
          { status := .ignored
            created := false
            regressed := e.status == .fixed
            newlyIgnored := e.status != .ignored }
        else
          { status := .open
            created := false
            regressed := e.status == .fixed || e.status == .ignored
            newlyIgnored := false }
      else
        if e.status == .open then
          { status := .fixed, created := false, regressed := false, newlyIgnored := false }
        else if e.status == .ignored && (!e.ignoreActive) && (!ruleIgnored) then
          { status := .fixed, created := false, regressed := false, newlyIgnored := false }
        else
          { status := e.status, created := false, regressed := false, newlyIgnored := false }

theorem present_never_fixed (existing : Option Existing) (present : Bool)
    (ruleIgnored : Bool) (h : present = true) :
    (step existing present ruleIgnored).status ≠ .fixed := by
  cases existing with
  | none =>
      by_cases hi : ruleIgnored <;> simp [step, resolveIgnore, h, hi]
  | some e =>
      by_cases hi : ruleIgnored <;> by_cases ha : e.ignoreActive <;>
        simp [step, resolveIgnore, h, hi, ha]

theorem absent_open_becomes_fixed (e : Existing) (hopen : e.status = .open)
    (ruleIgnored : Bool) :
    (step (some e) false ruleIgnored).status = .fixed := by
  simp [step, hopen]

theorem absent_fixed_stays_fixed (e : Existing) (hfix : e.status = .fixed)
    (ruleIgnored : Bool) :
    (step (some e) false ruleIgnored).status = .fixed := by
  simp [step, hfix]

theorem absent_ignored_stays_ignored (e : Existing) (hign : e.status = .ignored)
    (ruleIgnored : Bool) (hkeep : e.ignoreActive = true ∨ ruleIgnored = true) :
    (step (some e) false ruleIgnored).status = .ignored := by
  cases hkeep with
  | inl hactive => simp [step, hign, hactive]
  | inr hrule => simp [step, hign, hrule]

theorem rule_ignored_present_is_ignored (existing : Option Existing)
    (ruleIgnored : Bool) (h : ruleIgnored = true) :
    (step existing true ruleIgnored).status = .ignored := by
  cases existing with
  | none => simp [step, resolveIgnore, h]
  | some e => simp [step, resolveIgnore, h]

theorem fixed_regresses_when_present (e : Existing) (hfix : e.status = .fixed)
    (hRule : ruleIgnored = false) (hExpired : e.ignoreActive = false) :
    (step (some e) true ruleIgnored).status = .open ∧
      (step (some e) true ruleIgnored).regressed = true := by
  simp [step, resolveIgnore, hfix, hRule, hExpired]

theorem ignored_stays_ignored_under_rule (e : Existing) (hign : e.status = .ignored)
    (present : Bool) (ruleIgnored : Bool) (hrule : ruleIgnored = true) :
    (step (some e) present ruleIgnored).newlyIgnored = false := by
  cases present <;> simp [step, resolveIgnore, hign, hrule]

theorem created_iff_new_and_present (existing : Option Existing) (present : Bool)
    (ruleIgnored : Bool) :
    (step existing present ruleIgnored).created = true ↔ (existing = none ∧ present = true) := by
  cases existing with
  | none =>
      cases present <;> cases ruleIgnored <;> simp [step, resolveIgnore]
  | some e =>
      cases present <;> cases ruleIgnored <;> cases hs : e.status <;> cases ha : e.ignoreActive <;>
        simp [step, resolveIgnore, hs, ha]

theorem absent_no_flags (existing : Option Existing) (ruleIgnored : Bool) :
    (step existing false ruleIgnored).regressed = false ∧
      (step existing false ruleIgnored).newlyIgnored = false := by
  cases existing with
  | none => simp [step]
  | some e =>
      cases hs : e.status <;> cases ha : e.ignoreActive <;> cases hr : ruleIgnored <;>
        simp [step, hs, ha]
