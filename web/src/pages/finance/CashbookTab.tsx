import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Landmark, LockKeyhole, Unlock } from 'lucide-react';
import { get, post, qs, ApiError } from '../../lib/api';
import { formatDate, formatMoney, toDateInput } from '../../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, Input, SectionHead, Select, StatCard, TableSkeleton, Textarea,
} from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import type { Cashbook } from './types';
import { StaticText } from '../../components/static-text';


const today = () => new Date().toISOString().slice(0, 10);

export function CashbookTab({ currency }: { currency: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState(today());
  const [openModal, setOpenModal] = useState(false);
  const [closeModal, setCloseModal] = useState(false);
  const [opening, setOpening] = useState('0');
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const cashbook = useQuery({
    queryKey: ['finance', 'cashbook', date],
    queryFn: () => get<Cashbook>(`/finance/cashbook${qs({ date })}`),
  });

  const book = cashbook.data;
  const session = book?.session ?? null;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['finance', 'cashbook'] });
    queryClient.invalidateQueries({ queryKey: ['finance', 'invoices'] });
  };

  const openSession = useMutation({
    mutationFn: () => post('/finance/cashbook/open', { date, opening: Number(opening) || 0 }),
    onSuccess: () => {
      toast.success('Caisse ouverte', `Journée du ${formatDate(date, true)}`);
      setOpenModal(false);
      setOpening('0');
      invalidate();
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const closeSession = useMutation({
    mutationFn: () => post('/finance/cashbook/close', { date, counted: Number(counted) || 0, notes: notes || null }),
    onSuccess: () => {
      toast.success('Caisse clôturée', 'L’écart de caisse est journalisé.');
      setCloseModal(false);
      setCounted('');
      setNotes('');
      invalidate();
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const difference = Number(counted || 0) - (book?.total ?? 0);

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="Encaissé ce jour" value={formatMoney(book?.total ?? 0)} icon={Landmark} tone="primary"
          foot={`${book?.count ?? 0} opération(s)`} loading={cashbook.isLoading} />
        <StatCard label={<StaticText source={"Espèces"} />} value={formatMoney(book?.methods.find((item) => item.method === 'Espèces')?.total ?? 0)}
          tone="amber" foot="Moyen le plus exposé : comptez-le en priorité" loading={cashbook.isLoading} />
        <StatCard label="Session de caisse" value={session ? (session.status === 'ouverte' ? 'Ouverte' : 'Clôturée') : 'Non ouverte'}
          tone={session?.status === 'ouverte' ? 'info' : 'violet'}
          foot={session?.closedAt ? `Clôturée le ${formatDate(session.closedAt)}` : 'Ouvrez la caisse en début de journée'}
          loading={cashbook.isLoading} />
        <StatCard label="Écart constaté" value={formatMoney(session?.differenceMinor ?? 0)} tone={(session?.differenceMinor ?? 0) === 0 ? 'info' : 'danger'}
          foot="Comptage − attendu" loading={cashbook.isLoading} />
      </div>

      <Card className="mb-16">
        <SectionHead title="Journal de caisse" action={(
          <div className="row gap-8">
            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} style={{ width: 170 }} />
            <Button icon={Download} onClick={() => window.open(`/api/finance/cashbook/export.csv${qs({ date })}`, '_blank')}>
              Export CSV
            </Button>
            {!session && <Button variant="primary" icon={Unlock} onClick={() => { setError(null); setOpenModal(true); }}>Ouvrir la caisse</Button>}
            {session?.status === 'ouverte' && (
              <Button variant="primary" icon={LockKeyhole} onClick={() => { setError(null); setCounted(String(book?.total ?? 0)); setCloseModal(true); }}>
                Clôturer
              </Button>
            )}
          </div>
        )} />

        {cashbook.isLoading ? (
          <TableSkeleton rows={5} cols={5} />
        ) : !book?.payments.length ? (
          <EmptyState icon={Landmark} title="Aucun encaissement ce jour" description="Les paiements enregistrés apparaîtront ici, avec leur numéro de reçu." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>{__snaT("Reçu")}</th><th>{__snaT("Élève")}</th><th>{__snaT("Moyen")}</th><th>{__snaT("Type")}</th><th className="num">{__snaT("Montant")}</th><th>{__snaT("Heure")}</th></tr>
              </thead>
              <tbody>
                {book.payments.map((payment) => (
                  <tr key={payment.id}>
                    <td>{payment.reference}</td>
                    <td>{payment.studentName}</td>
                    <td><Badge tone={payment.method === 'Espèces' ? 'warning' : 'info'}>{payment.method}</Badge></td>
                    <td>{payment.type}</td>
                    <td className="num">{formatMoney(payment.amount)}</td>
                    <td>{payment.paidAt ? new Date(payment.paidAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <SectionHead title="Répartition par moyen de paiement" />
        {!book?.methods.length ? (
          <p className="muted-xs">Aucune donnée pour cette journée.</p>
        ) : (
          <div className="row gap-12 wrap">
            {book.methods.map((method) => (
              <div key={method.method} className="mini-card" style={{ minWidth: 180 }}>
                <div className="muted-xs">{method.method}</div>
                <strong>{formatMoney(method.total)}</strong>
                <div className="muted-xs">{method.count} opération(s) · {book.total ? Math.round((method.totalMinor / book.totalMinor) * 100) : 0} %</div>
              </div>
            ))}
          </div>
        )}

        {book?.history?.length ? (
          <>
            <SectionHead title="Dernières clôtures" />
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Journée</th><th>{__snaT("Statut")}</th><th className="num">Attendu</th><th className="num">Compté</th><th className="num">Écart</th></tr></thead>
                <tbody>
                  {book.history.map((row) => (
                    <tr key={row.date}>
                      <td>{formatDate(row.date)}</td>
                      <td><Badge tone={row.status === 'fermee' ? 'success' : 'warning'}>{row.status === 'fermee' ? 'Clôturée' : 'Ouverte'}</Badge></td>
                      <td className="num">{formatMoney(row.expectedMinor)}</td>
                      <td className="num">{formatMoney(row.countedMinor)}</td>
                      <td className="num">{formatMoney(row.differenceMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </Card>

      <Modal
        open={openModal}
        onClose={() => setOpenModal(false)}
        title="Ouvrir la caisse"
        description={`Journée du ${formatDate(date, true)}`}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setOpenModal(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={openSession.isPending} onClick={() => { setError(null); openSession.mutate(); }}>{__snaT("Ouvrir")}</Button>
          </>
        )}
      >
        <Field label={`Fond de caisse (${currency})`} htmlFor="cOpening">
          <Input id="cOpening" type="number" min={0} step={500} value={opening}
            onChange={(event) => setOpening(event.target.value)} />
        </Field>
        {error && <p style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</p>}
      </Modal>

      <Modal
        open={closeModal}
        onClose={() => setCloseModal(false)}
        title="Clôturer la caisse"
        description={`Attendu : ${formatMoney(book?.total ?? 0)}`}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setCloseModal(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={closeSession.isPending} onClick={() => { setError(null); closeSession.mutate(); }}>Clôturer</Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={`Montant compté (${currency})`} htmlFor="cCounted">
            <Input id="cCounted" type="number" min={0} step={500} value={counted}
              onChange={(event) => setCounted(event.target.value)} />
          </Field>
          <Field label="Écart" htmlFor="cDiff">
            <Input id="cDiff" value={formatMoney(difference)} readOnly />
          </Field>
          <Field label={__snaT("Observations")} htmlFor="cNotes" className="span-2">
            <Textarea id="cNotes" rows={2} maxLength={500} value={notes}
              onChange={(event) => setNotes(event.target.value)} placeholder="Justification de l’écart, remise de fonds…" />
          </Field>
          {error && (
            <div className="form-alert span-2">
              {error}
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}

/** Champ déroulant utilisé pour filtrer les journées récentes. */
export function RecentDays({ onChange }: { onChange: (date: string) => void }) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const value = new Date();
    value.setDate(value.getDate() - index);
    return toDateInput(value.toISOString());
  });
  return (
    <Select onChange={(event) => onChange(event.target.value)} defaultValue={days[0]}>
      {days.map((day) => <option key={day} value={day}>{formatDate(day)}</option>)}
    </Select>
  );
}
