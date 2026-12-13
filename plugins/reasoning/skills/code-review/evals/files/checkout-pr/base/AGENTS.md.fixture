# Repository Guidelines

- Decode every external HTTP response at the boundary using the validators in `src/schema.ts`; never cast `response.json()` with `as`.
- Keep internal caches and state stores private to their owning module; expose only domain functions or hooks from `src/index.ts`.
