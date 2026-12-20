# Trust Boundaries Rule Pack

Trigger: changed code does any of these: touches authentication, authorization, tenant or user scoping, secrets, or personal data; sends text to a language model or acts on its output.

Apply each rule as part of the base charter lens it names; reviewers report findings under that lens.

## Security

- **Record-level authorization:** every path that reads or changes a record checks that the caller may act on that specific record.
  - Check on every branch and every entry point, not only the path that usually leads there.
- **Scope in background work:** tenant and user identity travel with queued jobs, scheduled tasks, and cache keys.
  - The background code applies that scope instead of reading across tenants.
- **Data in side channels:** flag personal data written to logs, events, analytics, or metric labels.
  - Flag secrets placed in event or message payloads.
- **Model input:** text from users, documents, web pages, or tool results inserted into a prompt can carry instructions.
  - Check that the model cannot act on them beyond what the requesting user may do.
- **Model output and permissions:** validate model output used as a command, query, path, URL, or code before it runs.
  - Credentials the model's tools hold reach only the resources the task needs.
  - Those credentials are read-only unless the task needs writes.
  - High-impact actions wait for human approval: deleting or overwriting data, spending money, messaging other people.
