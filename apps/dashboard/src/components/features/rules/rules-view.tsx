'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useToast } from '@/components/ui/toast';
import { useDashboard } from '../context/dashboard-context';
import { useRules, type RuleDraftInput, type RuleRecord } from '@/hooks/use-rules';
import { usePermissions } from '@/hooks/use-permissions';
import { useOpenOnParam } from '@/hooks/use-open-on-param';
import { useSort } from '@/hooks/use-sort';
import { AdminOnly } from '@/components/ui/admin-only';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { PageHeader } from '@/components/ui/page-header';
import { Tabs } from '@/components/ui/tabs';
import { Play, Plus, Zap } from 'lucide-react';
import { RuleEditorDialog, type RuleSavePayload } from './rule-editor-dialog';
import { RuleHistoryDialog } from './rule-history-dialog';
import { RuleSimulator } from './rule-simulator';
import { RulesTable } from './rules-table';
import {
  DEFAULT_TEST_EVENT_JSON,
  createActionObj,
  getRulePresetSeed,
  type RuleEditorSeed,
  type RuleTestResult,
} from './rule-types';

// Only needed once someone opens a trace dialog, so this stays out of the first load.
const RuleTraceDialog = dynamic(() =>
  import('./rule-trace-dialog').then((mod) => mod.RuleTraceDialog)
);

export function RulesView() {
  const toast = useToast();
  const { selectedProject } = useDashboard();
  const projectId = selectedProject?.id || null;
  const { isAdminOrOwner } = usePermissions();

  const {
    rules,
    loading,
    error,
    createRule,
    updateRule,
    deleteRule,
    saveDraft,
    discardDraft,
    fetchRules,
  } = useRules(projectId);

  const [activeTab, setActiveTab] = useState<'rules' | 'simulator'>('rules');
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RuleRecord | null>(null);
  const [initialSeed, setInitialSeed] = useState<RuleEditorSeed | null>(null);
  const [historyRule, setHistoryRule] = useState<RuleRecord | null>(null);
  const [tracingRule, setTracingRule] = useState<RuleRecord | null>(null);
  const [deletingRuleId, setDeletingRuleId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [testEventJson, setTestEventJson] = useState(DEFAULT_TEST_EVENT_JSON);
  const [testResults, setTestResults] = useState<RuleTestResult[] | { error: string } | null>(null);

  const { sorted: sortedRules, sort } = useSort(rules, {
    name: (rule) => rule.name,
    trigger: (rule) => rule.trigger,
    status: (rule) => (rule.enabled ? 0 : 1),
  });

  const existingTriggers = useMemo(
    () => Array.from(new Set(rules.map((r) => r.trigger))),
    [rules]
  );

  useOpenOnParam(() => {
    setEditingRule(null);
    setInitialSeed(null);
    setIsEditorOpen(true);
  });

  // Search results link here as /dashboard/rules?edit=<id>, which opens that rule.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('edit');
    const rule = wanted ? rules.find((item) => item.id === wanted) : undefined;
    if (!rule) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('edit');
    window.history.replaceState(window.history.state, '', url);
    setInitialSeed(null);
    setEditingRule(rule);
    setIsEditorOpen(true);
  }, [rules]);

  // The achievement form links to /dashboard/rules?award=<key>, which opens a new rule that gives
  // that badge. The picker finds it by key.
  useEffect(() => {
    const url = new URL(window.location.href);
    const badge = url.searchParams.get('award');
    if (!badge) return;
    url.searchParams.delete('award');
    window.history.replaceState(null, '', url);
    setEditingRule(null);
    setInitialSeed({
      name: '',
      description: '',
      trigger: '',
      conditions: [],
      actions: [createActionObj('award_achievement', 0, '', badge)],
    });
    setIsEditorOpen(true);
  }, []);

  // Links such as /dashboard/rules?trigger=streak_updated open a new rule with that event filled in.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get('trigger');
    if (!linked) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('trigger');
    window.history.replaceState(null, '', url);
    setEditingRule(null);
    setInitialSeed(
      linked === 'streak_updated' ? getRulePresetSeed('streak') : { trigger: linked }
    );
    setIsEditorOpen(true);
  }, []);

  const closeEditor = () => {
    setIsEditorOpen(false);
    setEditingRule(null);
    setInitialSeed(null);
  };

  const handleSaveRule = async (payload: RuleSavePayload) => {
    const saved = editingRule
      ? await updateRule(editingRule.id, payload)
      : await createRule(payload);
    saved?.warnings?.forEach((warning) => toast.warning('Rule saved with a warning', warning));
    return saved;
  };

  const handleSaveDraft = async (ruleId: string, draft: RuleDraftInput) => {
    await saveDraft(ruleId, draft);
    toast.success('Draft saved', 'It is not live yet. Publish it when you are ready.');
  };

  const handleDiscardDraft = async (ruleId: string) => {
    try {
      await discardDraft(ruleId);
      toast.success('Draft discarded.');
    } catch (err) {
      toast.error('The draft could not be discarded.');
      throw err;
    }
  };

  const handleDeleteRule = async () => {
    if (!deletingRuleId) return;
    setActionError(null);
    try {
      await deleteRule(deletingRuleId);
    } catch (err: unknown) {
      setActionError((err as Error).message);
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleToggleEnabled = async (rule: RuleRecord) => {
    setActionError(null);
    try {
      await updateRule(rule.id, { enabled: !rule.enabled });
    } catch (err: unknown) {
      setActionError((err as Error).message);
    }
  };

  if (!selectedProject) {
    return (
      <div className="p-8 text-center text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-none">
        Please select a project to manage gamification rules.
      </div>
    );
  }

  const displayError = actionError || error;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rules"
        description={
          <>
            Decide when users earn XP and rewards in{' '}
            <span className="text-zinc-200">{selectedProject.name}</span>
          </>
        }
        actions={
          <AdminOnly>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingRule(null);
                setInitialSeed(null);
                setIsEditorOpen(true);
              }}
            >
              <Plus className="w-4 h-4" />
              Create Rule
            </Button>
          </AdminOnly>
        }
        toolbar={
          <Tabs
            label="Rules sections"
            value={activeTab}
            onChange={setActiveTab}
            items={[
              {
                id: 'rules',
                label: `Active Rules (${rules.length})`,
                icon: <Zap className="w-3.5 h-3.5" />,
              },
              {
                id: 'simulator',
                label: 'Rule Simulator',
                icon: <Play className="w-3.5 h-3.5" />,
              },
            ]}
          />
        }
      />

      {displayError && (
        <div
          role="alert"
          className="p-4 bg-danger-950/40 border border-danger-800/60 text-danger-300 text-xs rounded-none"
        >
          {displayError}
        </div>
      )}

      {activeTab === 'rules' ? (
        <RulesTable
          rules={rules}
          sortedRules={sortedRules}
          sort={sort}
          loading={loading}
          isAdminOrOwner={isAdminOrOwner}
          onToggleEnabled={(rule) => void handleToggleEnabled(rule)}
          onTrace={setTracingRule}
          onHistory={setHistoryRule}
          onEdit={(rule) => {
            setInitialSeed(null);
            setEditingRule(rule);
            setIsEditorOpen(true);
          }}
          onDelete={setDeletingRuleId}
        />
      ) : (
        <RuleSimulator
          rules={rules}
          testEventJson={testEventJson}
          onTestEventJsonChange={setTestEventJson}
          testResults={testResults}
          onRunResults={setTestResults}
        />
      )}

      <RuleEditorDialog
        isOpen={isEditorOpen || !!editingRule}
        projectId={selectedProject.id}
        editingRule={editingRule}
        initialSeed={initialSeed}
        existingTriggers={existingTriggers}
        onClose={closeEditor}
        onSave={handleSaveRule}
        onSaveDraft={handleSaveDraft}
        onDiscardDraft={handleDiscardDraft}
      />

      <RuleHistoryDialog
        projectId={selectedProject.id}
        rule={historyRule}
        canRestore={isAdminOrOwner}
        onClose={() => setHistoryRule(null)}
        onRestored={() => void fetchRules()}
      />

      <ConfirmDialog
        isOpen={!!deletingRuleId}
        onClose={() => setDeletingRuleId(null)}
        onConfirm={handleDeleteRule}
        title="Delete Rule"
        message="Are you sure you want to delete this rule? Active events will no longer trigger these actions."
        confirmText="Delete Rule"
      />

      {tracingRule && (
        <RuleTraceDialog
          projectId={selectedProject.id}
          rule={tracingRule}
          onClose={() => setTracingRule(null)}
        />
      )}
    </div>
  );
}
