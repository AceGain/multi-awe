# Handling errors

Read error.code and requestId. Do not parse translated error text.

| Exit | Response |
|---|---|
| 1 | Check the local manager for business errors. Avoid sharing raw logs. |
| 2 | Invalid argument or unsupported operation. Check schema and capabilities. |
| 3 | Target unavailable. Refresh inventory and resolve the intended ID again. |
| 4 | APPROVAL_REQUIRED allows a requested interactive handoff. DENIED ends the operation. |
| 5 | Busy or stale revision. Re-read state and preview before proposing another attempt. |
| 6 | Check that manager and CLI belong to the same installation, user and Windows session. |
| 7 | Outcome unknown. Check status and mawe logs --request-id UUID --json. Do not repeat a write automatically. |

Logs are bounded. Missing history cannot prove that a write failed.
