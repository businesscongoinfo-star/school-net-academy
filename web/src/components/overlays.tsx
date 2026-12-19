import { useEffect, useId } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle } from 'lucide-react';
import { Button, IconButton } from './ui';
import { useLanguage, translate } from '../lib/language';

function useLockScroll(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [active]);
}

function useEscape(active: boolean, onClose: () => void) {
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [active, onClose]);
}

export function Modal({
  open, onClose, title, description, children, footer, wide,
}: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode;
  children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const language = useLanguage();
  const titleId = useId();
  useLockScroll(open);
  useEscape(open, onClose);
  if (!open) return null;

  return createPortal(
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div dir={language === 'ar' ? 'rtl' : 'ltr'} className={wide ? 'modal wide' : 'modal'} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <IconButton icon={X} label={translate(language, "Fermer")} className="close" onClick={onClose} />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open, onClose, children, label,
}: { open: boolean; onClose: () => void; children: ReactNode; label: ReactNode }) {
  const language = useLanguage();
  const labelId = useId();
  useLockScroll(open);
  useEscape(open, onClose);
  if (!open) return null;

  return createPortal(
    <>
      <div className="drawer-overlay" onClick={onClose} />
      <aside className="drawer" dir={language === 'ar' ? 'rtl' : 'ltr'} role="dialog" aria-modal="true" aria-labelledby={labelId}>
        <h2 className="sr-only" id={labelId}>{label}</h2>
        {children}
      </aside>
    </>,
    document.body,
  );
}

export function ConfirmDialog({
  open, onClose, onConfirm, title, description, confirmLabel, loading, danger = true,
}: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: ReactNode; description?: ReactNode;
  confirmLabel?: ReactNode; loading?: boolean; danger?: boolean;
}) {
  const language = useLanguage();
  const t = (text: string) => translate(language, text);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t("Annuler")}</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>{confirmLabel ?? t("Confirmer")}</Button>
        </>
      )}
    >
      <div className="row gap-12">
        <span className="stat-icon danger" style={{ flex: 'none' }}>
          <AlertTriangle size={18} />
        </span>
        <p className="small muted" style={{ lineHeight: 1.6 }}>
          {t("Cette action est définitive. Vérifiez les informations avant de poursuivre.")}
        </p>
      </div>
    </Modal>
  );
}
