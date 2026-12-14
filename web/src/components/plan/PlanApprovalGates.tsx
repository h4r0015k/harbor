import { createMemo, For, Show } from 'solid-js';
import type { PlanDiff } from '../../lib/planDiff';
import {
  acknowledgeAllPlanRisks,
  activeSettledDecisions,
  isPlanRiskAcknowledged,
  setQuestionDecisionNote,
  togglePlanRiskAcknowledged,
} from '../../store/harborStore';
import type {
  AgentPlan,
  PlanDecisionOption,
  PlanNote,
  SettledPlanDecision,
} from '../../types';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
} from '../Icons';
import { RichInlineText } from '../RichInlineText';
import { InlineTextComposer, QueuedNotesList } from './PlanWidgets';
import { type ActiveComposer, splitRiskLead } from './planHelpers';

export interface PlanApprovalGatesProps {
  plan: AgentPlan;
  agentId: string;
  isViewingOlder: boolean;
  canEditDraft: boolean;
  diff: PlanDiff | null;
  openGateItems: number;
  gatesExpanded: boolean;
  settledOpen: boolean;
  ackedRiskCount: number;
  unackedRiskCount: number;
  composer: ActiveComposer | null;
  notesForQuestion: (index: number) => PlanNote[];
  notesForRisk: (index: number) => PlanNote[];
  settledDecisionForQuestion: (question: string) => SettledPlanDecision | undefined;
  decisionOptionsFor: (question: string) => PlanDecisionOption | undefined;
  onToggleGates: () => void;
  onToggleSettledOpen: () => void;
  onSetComposer: (next: ActiveComposer | null) => void;
  onSubmitComposer: () => void;
}

export function PlanApprovalGates(props: PlanApprovalGatesProps) {
  return (
    <Show
      when={
        props.plan.questions.length > 0 ||
        props.plan.risks.length > 0 ||
        activeSettledDecisions().length > 0
      }
    >
      <div
        id="plan-gates"
        class={`border-b border-border border-l-2 ${
          props.openGateItems > 0 ? 'border-l-warn' : 'border-l-ok'
        }`}
      >
        <button
          type="button"
          aria-expanded={props.gatesExpanded}
          onClick={() => props.onToggleGates()}
          class={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left transition cursor-pointer ${
            props.openGateItems > 0
              ? 'bg-warn-bg/50 hover:bg-warn-bg/70'
              : 'bg-ok-bg/35 hover:bg-ok-bg/50'
          }`}
        >
          <div
            class={`flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider ${
              props.openGateItems > 0 ? 'text-warn' : 'text-ok'
            }`}
          >
            <Show
              when={props.openGateItems === 0}
              fallback={<IconAlertCircle class="w-3.5 h-3.5 shrink-0" />}
            >
              <IconCheck class="w-3.5 h-3.5 shrink-0" />
            </Show>
            <span>
              {props.openGateItems > 0
                ? 'Before you approve'
                : 'Decisions settled · risks acknowledged'}
            </span>
          </div>

          <div class="flex items-center gap-2 text-2xs text-fg-subtle">
            <Show when={props.openGateItems > 0}>
              <span class="font-mono-code tabular-nums text-warn">
                {props.openGateItems} open
              </span>
            </Show>
            <Show
              when={props.gatesExpanded}
              fallback={<IconChevronRight class="w-3.5 h-3.5" />}
            >
              <IconChevronDown class="w-3.5 h-3.5" />
            </Show>
          </div>
        </button>

        <Show when={props.gatesExpanded}>
          <div class="divide-y divide-border/70 border-t border-border/60">
            {/* Decisions list */}
            <For each={props.plan.questions}>
              {(question, idx) => {
                const qNotes = () => props.notesForQuestion(idx());
                const settled = () => props.settledDecisionForQuestion(question);
                const quickOptions = () => props.decisionOptionsFor(question);
                const isAnswered = () =>
                  qNotes().length > 0 || Boolean(settled());
                const isNewQ = () =>
                  Boolean(props.diff?.addedQuestions.has(question));
                const isComposingHere = () => {
                  const c = props.composer;
                  return c?.scope === 'question' && c.index === idx();
                };

                return (
                  <div
                    onClick={() => {
                      if (!props.canEditDraft) return;
                      if (window.getSelection()?.toString()) return;
                      props.onSetComposer(
                        isComposingHere()
                          ? null
                          : {
                              scope: 'question',
                              index: idx(),
                              text: '',
                            },
                      );
                    }}
                    class={`group px-4 py-2.5 bg-canvas/50 transition ${
                      props.canEditDraft
                        ? 'hover:bg-surface/40 cursor-pointer'
                        : ''
                    }`}
                  >
                    <div class="flex items-start justify-between gap-3">
                      <div class="flex items-start gap-2.5 min-w-0">
                        <span
                          class={`mt-0.5 shrink-0 font-mono-code text-xs font-medium tabular-nums ${
                            isAnswered() ? 'text-ok' : 'text-fg-subtle'
                          }`}
                        >
                          <Show
                            when={!isAnswered()}
                            fallback={<>✓ Q{idx() + 1}</>}
                          >
                            Q{idx() + 1}
                          </Show>
                        </span>
                        <div class="min-w-0 space-y-1">
                          <p class="text-sm leading-[1.55] text-fg">
                            <RichInlineText text={question} />
                            <Show when={isNewQ()}>
                              <span class="ml-1.5 rounded bg-ok-bg px-1 py-0.2 font-mono-code text-2xs text-ok">
                                new
                              </span>
                            </Show>
                          </p>
                          <Show when={qNotes().length === 0 ? settled() : undefined}>
                            {(dec) => (
                              <div class="text-xs text-ok">
                                Decided (v{dec().version}):{' '}
                                <span class="text-fg-muted">{dec().answer}</span>
                              </div>
                            )}
                          </Show>
                          <Show
                            when={
                              props.canEditDraft &&
                              quickOptions() &&
                              quickOptions()!.options.length > 0
                            }
                          >
                            <div
                              onClick={(e) => e.stopPropagation()}
                              class="flex flex-wrap items-center gap-1.5 pt-1"
                            >
                              <For each={quickOptions()!.options}>
                                {(opt) => {
                                  const isSelected = () =>
                                    qNotes()[0]?.body.trim() === opt.trim();
                                  const isRec = () =>
                                    Boolean(
                                      quickOptions()!.recommended &&
                                        quickOptions()!.recommended!.trim() ===
                                          opt.trim(),
                                    );
                                  return (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setQuestionDecisionNote(
                                          idx(),
                                          question,
                                          opt,
                                        )
                                      }
                                      class={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition cursor-pointer ${
                                        isSelected()
                                          ? 'border-ok-border bg-ok-bg text-ok font-medium'
                                          : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg'
                                      }`}
                                    >
                                      <Show when={isSelected()}>
                                        <IconCheck class="h-3 w-3 shrink-0" />
                                      </Show>
                                      <span>{opt}</span>
                                      <Show when={isRec()}>
                                        <span class="rounded bg-surface-2 px-1 py-0.2 font-mono-code text-2xs text-accent">
                                          rec
                                        </span>
                                      </Show>
                                    </button>
                                  );
                                }}
                              </For>
                              <button
                                type="button"
                                onClick={() =>
                                  props.onSetComposer(
                                    isComposingHere()
                                      ? null
                                      : {
                                          scope: 'question',
                                          index: idx(),
                                          text: '',
                                        },
                                  )
                                }
                                class="rounded border border-dashed border-border px-2 py-0.5 text-xs text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                              >
                                Custom…
                              </button>
                            </div>
                          </Show>
                        </div>
                      </div>

                      <Show when={props.canEditDraft}>
                        <span class="shrink-0 text-xs text-fg-subtle opacity-0 group-hover:opacity-100 transition-opacity">
                          {isAnswered() ? '+ Add' : 'Answer'}
                        </span>
                      </Show>
                    </div>

                    <div class="pl-7">
                      <QueuedNotesList notes={qNotes()} badgeLabel="answer" />

                      <Show when={isComposingHere()}>
                        <InlineTextComposer
                          value={props.composer?.text ?? ''}
                          placeholder={`Answer Q${idx() + 1}… (Enter to queue)`}
                          onInput={(text) => {
                            const cur = props.composer;
                            if (cur?.scope === 'question') {
                              props.onSetComposer({ ...cur, text });
                            }
                          }}
                          onCancel={() => props.onSetComposer(null)}
                          onSubmit={() => props.onSubmitComposer()}
                        />
                      </Show>
                    </div>
                  </div>
                );
              }}
            </For>

            {/* Settled Decisions history (persists after Claude removes resolved questions in v2+) */}
            <Show when={activeSettledDecisions().length > 0}>
              <div class="bg-surface/20">
                <button
                  type="button"
                  aria-expanded={props.settledOpen}
                  onClick={() => props.onToggleSettledOpen()}
                  class="flex w-full items-center justify-between gap-2 px-4 py-1.5 text-left text-2xs font-medium text-fg-subtle hover:text-fg transition cursor-pointer"
                >
                  <span>
                    Settled decisions ({activeSettledDecisions().length})
                  </span>
                  <Show
                    when={props.settledOpen}
                    fallback={<IconChevronRight class="h-3 w-3" />}
                  >
                    <IconChevronDown class="h-3 w-3" />
                  </Show>
                </button>
                <Show when={props.settledOpen}>
                  <div class="divide-y divide-border/50 border-t border-border/50 px-4 py-1.5 space-y-1.5">
                    <For each={activeSettledDecisions()}>
                      {(dec) => (
                        <div class="pt-1.5 first:pt-0 text-xs space-y-0.5">
                          <div class="text-fg-subtle">
                            v{dec.version} · {dec.question}
                          </div>
                          <div class="text-fg">→ {dec.answer}</div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            </Show>

            {/* Risks sub-list (require explicit ack) */}
            <Show when={props.plan.risks.length > 0}>
              <div class="flex items-center justify-between bg-surface/25 px-4 py-1.5">
                <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                  Risks to acknowledge ({props.ackedRiskCount}/
                  {props.plan.risks.length})
                </span>
                <Show when={props.unackedRiskCount > 0 && !props.isViewingOlder}>
                  <button
                    type="button"
                    onClick={() => {
                      if (props.agentId) {
                        acknowledgeAllPlanRisks(props.agentId, props.plan);
                      }
                    }}
                    class="text-2xs font-medium text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
                  >
                    Acknowledge all
                  </button>
                </Show>
              </div>
            </Show>
            <For each={props.plan.risks}>
              {(risk, idx) => {
                const parsed = createMemo(() => splitRiskLead(risk));
                const acked = () =>
                  Boolean(props.agentId) &&
                  isPlanRiskAcknowledged(
                    props.agentId,
                    props.plan.id,
                    idx(),
                    risk,
                  );
                const rNotes = () => props.notesForRisk(idx());
                const isNewRisk = () =>
                  Boolean(props.diff?.addedRisks.has(risk));
                const isComposingHere = () => {
                  const c = props.composer;
                  return c?.scope === 'risk' && c.index === idx();
                };

                return (
                  <div class="group px-4 py-2.5 hover:bg-surface/35 transition">
                    <div class="flex items-start justify-between gap-3">
                      <label class="flex items-start gap-2.5 min-w-0 text-sm leading-[1.55] cursor-pointer flex-1">
                        <input
                          type="checkbox"
                          checked={acked()}
                          disabled={props.isViewingOlder}
                          onChange={() => {
                            if (props.agentId && !props.isViewingOlder) {
                              togglePlanRiskAcknowledged(
                                props.agentId,
                                props.plan.id,
                                idx(),
                                risk,
                              );
                            }
                          }}
                          aria-label={`Acknowledge risk: ${risk}`}
                          class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0 disabled:opacity-50"
                        />
                        <div class={`min-w-0 ${acked() ? 'text-fg-subtle' : ''}`}>
                          <Show when={parsed().lead}>
                            <span
                              class={`font-medium ${acked() ? 'text-fg-subtle' : 'text-fg'}`}
                            >
                              {parsed().lead}:{' '}
                            </span>
                          </Show>
                          <span class="text-fg-muted">
                            <RichInlineText text={parsed().body} />
                          </span>
                          <Show when={isNewRisk()}>
                            <span class="ml-1.5 rounded bg-warn-bg px-1 py-0.2 font-mono-code text-2xs text-warn">
                              new
                            </span>
                          </Show>
                        </div>
                      </label>

                      <Show when={props.canEditDraft}>
                        <button
                          type="button"
                          onClick={() =>
                            props.onSetComposer({
                              scope: 'risk',
                              index: idx(),
                              text: '',
                            })
                          }
                          class="shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          title="Add mitigation or note for this risk"
                        >
                          <IconMessage class="w-3 h-3" />
                          <span>Note</span>
                        </button>
                      </Show>
                    </div>

                    <div class="pl-6">
                      <QueuedNotesList notes={rNotes()} badgeLabel="risk" />

                      <Show when={isComposingHere()}>
                        <InlineTextComposer
                          value={props.composer?.text ?? ''}
                          placeholder="Mitigation or constraint for this risk… (Enter to queue)"
                          onInput={(text) => {
                            const cur = props.composer;
                            if (cur?.scope === 'risk') {
                              props.onSetComposer({ ...cur, text });
                            }
                          }}
                          onCancel={() => props.onSetComposer(null)}
                          onSubmit={() => props.onSubmitComposer()}
                        />
                      </Show>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}
