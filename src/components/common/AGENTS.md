# src/components/common

- Address search in forms goes through `src/lib/addressLookup.ts` (OpenStreetMap: Photon for suggestions, Nominatim for a missing PIN code) and the shared `AddressSearch` / `AddressRegionFields` components in `src/components/common/`; a form fills its own fields from `onSelect`, and the search never writes GPS coordinates. Why: the project uses no Google Maps APIs, and one place must decide how a map result becomes PIN code, state and country. Tests: `npx vitest run src/lib/addressLookup.test.ts`.
