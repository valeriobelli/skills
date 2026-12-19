# Trust Boundaries Rule Pack

Trigger: changed code touches authentication, authorization, tenant or user scoping, secrets, or personal data, or sends text to a language model or acts on its output.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Security

- **Record-level authorization:** every path that reads or changes a record checks that the caller may act on that specific record, on every branch and entry point, not only on the path that usually leads there.
- **Scope in background work:** tenant and user identity travel with queued jobs, scheduled tasks, and cache keys, and the background code applies that scope instead of reading across tenants.
- **Data in side channels:** flag personal data written to logs, events, analytics, or metric labels, and secrets placed in event or message payloads.
- **Model input:** text from users, documents, web pages, or tool results inserted into a model prompt can carry instructions; check that the model cannot act on them beyond what the requesting user may do.
- **Model output and permissions:** model output used as a command, query, path, URL, or code is validated before it runs; credentials the model's tools hold reach only the resources the task needs and are read-only unless the task needs writes; high-impact actions (deleting or overwriting data, spending money, messaging other people) wait for human approval.
