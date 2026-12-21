# Distributed Work Rule Pack

Trigger: changed code does any of these: calls another service, publishes or consumes messages, schedules or runs a background job, retries an operation.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Correctness & Types

- **Ambiguous outcome:** a call that times out may have succeeded remotely.
  - Check that what the caller does next is safe when the remote write already happened.
  - The caller may retry, report failure, or roll back.
- **Duplicate runs:** walk a message delivered twice or a job run twice, step by step.
  - Name each side effect that repeats: a charge, an email, an insert, an outbound call.
  - Name the key or check that deduplicates it.
- **Message outcomes:** end every consumer outcome in a deliberate acknowledge, requeue, or dead-letter.
  - Outcomes: success, retryable failure, permanent failure, an undecodable message.
  - Either the code makes that choice, or the runtime's documented contract does.
  - When the runtime decides, check what it does with a failure inside a batch: the whole batch, or only the failed messages.
  - Check any configuration that behaviour depends on.
  - A catch that only logs leaves the message lost or redelivered forever.

## Performance

- **Bounded calls:** every remote call has a timeout, and retries are bounded.
  - Retries back off with jitter.
  - Fan-out to many calls or jobs has a concurrency limit.

## Architecture & Specs

- **Retry logging:** an attempt that will be retried logs below error level.
  - Only the final failed attempt logs an error, once, with the attempt count.
- **Operability:** each failure path logs structured context: identifiers, attempt, the branch taken.
  - An operator can find the failed work, then replay or recover it.
