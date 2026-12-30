import { ForcaMatch } from '@prisma/client';
import { MatchStrength } from './match.types';

export const STORED_STRENGTH: Record<MatchStrength, ForcaMatch> = {
  strong: ForcaMatch.FORTE,
  good: ForcaMatch.BOA,
  weak: ForcaMatch.FRACA,
};

export const SHOWN_STRENGTH: Record<ForcaMatch, MatchStrength> = {
  [ForcaMatch.FORTE]: 'strong',
  [ForcaMatch.BOA]: 'good',
  [ForcaMatch.FRACA]: 'weak',
};

/** Ordem do cardápio: sem match calculado fica entre o bom e o fraco. */
export function menuRank(strength: MatchStrength | undefined): number {
  if (!strength) return 2;
  return { strong: 0, good: 1, weak: 3 }[strength];
}
