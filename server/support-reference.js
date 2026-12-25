import { get } from './db.js';

/** Référence unique d'un ticket d'assistance (TCK-AAAA-NNNN), partagée par les routes support et plateforme. */
export function ticketReference() {
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM support_tickets');
  let n = (row?.c ?? 0) + 1;
  let reference = `TCK-${year}-${String(n).padStart(4, '0')}`;
  while (get('SELECT 1 AS x FROM support_tickets WHERE reference = ?', reference)) {
    n += 1;
    reference = `TCK-${year}-${String(n).padStart(4, '0')}`;
  }
  return reference;
}
