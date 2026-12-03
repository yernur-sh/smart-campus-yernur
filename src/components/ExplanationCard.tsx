import { Bot, FileText, Loader2 } from 'lucide-react';
import type { AssistantView } from '@/lib/assistant/askAssistant';

interface ExplanationCardProps {
  view: AssistantView | null;
  loading: boolean;
}

/** Kept visually separate from ResultCard so generated text is never mistaken for the rule-checked status (AC5). */
export function ExplanationCard({ view, loading }: ExplanationCardProps) {
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm text-ink-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Asking the assistant…
      </div>
    );
  }
  if (!view) return null;
  if (view.state === 'refused') {
    return (
      <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-800">
        Explanation not requested: {view.why}
      </div>
    );
  }
  const generated = view.state === 'generated';
  return (
    <aside aria-label="Assistant explanation" className="rounded-xl border-l-4 border-slate-400 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        {generated ? <Bot className="h-4 w-4 text-ink-500" /> : <FileText className="h-4 w-4 text-ink-500" />}
        <span className="text-sm font-semibold text-ink-700">
          {generated ? 'Assistant explanation' : 'Rule-based explanation'}
        </span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-ink-500">
          {generated ? (view.origin === 'offline-mock' ? 'Generated · offline mock model' : 'Generated · language model') : 'Fallback · no model text'}
        </span>
      </div>
      <p className="mt-2 text-sm text-ink-900">{view.text}</p>
      <p className="mt-2 text-xs text-ink-500">
        {generated
          ? 'Generated wording only. The Available/Unavailable status above comes from the booking rules and is not changed by this text.'
          : `${view.why} This sentence is built directly from the booking rules.`}
      </p>
    </aside>
  );
}
