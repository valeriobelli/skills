# User Interface Rule Pack

Trigger: changed code renders, styles, or tests a user interface, handles navigation or routing in a client, or manages client-side view state.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Simplification

- **Delete what earns nothing:** redundant wrapper elements.

## Correctness & Types

- **State, edge, and lifecycle transitions:** cover these entry points into a stateful flow:
  - a deep link;
  - a page refresh;
  - back/forward navigation into a step that was skipped;
  - a signed-out or expired session.

## Architecture & Specs

- **Specs & UX:** verify UI states against the specs too.
  - Include error, empty, and loading feedback.
  - Include accessibility: semantic roles, labels, keyboard usability, and screen-reader usability.
- **Target-appropriate design patterns:** check composition and leaf-level state subscriptions in component trees.
  - When sheets/modals interact, check explicit state machines/unions.
- **Encapsulation & boundaries:** challenge wide pass-through prop interfaces.
  - Keep feature/business logic out of shared UI primitives.
- **Flags, experiments & instrumentation:** a tracking event never fires per render.
- **Codebase consistency:** use design-system tokens or shared constants instead of hard-coded colors, spacing, typography, or breakpoints.
  - A deliberate departure keeps the literal with a comment saying why.

## Performance

- **Real bottlenecks:** flag recreating components inside render.
  - Flag subscribing high in a UI tree so small updates re-render whole screens/lists.
- **Skip unmeasured micro-optimizations:** cheap in-render operations and inline callbacks with no memoized child stay as they are.
  - Memoization (`useMemo`, `useCallback`) is also warranted when referential identity drives an effect/memoized subtree.

## Tests

- **Behavior over internals:** use accessible queries (`getByRole`, `getByLabelText`, `getByAltText`).
  - Render through the real providers, router, and locale/translation context via the test library's wrapper option.
- **False-green traps:** the codebase's own collaborators include internal child components, hooks, contexts, and providers.
  - Also flag error boundaries that silently swallow thrown assertion targets.
