'use client';

import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import type { RuleDraftInput, RuleMutationResponse, RuleRecord } from '@/hooks/use-rules';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Code2, SlidersHorizontal, Sparkles } from 'lucide-react';
import { BacktestPanel } from './backtest-panel';
import {
  buildRulesEngineConditions,
  fitsVisualBuilder,
  type VisualCondition,
} from './visual-condition-builder';
import type { VisualAction } from './visual-action-builder';
import {
  RULE_PRESET_OPTIONS,
  buildRulesEngineActions,
  createActionObj,
  getRulePresetSeed,
  parseActionsToVisual,
  parseConditionsToVisual,
  type RuleEditorSeed,
  type RulePresetKey,
  type StoredAction,
  type StoredConditions,
} from './rule-types';

// Only needed once the editor dialog opens, so these stay out of the initial page load.
const VisualConditionBuilder = dynamic(() =>
  import('./visual-condition-builder').then((mod) => mod.VisualConditionBuilder)
);
const VisualActionBuilder = dynamic(() =>
  import('./visual-action-builder').then((mod) => mod.VisualActionBuilder)
);

export interface RuleSavePayload {
  name: string;
  description: string;
  trigger: string;
  conditions: Record<string, unknown> | null;
  actions: Array<Record<string, unknown>>;
}

interface RuleEditorDialogProps {
  isOpen: boolean;
  projectId: string;
  editingRule: RuleRecord | null;
  initialSeed?: RuleEditorSeed | null;
  existingTriggers: string[];
  onClose: () => void;
  onSave: (payload: RuleSavePayload) => Promise<RuleMutationResponse | null>;
  onSaveDraft: (ruleId: string, draft: RuleDraftInput) => Promise<void>;
  onDiscardDraft: (ruleId: string) => Promise<void>;
}

const DEFAULT_CONDITIONS_JSON = '{\n  "all": []\n}';
const DEFAULT_ACTIONS_JSON = '[\n  {\n    "type": "award_xp",\n    "amount": 100\n  }\n]';

export function RuleEditorDialog({
  isOpen,
  projectId,
  editingRule,
  initialSeed,
  existingTriggers,
  onClose,
  onSave,
  onSaveDraft,
  onDiscardDraft,
}: RuleEditorDialogProps) {
  const [editorMode, setEditorMode] = useState<'visual' | 'json'>('visual');
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [trigger, setTrigger] = useState('');
  const [matchMode, setMatchMode] = useState<'all' | 'any'>('all');
  const [visualConditions, setVisualConditions] = useState<VisualCondition[]>([]);
  const [visualActions, setVisualActions] = useState<VisualAction[]>([
    createActionObj('award_xp', 100),
  ]);

  const [rawConditionsJson, setRawConditionsJson] = useState(DEFAULT_CONDITIONS_JSON);
  const [rawActionsJson, setRawActionsJson] = useState(DEFAULT_ACTIONS_JSON);

  const resetForm = () => {
    setEditorMode('visual');
    setName('');
    setDescription('');
    setTrigger('');
    setMatchMode('all');
    setVisualConditions([]);
    setVisualActions([createActionObj('award_xp', 100)]);
    setRawConditionsJson(DEFAULT_CONDITIONS_JSON);
    setRawActionsJson(DEFAULT_ACTIONS_JSON);
    setFormError(null);
  };

  // Sync dialog fields whenever opened for an existing rule, a seeded new rule, or a blank rule.
  useEffect(() => {
    if (!isOpen) {
      resetForm();
      return;
    }

    if (editingRule) {
      // Pick up where an unpublished draft left off.
      const source = editingRule.draft ?? editingRule;
      const parsedConditions = parseConditionsToVisual(
        source.conditions as StoredConditions | null | undefined
      );
      setName(source.name);
      setDescription(source.description || '');
      setTrigger(source.trigger);
      setMatchMode(parsedConditions.matchMode);
      setVisualConditions(parsedConditions.conditions);
      setVisualActions(parseActionsToVisual(source.actions as StoredAction[]));
      setRawConditionsJson(JSON.stringify(source.conditions, null, 2));
      setRawActionsJson(JSON.stringify(source.actions, null, 2));
      // Nested groups cannot be shown in the builder, so open those in JSON rather than lose part of them.
      setEditorMode(fitsVisualBuilder(source.conditions) ? 'visual' : 'json');
      setFormError(null);
      return;
    }

    resetForm();
    if (initialSeed) {
      if (initialSeed.name !== undefined) setName(initialSeed.name);
      if (initialSeed.description !== undefined) setDescription(initialSeed.description);
      if (initialSeed.trigger !== undefined) setTrigger(initialSeed.trigger);
      if (initialSeed.matchMode !== undefined) setMatchMode(initialSeed.matchMode);
      if (initialSeed.conditions !== undefined) setVisualConditions(initialSeed.conditions);
      if (initialSeed.actions !== undefined) setVisualActions(initialSeed.actions);
    }
  }, [isOpen, editingRule, initialSeed]);

  const handleApplyPreset = (presetKey: RulePresetKey) => {
    const preset = getRulePresetSeed(presetKey);
    setName(preset.name);
    setTrigger(preset.trigger);
    setDescription(preset.description);
    setMatchMode(preset.matchMode);
    setVisualConditions(preset.conditions);
    setVisualActions(preset.actions);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Rule name is required');
      return;
    }
    if (!trigger.trim()) {
      setFormError('Trigger event name is required');
      return;
    }

    setSubmitting(true);
    setFormError(null);

    try {
      const conditionsObj =
        editorMode === 'visual'
          ? (buildRulesEngineConditions(matchMode, visualConditions) as unknown as Record<
              string,
              unknown
            >)
          : (JSON.parse(rawConditionsJson) as Record<string, unknown> | null);
      const actionsObj =
        editorMode === 'visual'
          ? buildRulesEngineActions(visualActions)
          : (JSON.parse(rawActionsJson) as Array<Record<string, unknown>>);

      await onSave({
        name,
        description,
        trigger,
        conditions: conditionsObj,
        actions: actionsObj,
      });
      handleClose();
    } catch (err: unknown) {
      setFormError((err as Error).message || 'Failed to save rule definition');
    } finally {
      setSubmitting(false);
    }
  };

  /** Keeps the edits without changing what runs. */
  const handleSaveDraft = async () => {
    if (!editingRule) return;
    if (!name.trim() || !trigger.trim()) {
      setFormError('A name and a trigger are needed, even for a draft.');
      return;
    }
    setSavingDraft(true);
    setFormError(null);
    try {
      const conditionsObj =
        editorMode === 'visual'
          ? buildRulesEngineConditions(matchMode, visualConditions)
          : JSON.parse(rawConditionsJson || 'null');
      const actionsObj =
        editorMode === 'visual'
          ? buildRulesEngineActions(visualActions)
          : JSON.parse(rawActionsJson || '[]');
      await onSaveDraft(editingRule.id, {
        name,
        description,
        trigger,
        conditions: conditionsObj,
        actions: actionsObj,
      });
      handleClose();
    } catch (err) {
      setFormError(
        err instanceof SyntaxError ? 'The JSON is not valid yet.' : (err as Error).message
      );
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!editingRule) return;
    try {
      await onDiscardDraft(editingRule.id);
      handleClose();
    } catch {
      // Error toast is already surfaced by the caller; keep the editor open.
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={editingRule ? 'Edit Gamification Rule' : 'Create Visual Rule'}
      description="Configure IF event conditions match, THEN execute actions."
    >
      <form onSubmit={handleSaveRule} className="space-y-5 overflow-y-auto pr-1">
        {editingRule?.draft && (
          <div className="flex flex-wrap items-center justify-between gap-2 border border-warning-800/60 bg-warning-950/30 p-3 text-xs text-warning-300">
            <span>You are editing an unpublished draft. The live rule hasn’t changed.</span>
            <button type="button" className="underline" onClick={() => void handleDiscardDraft()}>
              Discard draft
            </button>
          </div>
        )}
        {formError && (
          <div
            role="alert"
            className="p-3 bg-danger-950/40 border border-danger-800/60 text-danger-300 text-xs rounded-none font-medium"
          >
            {formError}
          </div>
        )}

        {/* Preset Buttons */}
        <div className="space-y-1.5">
          <span className="text-xs font-semibold text-zinc-400 flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-brand-400" /> Rule Presets:
          </span>
          <div className="flex flex-wrap gap-1.5">
            {RULE_PRESET_OPTIONS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => handleApplyPreset(preset.key)}
                className="px-2.5 py-1 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-xs rounded-none transition"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Builder Mode Toggle */}
        <div className="flex items-center justify-between bg-zinc-950/60 p-2 rounded-none border border-zinc-800">
          <span className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
            <SlidersHorizontal className="w-4 h-4 text-brand-400" />
            Rule Builder Mode
          </span>
          <div className="bg-zinc-900 border border-zinc-800 p-1 rounded-none flex gap-1">
            <button
              type="button"
              aria-pressed={editorMode === 'visual'}
              onClick={() => setEditorMode('visual')}
              className={`px-3 py-1 text-xs font-semibold rounded-none transition flex items-center gap-1.5 ${
                editorMode === 'visual'
                  ? 'bg-brand-500 text-on-accent shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Visual Builder
            </button>
            <button
              type="button"
              aria-pressed={editorMode === 'json'}
              onClick={() => {
                setRawConditionsJson(
                  JSON.stringify(
                    buildRulesEngineConditions(matchMode, visualConditions) || { all: [] },
                    null,
                    2
                  )
                );
                setRawActionsJson(JSON.stringify(buildRulesEngineActions(visualActions), null, 2));
                setEditorMode('json');
              }}
              className={`px-3 py-1 text-xs font-semibold rounded-none transition flex items-center gap-1.5 ${
                editorMode === 'json'
                  ? 'bg-brand-500 text-on-accent shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Raw JSON
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Rule Name *"
            placeholder="e.g. Signup XP Bonus"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            label="Trigger Event Name *"
            placeholder="e.g. user_signed_up"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            list="rule-trigger-suggestions"
            helperText={
              trigger === 'streak_updated'
                ? 'Sent each time a streak starts, grows, is saved by a freeze, or ends. Use payload.streak, payload.current and payload.change.'
                : undefined
            }
            required
          />
          <datalist id="rule-trigger-suggestions">
            <option value="streak_updated">When a streak changes</option>
            {existingTriggers.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        </div>

        <Input
          label="Description (Optional)"
          placeholder="e.g. Awards 100 XP when user signs up on a pro plan"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />

        {/* Condition Builder */}
        {editorMode === 'visual' ? (
          <VisualConditionBuilder
            trigger={trigger}
            matchMode={matchMode}
            onMatchModeChange={setMatchMode}
            conditions={visualConditions}
            onChange={setVisualConditions}
          />
        ) : (
          <div className="space-y-1">
            <label
              htmlFor="rules-view-conditions-json"
              className="block text-[13px] font-medium text-zinc-300 tracking-tight"
            >
              Conditions JSON
            </label>
            <textarea
              id="rules-view-conditions-json"
              rows={5}
              value={rawConditionsJson}
              onChange={(e) => setRawConditionsJson(e.target.value)}
              className="w-full p-3 rounded-none border border-zinc-800 focus:outline-none focus:border-brand-500 text-xs bg-zinc-950 text-zinc-200"
            />
          </div>
        )}

        {/* Action Builder */}
        {editorMode === 'visual' ? (
          <VisualActionBuilder
            projectId={projectId}
            actions={visualActions}
            onChange={setVisualActions}
          />
        ) : (
          <div className="space-y-1">
            <label
              htmlFor="rules-view-actions-json"
              className="block text-[13px] font-medium text-zinc-300 tracking-tight"
            >
              Actions JSON
            </label>
            <textarea
              id="rules-view-actions-json"
              rows={5}
              value={rawActionsJson}
              onChange={(e) => setRawActionsJson(e.target.value)}
              className="w-full p-3 rounded-none border border-zinc-800 focus:outline-none focus:border-brand-500 text-xs bg-zinc-950 text-zinc-200"
            />
          </div>
        )}

        <BacktestPanel
          projectId={projectId}
          getRule={() => {
            if (!trigger.trim()) return 'Enter the trigger event first.';
            try {
              const conditions =
                editorMode === 'visual'
                  ? buildRulesEngineConditions(matchMode, visualConditions)
                  : JSON.parse(rawConditionsJson || 'null');
              const actions =
                editorMode === 'visual'
                  ? buildRulesEngineActions(visualActions)
                  : JSON.parse(rawActionsJson || '[]');
              if (!Array.isArray(actions) || actions.length === 0) {
                return 'Add at least one action first.';
              }
              return { trigger: trigger.trim(), conditions, actions };
            } catch {
              return 'The JSON is not valid yet.';
            }
          }}
        />

        <div className="flex justify-end gap-3 pt-4 border-t border-zinc-800">
          <Button type="button" variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          {editingRule && (
            <Button
              type="button"
              variant="outline"
              isLoading={savingDraft}
              onClick={() => void handleSaveDraft()}
            >
              Save draft
            </Button>
          )}
          <Button type="submit" isLoading={submitting} variant="primary">
            {editingRule
              ? editingRule.draft
                ? 'Publish changes'
                : 'Update Rule'
              : 'Create Rule'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
