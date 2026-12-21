import { useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { post, ApiError } from '../lib/api';
import type { ImportResult } from '../lib/types';
import { Badge, Button, Field } from './ui';
import { Modal } from './overlays';
import { useToast } from './toast';
import { StaticText } from './static-text';


/**
 * Import d'élèves depuis un fichier CSV (ou copié-collé depuis Excel).
 * Colonnes reconnues (français ou anglais) : prénom, nom, sexe, naissance,
 * classe, tuteur, téléphone, e-mail, adresse, statut, type.
 */
const REQUIRED_HINT = 'Colonnes : Prénom ; Nom ; Sexe ; Naissance ; Classe ; Tuteur ; Téléphone ; E-mail tuteur (obligatoire pour les élèves, facultatif pour les étudiants) ; E-mail étudiant (optionnel)';

const ALIASES: Record<string, string> = {
  prenom: 'firstName', 'prénom': 'firstName', firstname: 'firstName', 'first name': 'firstName',
  nom: 'lastName', lastname: 'lastName', 'last name': 'lastName', 'nom de famille': 'lastName',
  sexe: 'gender', genre: 'gender', gender: 'gender',
  naissance: 'birthDate', 'date de naissance': 'birthDate', birthdate: 'birthDate', 'date of birth': 'birthDate',
  classe: 'className', class: 'className', niveau: 'className', level: 'className',
  tuteur: 'guardianName', 'nom du tuteur': 'guardianName', parent: 'guardianName', guardian: 'guardianName',
  telephone: 'guardianPhone', 'téléphone': 'guardianPhone', tel: 'guardianPhone', phone: 'guardianPhone',
  email: 'guardianEmail', mail: 'guardianEmail', 'e-mail': 'guardianEmail',
  'email tuteur': 'guardianEmail', 'e-mail tuteur': 'guardianEmail', 'guardian email': 'guardianEmail',
  'email étudiant': 'studentEmail', 'e-mail étudiant': 'studentEmail', 'student email': 'studentEmail', studentemail: 'studentEmail',
  adresse: 'address', address: 'address',
  statut: 'status', status: 'status',
  type: 'studentType', 'type d’élève': 'studentType',
};

function detectSeparator(line: string) {
  const counts = [';', ',', '\t', '|'].map((sep) => [sep, line.split(sep).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

/** Découpe une ligne CSV en respectant les guillemets. */
function splitLine(line: string, separator: string) {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { current += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === separator && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

export function parseCsv(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return [];
  const lines = clean.split('\n').filter((line) => line.trim().length > 0);
  const separator = detectSeparator(lines[0]);
  const header = splitLine(lines[0], separator).map((cell) => cell.toLowerCase().trim());
  const keys = header.map((cell) => ALIASES[cell] ?? ALIASES[cell.replace(/\s+/g, ' ')] ?? cell);
  return lines.slice(1).map((line) => {
    const cells = splitLine(line, separator);
    const row: Record<string, string> = {};
    keys.forEach((key, index) => {
      row[key] = cells[index] ?? '';
    });
    return row;
  }).filter((row) => Object.values(row).some((value) => value.trim()));
}

export function ImportStudents({ open, onClose, onDone }: {
  open: boolean;
  onClose: () => void;
  onDone?: (result: ImportResult) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);

  const rows = useMemo(() => parseCsv(text), [text]);

  const reset = () => {
    setText('');
    setFileName(null);
    setError(null);
    setPreview(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const previewMutation = useMutation({
    mutationFn: () => post<ImportResult>('/students/import', { rows, dryRun: true }),
    onSuccess: (data) => { setPreview(data); setError(null); },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Le fichier n’a pas pu être analysé.'),
  });

  const importMutation = useMutation({
    mutationFn: () => post<ImportResult>('/students/import', { rows }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      const delivery = data.credentialDelivery;
      const summary = [
        data.skipped.length ? `${data.skipped.length} ligne(s) ignorée(s)` : '',
        delivery?.emailSent ? `${delivery.emailSent} accès parent envoyé(s) par e-mail` : '',
        delivery?.smsSent ? `${delivery.smsSent} SMS d’identifiants envoyé(s)` : '',
      ].filter(Boolean).join(' · ');
      toast.success(
        `${data.created} élève(s) importé(s)`,
        summary || 'Cartes scolaires (QR + NFC) émises automatiquement.',
      );
      const failedEmails = delivery?.emailFailed ?? 0;
      const failedSms = delivery?.smsFailed ?? 0;
      const accessConflicts = (data.parentAccessIssues ?? []).filter((issue) => issue.status !== 'delivery-failed').length;
      if (failedEmails || failedSms || accessConflicts) {
        toast.error(
          'Accès parent à vérifier',
          `${failedEmails} e-mail(s), ${failedSms} SMS et ${accessConflicts} compte(s) à corriger. Réinitialisez l’accès concerné après vérification des coordonnées.`,
        );
      }
      onDone?.(data);
      close();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Import impossible.'),
  });

  const onFile = async (file?: File | null) => {
    if (!file) return;
    const content = await file.text();
    setText(content);
    setFileName(file.name);
    setPreview(null);
    setError(null);
  };

  const downloadModel = () => {
    const model = 'Prénom;Nom;Sexe;Naissance;Classe;Tuteur;Téléphone;E-mail;E-mail étudiant\r\n'
      + 'Aya;Mbemba;F;12/05/2010;6ème A;Rodrigue Mbemba;+242 06 000 00 00;rodrigue@example.com;\r\n';
    const blob = new Blob([`\uFEFF${model}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'modele-import-eleves.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Importer des élèves" data-sna-i18n-title={"Importer des élèves"}
      description="Depuis un fichier CSV ou un copier-coller Excel — les cartes scolaires sont créées automatiquement."
      wide
      footer={(
        <div className="row gap-8" style={{ justifyContent: 'space-between', width: '100%' }}>
          <Button icon={Download} onClick={downloadModel}>{<StaticText source={"Modèle CSV"} />}</Button>
          <div className="row gap-8">
            <Button onClick={close}>{<StaticText source={"Annuler"} />}</Button>
            <Button
              variant="primary"
              icon={Upload}
              disabled={!rows.length || importMutation.isPending}
              loading={importMutation.isPending}
              onClick={() => importMutation.mutate()}
            >{<StaticText source={"Importer "} />}{preview ? `${preview.ready} élève(s)` : ''}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="stack gap-16">
        <div
          className="dropzone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => { event.preventDefault(); onFile(event.dataTransfer.files?.[0]); }}
          onClick={() => fileRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileRef.current?.click(); }}
        >
          <FileSpreadsheet size={26} />
          <div>
            <div className="strong">{fileName ?? 'Déposez votre fichier CSV ou cliquez pour choisir'}</div>
            <div className="small muted">{REQUIRED_HINT}</div>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv,text/plain"
            hidden
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        </div>

        <Field label={<StaticText source={"Ou collez vos lignes ici"} />} hint={`${rows.length} ligne(s) détectée(s). Séparateur « ; » ou « , ».`}>
          <textarea
            className="textarea"
            rows={6}
            value={text}
            onChange={(event) => { setText(event.target.value); setFileName(null); setPreview(null); }}
            placeholder={'Prénom;Nom;Sexe;Naissance;Classe;Tuteur;Téléphone;E-mail tuteur;E-mail étudiant\nAya;Mbemba;F;12/05/2010;6ème A;Rodrigue Mbemba;+242 06 000 00 00;parent@example.cg;'}
          />
        </Field>

        {error && (
          <div className="alert alert-danger">
            <AlertTriangle size={16} /> {error}
          </div>
        )}

        <div className="row gap-8 wrap">
          <Button
            icon={preview ? CheckCircle2 : Loader2}
            loading={previewMutation.isPending}
            disabled={!rows.length}
            onClick={() => previewMutation.mutate()}
          >{<StaticText source={"Vérifier avant import"} />}</Button>
          {preview && (
            <>
              <Badge tone="success">{preview.ready}{<StaticText source={" prête(s)"} />}</Badge>
              {preview.skipped.length > 0 && <Badge tone="warning">{preview.skipped.length}{<StaticText source={" ignorée(s)"} />}</Badge>}
            </>
          )}
        </div>

        {preview && preview.preview && preview.preview.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>#</th><th>{<StaticText source={"Élève"} />}</th><th>{<StaticText source={"Classe"} />}</th><th>{<StaticText source={"Téléphone"} />}</th><th>{<StaticText source={"Statut"} />}</th></tr>
              </thead>
              <tbody>
                {preview.preview.map((row) => (
                  <tr key={row.line}>
                    <td className="small muted">{row.line}</td>
                    <td className="strong">{row.name}</td>
                    <td className="small">{row.className}</td>
                    <td className="small muted">{row.guardianPhone || '—'}</td>
                    <td><Badge tone="neutral">{row.status ?? 'actif'}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {preview && preview.skipped.length > 0 && (
          <div className="stack gap-6">
            <div className="small strong">{<StaticText source={"Lignes ignorées"} />}</div>
            {preview.skipped.slice(0, 6).map((row) => (
              <div key={`${row.line}-${row.reason}`} className="small muted">{<StaticText source={"Ligne "} />}{row.line} · {row.name || 'sans nom'} — {row.reason}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
