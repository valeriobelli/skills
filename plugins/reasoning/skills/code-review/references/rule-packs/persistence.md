# Persistence Rule Pack

Trigger: changed code does any of these: reads or writes durable state, reads or writes a cache, changes a schema or a stored format, relies on uniqueness or ordering of stored records.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Correctness & Types

- **Invariant enforcement:** for each uniqueness, ordering, or referential rule the change relies on (an email is used once, an order has one active payment), name what enforces it, including against two concurrent requests.
  - Why: two requests can both read "not used yet" and both write.
  - These guards work:
    - a constraint (unique, ordering, or referential);
    - a single atomic write that checks and changes in one step;
    - a lock that every conflicting writer takes, and that also covers a record that does not exist yet;
    - a transaction whose isolation level rejects the conflicting order of operations, with a retry on failure.
  - If nothing stops it, say so. A plain read followed by a write is no guard: two concurrent requests both pass the check.
  - Confirm the guard holds for the datastore and isolation level this repository uses.
- **Partial failure:** when a later step fails, list what stays committed.
  - Check that a retry or the user's next action works from that state.
  - Later steps: a second write, a remote call, a publish.
- **Re-runnable migrations:** a migration or backfill that stops halfway runs again without duplicating records or failing on what it already changed.
- **Existing data:** a new constraint, required field, or parser of stored values must handle every record already stored.
  - Those records include nulls, legacy values, duplicates, and values today's validation would reject.
- **Migration order:** run schema changes and backfills in an order where the code before and after the deploy both work.
  - The migration can be reverted, or the change says why it cannot.
  - Where to say it: a code comment or, for a PR target, the PR description.
- **Cache shape:** when the type or meaning of a cached value changes, change its key too.
  - Why: otherwise the new code reads entries written by the previous version as the new shape.
- **Worked example:** walk one concrete record through each changed query, filter, and calculation.
  - Check range boundaries, half-open `start <= t < end`.
  - Check mixed AND/OR conditions with no explicit grouping.
  - Check money held in floating-point types.
  - Check values longer or larger than the stored field allows.
  - Check joins or inputs that return duplicate records.

## Performance

- **Query cost:** flag unbounded reads, offset pagination over large or growing sets, and large sets loaded whole.
  - Unbounded: the read has no limit on the records it returns.
  - Offset pagination: seek on an indexed key instead.
  - Loaded whole: batch or stream instead, where that fits.
  - Cite the record count or growth that makes it matter.
