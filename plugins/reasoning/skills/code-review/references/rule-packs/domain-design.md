# Domain Design Rule Pack

Trigger: changed code does any of these: adds, changes, or moves business rules or a path that changes the state those rules control; introduces an interface or abstract type that code implements; makes domain code depend on persistence, transport, framework, or serialization code.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens. Use SOLID and named design patterns to find a problem, then state the finding as the concrete change, test, or operational task the design makes harder.

## Simplification

- **Earned abstractions:** a new interface or abstract type needs one of these reasons; otherwise propose inlining the single implementation.
  - a second real implementation;
  - a test that substitutes it;
  - it is the port that keeps domain code free of persistence, transport, framework, and serialization details.

## Architecture & Specs

- **One home per rule:** each business rule lives in one place.
  - Business rules: a limit, an eligibility check, a state transition.
  - No other entry point changes that state without passing through it.
  - Entry points: another endpoint, a job, an import, an admin path.
- **Domain dependencies:** domain code depends on no persistence, transport, framework, or serialization details.
  - Those details adapt to the domain at the edge.
- **Entity invariants:** an entity rejects changes that would break its invariants.
  - State changes go through named behaviour methods (`cancel`, `approve`), not setters that callers combine.
