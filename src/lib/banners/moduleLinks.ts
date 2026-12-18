/**
 * The places a banner can send someone.
 *
 * A link used to be typed by hand, which meant knowing the app's paths and
 * getting them right. These are the destinations a banner actually points at
 * in practice; anything else can still be typed.
 */
export const MODULE_LINKS: Array<{ path: string; label: string; hint: string }> = [
  { path: '/leaderboard', label: 'Leaderboard', hint: 'Points, ranks and the podium' },
  { path: '/schemes', label: 'Schemes', hint: 'Offers running now' },
  { path: '/my-retailers', label: 'My retailers', hint: 'Their own shops' },
  { path: '/orders', label: 'Orders', hint: 'Orders they have raised' },
  { path: '/attendance', label: 'Attendance', hint: 'Check in and out' },
  { path: '/beat-planning', label: 'Beat planning', hint: "The day's route" },
  { path: '/targets', label: 'Targets', hint: 'Where they stand against target' },
];

/** The friendly name for a path, or the path itself when it is a typed one. */
export const moduleLabel = (path?: string | null) =>
  MODULE_LINKS.find(m => m.path === path)?.label ?? path ?? '';
