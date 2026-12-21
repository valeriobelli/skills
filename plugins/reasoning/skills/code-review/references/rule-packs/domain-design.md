# Domain Design Rule Pack

Trigger: changed code does any of these: adds, changes, or moves business rules or a path that changes the state those rules control; adds or changes an entity, value object, aggregate, repository, domain service, or domain event; introduces an interface or abstract type that code implements; makes domain code depend on persistence, transport, framework, or serialization code; passes data between two parts of the system that model the same concept differently.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens. Most rules follow Domain-Driven Design ([Evans, DDD Reference](https://www.domainlanguage.com/ddd/reference/); [Vernon, Effective Aggregate Design](https://www.dddcommunity.org/wp-content/uploads/files/pdf_articles/Vernon_2011_1.pdf); [Fowler, Value Object](https://martinfowler.com/bliki/ValueObject.html)). Use SOLID and named design patterns to find a problem. Then state the finding as the concrete change, test, or operational task the design makes harder.

## Scope: does this module use DDD?

- **Building-block rules:** Aggregate boundary, One aggregate per transaction, Value objects, Small aggregates, Repositories, Domain events, and Domain services.
  - Apply them only where the module uses those building blocks or the change introduces them.
  - Look in the module the change touches, its sibling modules, and the repository's `AGENTS.md`, `CLAUDE.md`, architecture decision records, or context map.
  - Evidence: a type or base type named for a building block (aggregate root, entity, value object, domain event, repository, domain service).
  - Evidence: a repository interface beside the domain code that loads and saves whole objects by identity.
  - Evidence: entities that change state only through behaviour methods and check their rules on creation.
  - Evidence: event types that record something that happened in the business.
  - Evidence: docs that name DDD, aggregates, or bounded contexts.
  - Search, for example: `rg -i 'aggregate|value ?object|domain ?event|bounded context|repository'`.
- **Decide per module:** a repository can use DDD in its core and plain data access elsewhere.
- **Without evidence:** apply only the general rules: Rich model, Domain isolation, Bounded contexts, Ubiquitous language, and Earned abstractions.
- **Quote the evidence** in each building-block finding, so the Falsifier can check it.

## Correctness & Types

- **Aggregate boundary:** each business invariant lives inside one aggregate, and the aggregate root enforces it.
  - Why: a change that skips the root breaks the invariant with no error.
  - Outside code holds references to the root only. It reaches internal objects only through the root, for a single operation.
  - A factory or constructor creates the whole aggregate and checks its invariants.
  - Entities reject changes that would break their invariants.
- **One aggregate per transaction:** a command should change one aggregate instance per transaction.
  - This is a rule of thumb, not a law. Report a break only with the cost it causes, such as lock conflicts or a slow transaction.
  - Changes to other aggregates follow later, for example through a domain event, and are eventually consistent.
  - When two aggregates must change together to keep a rule true, raise it as a question: the model may be missing an aggregate.
  - Locking and concurrency checks belong to the Persistence pack.
- **Value objects:** a concept defined only by its attributes (an amount with its currency, a date range, an address) is a value object.
  - It has no identity, cannot be changed after creation, and compares by value.
  - It is the natural place to validate those attributes.
  - When a code-structure smell such as Primitive Obsession finds the same problem, report one finding under this rule.

## Performance

- **Small aggregates:** an aggregate holds only the data that must stay consistent in one transaction.
  - Flag an aggregate that loads a large or growing child collection to add or change one item.
  - Example: adding one line to an order loads every past line of that customer.

## Architecture & Specs

- **Rich model:** business rules live in entities, value objects, and domain services, not in application services, controllers, handlers, or queries.
  - Business rules: a limit, an eligibility check, a state transition.
  - Each business rule lives in one place.
  - An application service loads an aggregate, calls one behaviour, and saves it.
  - State changes go through named behaviour methods (`cancel`, `approve`), not setters that callers combine.
  - No other entry point changes that state without passing through the rule. Entry points: another endpoint, a job, an import, an admin path.
- **Domain isolation:** domain code depends on no persistence, transport, framework, or serialization details.
  - Those details adapt to the domain at the edge.
  - Domain code reaches stored objects through a repository, not through database calls.
- **Repositories:** add a repository only for an aggregate root that needs direct access.
  - Its methods take and return whole aggregates and use criteria from the domain.
  - Flag a repository for an internal entity, or a query that returns aggregate internals for editing.
- **Domain events:** a domain event records something that happened that domain experts care about (`OrderCancelled`).
  - It is normally immutable.
  - It carries the identity of the entities involved and when the fact happened.
  - Delivery, retries, and duplicates belong to the Distributed work pack.
- **Domain services:** an operation that belongs to no entity or value object becomes a domain service, named in the domain's terms.
- **Bounded contexts:** when code uses a concept from another part of the system that models it differently, it translates at the boundary.
  - Example: the billing "customer" and the support "customer" carry different data and rules.
  - Flag one model shared across contexts where the same word has different meanings or rules.
  - Flag another system's data shapes used directly in this context's domain code; propose a translation layer.

## Naming, Comments & Debt

- **Ubiquitous language:** types, methods, events, and modules use the terms the spec, ticket, or domain experts use.
  - A term keeps one meaning inside a bounded context.
  - When the code names a concept differently from the spec, ask which term is right instead of choosing one.

## Simplification

- **Earned abstractions:** a new interface or abstract type needs one of these reasons; otherwise propose inlining the single implementation.
  - a second real implementation;
  - a test that substitutes it;
  - it is a repository interface or another port that keeps domain code free of persistence, transport, framework, and serialization details.
