# Code Structure Rule Pack

Trigger: changed code adds or changes functions, types, classes, or modules, or branches on a kind, type, or status. Changes only to configuration, documentation, or tests do not match.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens. Smells and patterns from the [refactoring.guru](https://refactoring.guru/) catalog are ways to find a problem: state each finding as the concrete change, test, or operational task the code makes harder, and propose the named refactoring as the fix.

## Simplification

- **Covered elsewhere:** use these names in findings; apply those rules as written.
  - [Duplicate Code](https://refactoring.guru/smells/duplicate-code), [Dead Code](https://refactoring.guru/smells/dead-code), [Lazy Class](https://refactoring.guru/smells/lazy-class), and [Middle Man](https://refactoring.guru/smells/middle-man) are checked by the base charter's "Delete what earns nothing" and "Codebase consistency" rules.
  - [Speculative Generality](https://refactoring.guru/smells/speculative-generality) is checked by the Domain design pack's "Earned abstractions" rule.
  - [Comments](https://refactoring.guru/smells/comments) is checked by the base charter's comment audit.
- **[Long Method](https://refactoring.guru/smells/long-method):** a function grows long enough that the reader cannot test or change one part without the rest.
  - Apply only when the repo's lint config sets no limit for this.
  - Apply only when the change makes it worse.
  - The finding names that part and its cost.
  - Propose [Extract Method](https://refactoring.guru/extract-method) or [Decompose Conditional](https://refactoring.guru/decompose-conditional).
- **[Large Class](https://refactoring.guru/smells/large-class):** a type accumulates enough fields or methods that the reader cannot test or change one responsibility without the rest.
  - Apply only when the repo's lint config sets no limit for this.
  - Apply only when the change makes it worse.
  - The finding names the responsibility to split and its cost.
  - Propose [Extract Class](https://refactoring.guru/extract-class).
- **[Long Parameter List](https://refactoring.guru/smells/long-parameter-list):** a call takes so many parameters that the reader cannot test or change one argument's meaning without the rest.
  - Apply only when the repo's lint config sets no limit for this.
  - Apply only when the change makes it worse.
  - The finding names the parameter group and its cost.
  - Propose [Introduce Parameter Object](https://refactoring.guru/introduce-parameter-object) or [Preserve Whole Object](https://refactoring.guru/preserve-whole-object).

## Correctness & Types

- **[Primitive Obsession](https://refactoring.guru/smells/primitive-obsession):** code passes money, currency, identifiers, email addresses, or ranges as bare strings or numbers.
  - The finding names the two values of different meaning that can be swapped and still type-check.
  - Propose [Replace Data Value with Object](https://refactoring.guru/replace-data-value-with-object) or [Replace Type Code with Class](https://refactoring.guru/replace-type-code-with-class).
- **[Data Clumps](https://refactoring.guru/smells/data-clumps):** the same three or more fields are always passed or stored together.
  - The finding names the new field that must be added at every site.
  - Propose [Introduce Parameter Object](https://refactoring.guru/introduce-parameter-object) or [Extract Class](https://refactoring.guru/extract-class).
- **[Switch Statements](https://refactoring.guru/smells/switch-statements):** the same switch or if-chain on a kind is repeated in two or more places.
  - A single switch is fine.
  - The finding names the new kind that will need every copy edited.
  - Propose [Replace Conditional with Polymorphism](https://refactoring.guru/replace-conditional-with-polymorphism) or [Replace Type Code with State/Strategy](https://refactoring.guru/replace-type-code-with-state-strategy).
- **[Temporary Field](https://refactoring.guru/smells/temporary-field):** a field is set and used only on some paths and is empty otherwise.
  - The finding names the caller on another path that reads an empty value.
  - Propose [Extract Class](https://refactoring.guru/extract-class) or [Introduce Null Object](https://refactoring.guru/introduce-null-object).
- **[Refused Bequest](https://refactoring.guru/smells/refused-bequest):** a subtype throws "not supported" or ignores inherited behaviour.
  - The finding names the call that accepts the base type and breaks with this subtype.
  - Propose [Replace Inheritance with Delegation](https://refactoring.guru/replace-inheritance-with-delegation) or [Push Down Method](https://refactoring.guru/push-down-method).

## Architecture & Specs

- **[Divergent Change](https://refactoring.guru/smells/divergent-change):** one module is edited for unrelated reasons in this diff.
  - The finding names the unrelated changes that will conflict and regress each other.
  - Propose [Extract Class](https://refactoring.guru/extract-class).
- **[Shotgun Surgery](https://refactoring.guru/smells/shotgun-surgery):** adding one concept forces matching edits in three or more places.
  - Example: a new order status or a new payment method needs parallel switches or maps updated.
  - The finding names the edit the next variant will miss.
  - Propose [Move Method](https://refactoring.guru/move-method) or [Replace Type Code with State/Strategy](https://refactoring.guru/replace-type-code-with-state-strategy).
- **[Parallel Inheritance Hierarchies](https://refactoring.guru/smells/parallel-inheritance-hierarchies):** adding a subtype in one hierarchy requires a matching subtype in another.
  - The finding names the pair that will drift.
  - Propose [Move Method](https://refactoring.guru/move-method) or [Move Field](https://refactoring.guru/move-field).
- **[Alternative Classes with Different Interfaces](https://refactoring.guru/smells/alternative-classes-with-different-interfaces):** two classes do the same job with different method names.
  - The finding names the callers that cannot swap them.
  - The finding names the fix that will land in one only.
  - Propose [Rename Method](https://refactoring.guru/rename-method) or [Extract Superclass](https://refactoring.guru/extract-superclass).
- **[Feature Envy](https://refactoring.guru/smells/feature-envy):** a function mostly reads another object's data.
  - The finding names that object's rule that can be bypassed and changed in two places.
  - Propose [Move Method](https://refactoring.guru/move-method) or [Extract Method](https://refactoring.guru/extract-method).
- **[Inappropriate Intimacy](https://refactoring.guru/smells/inappropriate-intimacy):** code reaches into another module's private fields or internals.
  - The finding names the internal change in one that will break the other.
  - Propose [Move Method](https://refactoring.guru/move-method), [Hide Delegate](https://refactoring.guru/hide-delegate), or [Replace Inheritance with Delegation](https://refactoring.guru/replace-inheritance-with-delegation).
- **[Message Chains](https://refactoring.guru/smells/message-chains):** code uses `a.b().c().d()` navigation.
  - The finding names the caller that breaks when an intermediate object changes.
  - Propose [Hide Delegate](https://refactoring.guru/hide-delegate) or [Extract Method](https://refactoring.guru/extract-method).
- **[Data Class](https://refactoring.guru/smells/data-class):** a type has only fields and accessors while its rules live in callers.
  - The finding names the caller that re-implements or skips those rules.
  - Propose [Move Method](https://refactoring.guru/move-method), [Encapsulate Field](https://refactoring.guru/encapsulate-field), or [Encapsulate Collection](https://refactoring.guru/encapsulate-collection).
- **[Incomplete Library Class](https://refactoring.guru/smells/incomplete-library-class):** the diff copies or patches around a missing feature of a dependency in several places.
  - The finding names the copy that must be fixed separately when the dependency changes.
  - Propose [Introduce Foreign Method](https://refactoring.guru/introduce-foreign-method) or [Introduce Local Extension](https://refactoring.guru/introduce-local-extension).

### Design patterns

Check each pattern both ways: the diff has the problem the pattern solves but hand-rolls it, or the diff adds the pattern without that problem.

- **One finding per problem:** when a smell or pattern in this pack finds the same problem as another rule, report one finding under that rule and name the smell or pattern in it.
  - State, Strategy, and Switch Statements overlap with the base charter's state machines/unions check and with Shotgun Surgery.
  - Adapter overlaps with the Domain design pack's Domain isolation and Bounded contexts rules.
  - Data Class overlaps with the Domain design pack's Rich model rule.
  - Primitive Obsession overlaps with the Domain design pack's Value objects rule.

| Pattern                                                                                     | Missing: the diff has                                                         | Misused: the diff has                                                                          |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Factory Method](https://refactoring.guru/design-patterns/factory-method)                   | callers branch on a kind to choose which class to construct                   | a factory that only ever builds one class                                                      |
| [Abstract Factory](https://refactoring.guru/design-patterns/abstract-factory)               | families of related objects mixed across variants by hand                     | only one family exists                                                                         |
| [Builder](https://refactoring.guru/design-patterns/builder)                                 | constructors with many optional arguments or half-built objects passed around | a builder for an object with two or three required fields                                      |
| [Prototype](https://refactoring.guru/design-patterns/prototype)                             | hand-copying many fields of a configured object                               | cloning where a constructor call is simpler; shallow copies of shared state                    |
| [Singleton](https://refactoring.guru/design-patterns/singleton)                             | almost never: one instance genuinely required by a resource                   | hidden global mutable state tests cannot isolate and requests share                            |
| [Adapter](https://refactoring.guru/design-patterns/adapter)                                 | a third-party or remote interface's shapes leak into domain code              | an adapter whose interface matches the wrapped one exactly                                     |
| [Bridge](https://refactoring.guru/design-patterns/bridge)                                   | subclasses multiply across two independent dimensions                         | only one dimension varies                                                                      |
| [Composite](https://refactoring.guru/design-patterns/composite)                             | code special-cases single items vs. groups of items                           | forcing a tree onto flat data                                                                  |
| [Decorator](https://refactoring.guru/design-patterns/decorator)                             | subclass explosion for optional add-on behaviour                              | a wrapper that adds no behaviour                                                               |
| [Facade](https://refactoring.guru/design-patterns/facade)                                   | callers orchestrate many subsystem calls in the same order                    | a facade that becomes the only, ever-growing entry for unrelated features                      |
| [Flyweight](https://refactoring.guru/design-patterns/flyweight)                             | many identical heavy objects in memory, with measured cost                    | applied without a measured memory problem                                                      |
| [Proxy](https://refactoring.guru/design-patterns/proxy)                                     | access control, caching, or lazy loading scattered at call sites              | a proxy that only forwards calls                                                               |
| [Chain of Responsibility](https://refactoring.guru/design-patterns/chain-of-responsibility) | a long if-chain of handlers that each may handle or pass                      | a chain whose order silently changes outcomes and has no test                                  |
| [Command](https://refactoring.guru/design-patterns/command)                                 | undo, queueing, retry, or audit of operations hand-rolled                     | command objects that wrap a single direct call with no such need                               |
| [Iterator](https://refactoring.guru/design-patterns/iterator)                               | callers depend on a collection's internal layout to traverse it               | custom iterators where the language's own iteration works                                      |
| [Mediator](https://refactoring.guru/design-patterns/mediator)                               | many components call each other directly in a web                             | a mediator that holds all business logic                                                       |
| [Memento](https://refactoring.guru/design-patterns/memento)                                 | undo or restore implemented by exposing internals                             | snapshots of large state on every change without need                                          |
| [Observer](https://refactoring.guru/design-patterns/observer)                               | a subject calls each dependent explicitly and must change when one is added   | subscribers whose order or failure silently changes the result, or that are never unsubscribed |
| [State](https://refactoring.guru/design-patterns/state)                                     | several boolean flags or a status checked in many methods                     | a state class per value with no behaviour difference                                           |
| [Strategy](https://refactoring.guru/design-patterns/strategy)                               | a switch selecting an algorithm repeated in several places                    | one strategy only                                                                              |
| [Template Method](https://refactoring.guru/design-patterns/template-method)                 | near-duplicate algorithms that differ in one or two steps                     | deep hierarchies where subclasses override most steps                                          |
| [Visitor](https://refactoring.guru/design-patterns/visitor)                                 | operations over a stable set of types spread as type checks                   | the set of types changes often, so every visitor must change                                   |

## Refactoring names

Name one of these in a finding's proposed remedy: [Composing Methods](https://refactoring.guru/refactoring/techniques/composing-methods), [Moving Features between Objects](https://refactoring.guru/refactoring/techniques/moving-features-between-objects), [Organizing Data](https://refactoring.guru/refactoring/techniques/organizing-data), [Simplifying Conditional Expressions](https://refactoring.guru/refactoring/techniques/simplifying-conditional-expressions), [Simplifying Method Calls](https://refactoring.guru/refactoring/techniques/simplifying-method-calls), and [Dealing with Generalization](https://refactoring.guru/refactoring/techniques/dealing-with-generalization).
