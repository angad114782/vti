# API v1 envelope migration

All JSON responses from `/api/*` now use one contract:

```json
{ "success": true, "data": {}, "requestId": "req_..." }
```

Errors use:

```json
{
  "success": false,
  "message": "Human-readable message",
  "error": { "code": "CONFLICT", "message": "Human-readable message", "details": {}, "requestId": "req_..." }
}
```

The bundled frontend unwraps successful `data` responses in its shared API client. External API clients must migrate to `response.data.data`; use `error.code`, `error.details`, and `error.requestId` for programmatic handling. Binary file downloads remain raw responses.
