# Distributed Work Rule Pack

Trigger: changed code calls another service, publishes or consumes messages, schedules or runs background jobs, or retries an operation.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Correctness & Types

- **Ambiguous outcome:** a call that times out may have succeeded remotely; check that what the caller does next (retry, report failure, roll back) is safe when the remote write already happened.
- **Duplicate runs:** walk a message delivered twice or a job run twice step by step, name each side effect that repeats (charge, email, insert, outbound call), and the key or check that deduplicates it.
- **Message outcomes:** each consumer outcome (success, retryable failure, permanent failure, undecodable message) ends in a deliberate acknowledge, requeue, or dead-letter, made in code or through the runtime's contract (an SQS-triggered Lambda that throws requeues the whole batch, successes included; returned `batchItemFailures` requeue only those messages, and only when the event source mapping enables `ReportBatchItemFailures`). A catch that only logs leaves the message lost or redelivered forever.

## Performance

- **Bounded calls:** every remote call has a timeout, retries are bounded and back off with jitter, and fan-out to many calls or jobs has a concurrency limit.

## Architecture & Specs

- **Retry logging:** an attempt that will be retried logs below error level; only the final failed attempt logs an error, once, with the attempt count.
- **Operability:** each failure path logs structured context (identifiers, attempt, the branch taken), and an operator can find the failed work and replay or recover it.
