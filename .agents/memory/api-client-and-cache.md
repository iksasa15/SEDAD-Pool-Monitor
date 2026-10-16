---
name: Generated API client and mock response behavior
description: TypeScript and HTTP caching quirks observed with generated React Query clients and the Express API.
---

When OpenAPI code generation emits header handling that calls `Headers.entries()`, the API client TypeScript configuration must include `DOM.Iterable`.

Mock API GET responses should use `Cache-Control: no-store`. Express ETags can cause browser refetches to return `304 Not Modified`, which this workspace's generated `customFetch` treats as an unsuccessful response.

**Why:** The generated client failed typechecking without the iterable DOM types, and conditional GET responses surfaced as API errors during refetch.

**How to apply:** If codegen adds header iteration, include `DOM.Iterable` in the API client `lib` setting. For transient in-memory API data, disable response caching so normal React Query refetches receive JSON with `200`.

Orval's output-cleaning step can briefly cause Metro to report that the generated API module is missing while codegen runs.

**Why:** Expo hot reload can observe the generated directory between removal and regeneration; this was transient and a fresh preview rendered successfully after generation completed.

**How to apply:** Wait for codegen to finish and check a fresh preview before treating that log as a persistent module-resolution problem or restarting Expo.
