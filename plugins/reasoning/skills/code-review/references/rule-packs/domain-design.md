# Domain Design Rule Pack

Trigger: changed code adds or moves business rules, introduces an interface or abstract type, or makes domain code depend on persistence, transport, or framework code.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens. Use SOLID and named design patterns to find a problem, then state the finding as the concrete change, test, or operational task the design makes harder.

## Simplification

- **Earned abstractions:** a new interface or abstract type has a second real implementation, a test that substitutes it, or is the port that keeps domain code free of persistence or transport (see Domain dependencies); otherwise propose inlining the single implementation.

## Architecture & Specs

- **One home per rule:** each business rule (a limit, an eligibility check, a state transition) lives in one place, and no other entry point (another endpoint, job, import, or admin path) changes the same state without passing through it.
- **Domain dependencies:** domain code depends on no persistence, transport, framework, or serialization details; those adapt to the domain at the edge.
- **Entity invariants:** an entity rejects changes that would break its invariants, and state changes go through named behaviour methods (`cancel`, `approve`) rather than setters that callers combine.
