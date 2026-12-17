import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState } from 'react';
import {
  Building2, Check, Layers, Lock, RotateCcw, ShieldCheck, Sparkles, X,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, put } from '../../lib/api';
import {
  Badge, Button, Card, EmptyState, Select, StatCard, TableSkeleton,
} from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatNumber, relativeTime } from '../../lib/format';
import type {
  ModuleCatalog, PlatformModule, TenantModulesResponse, TenantSummary,
} from '../../lib/types';
import { StaticText } from '../../components/static-text';


/**
 * Activation des modules par établissement (module 11 — super administration).
 *
 * Lecture : ce que le plan inclut, ce que l'école a décidé, ce qui est actif.
 * Écriture : activer un module hors plan (geste commercial) ou couper un module.
 * Chaque changement est journalisé côté serveur dans le journal d'audit.
 */
export function ModulesTab({ canWrite }: { canWrite: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [tenantId, setTenantId] = useState('');
  const [filter, setFilter] = useState<'tous' | 'actifs' | 'coupes' | 'hors_plan'>('tous');

  const catalog = useQuery({
    queryKey: ['platform', 'modules', 'catalog'],
    queryFn: () => get<ModuleCatalog>('/platform/modules'),
  });

  const tenants = useQuery({
    queryKey: ['platform', 'tenants', 'modules'],
    queryFn: () => get<{ items: TenantSummary[] }>('/platform/tenants'),
  });

  const list = tenants.data?.items ?? [];
  const activeId = tenantId || list[0]?.id || '';

  const detail = useQuery({
    queryKey: ['platform', 'tenant-modules', activeId],
    queryFn: () => get<TenantModulesResponse>(`/platform/tenants/${activeId}/modules`),
    enabled: Boolean(activeId),
  });

  const save = useMutation({
    mutationFn: (body: { module?: string; enabled?: boolean; reset?: boolean }) =>
      put<TenantModulesResponse>(`/platform/tenants/${activeId}/modules`, body),
    onSuccess: (data, body) => {
      queryClient.setQueryData(['platform', 'tenant-modules', activeId], data);
      queryClient.invalidateQueries({ queryKey: ['platform', 'tenants'] });
      success(body.reset ? 'Modules réinitialisés sur le plan.' : 'Module mis à jour.');
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Modification impossible.'),
  });

  const modules: PlatformModule[] = useMemo(() => {
    const items = detail.data?.modules ?? [];
    if (filter === 'actifs') return items.filter((m) => m.enabled);
    if (filter === 'coupes') return items.filter((m) => !m.enabled);
    if (filter === 'hors_plan') return items.filter((m) => m.enabled && !m.inPlan);
    return items;
  }, [detail.data, filter]);

  const stats = detail.data?.stats;

  return (
    <div className="stack gap-20">
      <div className="grid grid-4">
        <StatCard
          label="Modules du catalogue"
          value={formatNumber(catalog.data?.total ?? 0)}
          icon={Layers}
          foot={catalog.data?.enforce ? 'Blocage strict par plan' : 'Désactivation par école'}
        />
        <StatCard label="Actifs pour l’école" value={stats ? `${stats.actifs}/${stats.total}` : '—'} icon={Check} tone="primary" foot="Décision effective" />
        <StatCard label="Hors plan" value={formatNumber(stats?.horsPlan ?? 0)} icon={Sparkles} foot="Gestes commerciaux" />
        <StatCard label="Coupés" value={formatNumber(stats?.coupes ?? 0)} icon={Lock} foot="Modules désactivés" />
      </div>

      <Card className="card-pad stack gap-14">
        <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
          <label className="field grow" style={{ minWidth: 260 }}>
            <span className="label">{__snaT("Établissement")}</span>
            <Select value={activeId} onChange={(event) => setTenantId(event.target.value)}>
              {list.map((tenant) => (
                <option key={tenant.id} value={tenant.id}>
                  {tenant.name} — {tenant.plan ?? 'sans plan'}
                </option>
              ))}
            </Select>
          </label>
          <label className="field" style={{ minWidth: 190 }}>
            <span className="label">{__snaT("Afficher")}</span>
            <Select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}>
              <option value="tous">Tous les modules</option>
              <option value="actifs">Actifs</option>
              <option value="coupes">Coupés</option>
              <option value="hors_plan">Hors plan</option>
            </Select>
          </label>
          <Button
            variant="secondary"
            icon={RotateCcw}
            disabled={!canWrite || !activeId || save.isPending}
            onClick={() => save.mutate({ reset: true })}
          >
            Réinitialiser au plan
          </Button>
        </div>

        {detail.isLoading && <TableSkeleton rows={4} cols={3} />}

        {!detail.isLoading && !modules.length && (
          <EmptyState
            title="Aucun module dans ce filtre"
            description="Changez de filtre ou choisissez un autre établissement."
            icon={Layers}
          />
        )}

        <div className="stack gap-10">
          {modules.map((module) => (
            <div
              key={module.code}
              className="row gap-12 wrap"
              style={{
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 12px',
                borderRadius: 12,
                border: '1px solid var(--line)',
                background: module.enabled ? 'var(--surface)' : 'var(--surface-2)',
              }}
            >
              <div className="grow" style={{ minWidth: 240 }}>
                <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                  <strong>{module.label}</strong>
                  {module.enabled ? (
                    <Badge tone="success" dot>{<StaticText source={"Actif"} />}</Badge>
                  ) : (
                    <Badge tone="danger" dot>Coupé</Badge>
                  )}
                  {module.source === 'ecole' && <Badge tone="info">Décision de l’école</Badge>}
                  {!module.inPlan && <Badge tone="violet">Hors plan</Badge>}
                </div>
                <p className="small muted" style={{ marginTop: 4 }}>{module.description}</p>
                <p className="tiny muted">
                  Plans inclus : {module.plans.join(' · ') || 'aucun'}
                  {module.schoolsOptIn ? ` · ${module.schoolsOptIn} école(s) l’ont activé` : ''}
                </p>
              </div>
              <div className="row gap-6">
                <Button
                  size="sm"
                  variant={module.enabled ? 'ghost' : 'secondary'}
                  icon={module.enabled ? X : Check}
                  disabled={!canWrite || save.isPending || module.enabled === module.inPlan && module.source === 'plan'}
                  onClick={() => save.mutate({ module: module.code, enabled: !module.enabled })}
                >
                  {module.enabled ? 'Couper' : 'Activer'}
                </Button>
              </div>
            </div>
          ))}
        </div>

        <p className="tiny muted">
          Un module coupé répond « module non activé » à l’API et disparaît du menu de l’école.
          {catalog.data ? ` Mode ${catalog.data.enforce ? 'strict (plan appliqué tel quel)' : 'souple (seules les décisions de l’école bloquent)'}.` : ''}
        </p>
      </Card>

      <Card className="card-pad stack gap-10">
        <div className="row gap-8" style={{ alignItems: 'center' }}>
          <ShieldCheck size={16} /> <strong>Rappel des règles</strong>
        </div>
        <ul className="small muted stack gap-6">
          <li>Le plan d’abonnement fixe les modules inclus par défaut.</li>
          <li>L’école peut couper un module inclus ; le super administrateur peut en activer un hors plan.</li>
          <li>Chaque changement est tracé (utilisateur, date, avant / après) dans le journal d’audit.</li>
        </ul>
        {detail.data && (
          <p className="tiny muted">
            Dernière lecture : {relativeTime(detail.data.tenant.createdAt)} · {detail.data.tenant.name}
            {detail.data.tenant.plan ? ` · plan ${detail.data.tenant.plan}` : ''}
          </p>
        )}
        {!activeId && <p className="small muted"><Building2 size={14} /> Aucun établissement à configurer.</p>}
      </Card>
    </div>
  );
}
