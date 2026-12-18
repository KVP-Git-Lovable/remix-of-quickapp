/**
 * How a spotlight's standings are split into podium, list and pinned row.
 *
 * This lived twice -- once in the renderer, once in the builder's preview --
 * and the two drifted the moment one was fixed: the live board stopped
 * repeating the top three under the podium while the preview carried on
 * showing 1, 2, 3 twice. One function, so what the admin previews is what
 * the rep sees.
 */

export interface BoardRow {
  rank: number;
  user_id: string;
  value: number | string;
  is_me?: boolean;
}

export function splitBoard<T extends BoardRow>(
  rows: T[],
  boardSize: number | string | null | undefined,
  showMyRank: boolean = true,
) {
  /* The podium shows the first three PLACES, not the first three rows: when
     everyone is level on nil, rank 2 is shared by a dozen people and picking
     three of them at random would invent a ranking nobody earned. */
  const podium = [1, 2, 3]
    .map(place => rows.find(r => r.rank === place))
    .filter(Boolean) as T[];
  const hasPodium = podium.length > 0 && Number(podium[0].value) > 0;

  /* Whoever is standing on the podium is not listed again underneath it.
     Excluded by PERSON, not by rank: on a tie, rank 2 may be shared and the
     one who is not on the podium still belongs in the list. */
  const onPodium = new Set(hasPodium ? podium.map(r => r.user_id) : []);

  // "How many to show" is the total, so 10 means three on the podium and
  // seven below it rather than thirteen people. 0 means everyone.
  const size = Number(boardSize) || 0;
  const listed = (size > 0 ? rows.slice(0, size) : rows)
    .filter(r => !onPodium.has(r.user_id));

  const me = rows.find(r => r.is_me) ?? null;
  // Only pinned when not already visible, or they would appear twice.
  const pinned = showMyRank && me
    && !listed.some(r => r.user_id === me.user_id)
    && !onPodium.has(me.user_id)
    ? me : null;

  return { podium, hasPodium, listed, me, pinned };
}
