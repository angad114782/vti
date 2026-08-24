# Production compliance baseline

This register implements the progressive enforcement policy from `AGENTS.md`. New code must meet every listed control now. Existing exceptions are limited, owned, and removed by their expiry date.

| Exception | Risk | Owner | Expires | Exit criterion |
| --- | --- | --- | --- | --- |
| MongoDB integration tests are skipped when `MONGODB_TEST_URI` is unavailable | Transaction and index regressions may escape CI | Platform Engineering | 2026-12-31 | Provide a protected replica-set test database and require the integration suite in CI. |
| Legacy controllers contain direct `console.*` calls and untyped data-boundary values | Inconsistent observability and weaker static guarantees | Backend Engineering | 2026-11-30 | Use the shared logger and typed domain DTOs in each touched feature; the baseline reaches zero. |
| Large legacy controllers exceed the preferred feature-service size | High coupling makes review and testing harder | Backend Engineering | 2026-12-31 | Extract only verified high-risk workflows into domain services with unit tests. |
| A credential-like Razorpay test key was removed from the tracked environment template but remains in Git history | A previously exposed provider credential may still be valid | Platform Engineering | 2026-09-01 | Rotate/revoke the provider credential and remove it from repository history under the incident process. |

## Required change checklist

- Confirm tenant scope and server-side authorization for every resource access.
- Validate untrusted body, parameter, and query inputs; bound pagination, payloads, retries, and concurrency.
- Use the API envelope, request ID, redacting logger, typed contracts, and centralized error handling.
- Add or update relevant unit, integration, contract, and regression coverage.
- Run lint, type-check, build, tests, and a before/after benchmark for measured performance work.

## Security review cadence

Review the register monthly and before releases that change authentication, authorization, payroll, payments, tenant boundaries, or database schema. Expired exceptions block release until renewed with a written risk acceptance or remediated.

`/api/health/metrics` requires the deployment secret `METRICS_TOKEN` in the `X-Metrics-Token` header. Liveness and readiness endpoints remain available to the platform health checker.
