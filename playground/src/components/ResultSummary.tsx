import type { ReactNode } from 'react';
import { t } from '../lib/i18n';
import { Badge } from './ui';

/**
 * After a run: what happened (one short line, e.g. "Bash was denied: This command requires approval"),
 * whether that is what the Expectation above predicted, and what to try next (children).
 */
export function ResultSummary({ outcome, ok, expectOk, children }: { outcome: ReactNode; ok: boolean; expectOk: boolean; children?: ReactNode }) {
  const asExpected = ok === expectOk;
  return (
    <div className={`rounded-r-md border-l-[3px] bg-white px-3.5 py-2.5 ring-1 ring-slate-200 ${asExpected ? 'border-emerald-500' : 'border-amber-500'}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs font-semibold text-slate-500">{t('結果', 'Result')}</span>
        <Badge color={ok ? 'green' : 'amber'}>{ok ? t('成功', 'succeeded') : t('拒否 / 失敗', 'denied / failed')}</Badge>
        <span className="text-xs text-slate-700">{outcome}</span>
        <span className={`ml-auto text-xs font-semibold ${asExpected ? 'text-emerald-700' : 'text-amber-700'}`}>{asExpected ? t('✓ 予想どおり', '✓ as expected') : t('! 予想と違う', '! not what was expected')}</span>
      </div>
      {children && <div className="prose-kc mt-2 text-xs leading-relaxed text-slate-600">{children}</div>}
    </div>
  );
}
