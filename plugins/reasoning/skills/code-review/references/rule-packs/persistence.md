# Persistence Rule Pack

Trigger: changed code writes durable state, changes a schema or stored format, or relies on uniqueness or ordering of stored records.

Apply each rule as part of the base charter lens it names, and report findings under that lens.

## Correctness & Types

- **Invariant enforcement:** for each uniqueness, ordering, or referential invariant the change relies on, name what enforces it: a constraint, a transaction, a lock, or nothing. A read-then-write with nothing enforcing it lets two concurrent requests both pass the check.
- **Partial failure:** when a later step fails (a second write, a remote call, a publish), list what stays committed, and check that a retry or the user's next action works from that state.
- **Re-runnable migrations:** a migration or backfill that stops halfway runs again without duplicating records or failing on what it already changed.
- **Existing data:** a new constraint, required field, or parser of stored values meets every record already stored: nulls, legacy values, duplicates, and values today's validation would reject.
- **Migration order:** schema changes and backfills run in an order where the code versions before and after the deploy both work, and the migration can be reverted or the PR says why not.
- **Cache shape:** when the type or meaning of a cached value changes, its key changes too, so entries written by the previous version are never read as the new shape.
- **Worked example:** walk one concrete record through each changed query, filter, or calculation, checking range boundaries (half-open `start <= t < end`), mixed AND/OR conditions without explicit grouping, money held in floating-point types, values longer or larger than the stored field allows, and joins or inputs that return duplicate records.

## Performance

- **Query cost:** flag reads with no bound on the records returned, offset pagination over large or growing sets (seek on an indexed key instead), and large sets loaded whole where batching or streaming fits. Cite the record count or growth that makes it matter.
