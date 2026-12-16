/-
  Bridge.lean — prints the transition table of the Lean model so the Node test
  `packages/core/test/lean-bridge.test.ts` can compare it with the real
  `stepFindingTransition` in `packages/core/src/index.ts`.

  Run from the `proofs/` directory:
    lean --run Bridge.lean
-/
import FindingLifecycle

def fmtStatus : Status → String
  | .open => "open"
  | .fixed => "fixed"
  | .ignored => "ignored"

def fmtBool (b : Bool) : String := if b then "1" else "0"

def existingCases : List (String × Option Existing) :=
  [ ("none", none),
    ("open:0", some ⟨.open, false⟩),
    ("open:1", some ⟨.open, true⟩),
    ("fixed:0", some ⟨.fixed, false⟩),
    ("fixed:1", some ⟨.fixed, true⟩),
    ("ignored:0", some ⟨.ignored, false⟩),
    ("ignored:1", some ⟨.ignored, true⟩) ]

def main : IO Unit := do
  IO.println "existing\tpresent\truleIgnored\tstatus\tcreated\tregressed\tnewlyIgnored"
  for (name, existing) in existingCases do
    for present in [false, true] do
      for rule in [false, true] do
        let t := step existing present rule
        IO.println s!"{name}\t{fmtBool present}\t{fmtBool rule}\t{fmtStatus t.status}\t{fmtBool t.created}\t{fmtBool t.regressed}\t{fmtBool t.newlyIgnored}"
