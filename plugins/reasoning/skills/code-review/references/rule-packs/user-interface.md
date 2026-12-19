# User Interface Rule Pack

Trigger: changed code renders, styles, or tests a user interface, handles navigation or routing in a client, or manages client-side view state.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Simplification

- **Delete what earns nothing:** redundant wrapper elements.

## Correctness & Types

- **State, edge, and lifecycle transitions:** the entry points into a stateful flow include deep link, page refresh, back/forward navigation into a step that was skipped, and a signed-out or expired session.

## Architecture & Specs

- **Specs & UX:** verify UI states against the specs too, including error/empty/loading feedback and accessibility: semantic roles, labels, keyboard/screen-reader usability.
- **Target-appropriate design patterns:** check composition and leaf-level state subscriptions in component trees, and explicit state machines/unions when sheets/modals interact.
- **Encapsulation & boundaries:** challenge wide pass-through prop interfaces; keep feature/business logic out of shared UI primitives.
- **Flags, experiments & instrumentation:** a tracking event never fires per render.
- **Codebase consistency:** use design-system tokens or shared constants instead of hard-coded colors, spacing, typography, or breakpoints (a deliberate departure keeps the literal with a comment saying why).

## Performance

- **Real bottlenecks:** flag recreating components inside render, and subscribing high in a UI tree so small updates re-render whole screens/lists.
- **Skip unmeasured micro-optimizations:** cheap in-render operations and inline callbacks with no memoized child stay as they are. Memoization (`useMemo`, `useCallback`) is also warranted when referential identity drives an effect/memoized subtree.

## Tests

- **Behavior over internals:** use accessible queries (`getByRole`, `getByLabelText`, `getByAltText`) and render through the real providers, router, and locale/translation context via the test library's wrapper option.
- **False-green traps:** the codebase's own collaborators include internal child components, hooks, contexts, and providers; also flag error boundaries that silently swallow thrown assertion targets.
